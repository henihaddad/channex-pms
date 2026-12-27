"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { kpis, KPI_DICTIONARY, type KpiDefinition, type KpiKey } from "@pms/core";
import { DrizzleMessagingRepository, type AlertRow, type PropertyLeagueRow } from "@pms/db";
import {
  dashboardKpis,
  REPORT_CATALOGUE,
  reportsOverview,
  rollup,
  runReport,
  type DashboardKpis,
  type ReportDefinition,
  type ReportResult,
  type ReportsOverview,
} from "@pms/jobs";
import { withPermission, type ActorCtx } from "@/server/with-permission";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";
import { amountIn, percentOf, textOf } from "@/server/fields";
import { propertyCurrency } from "@/server/property-currency";
import { analytics, dashboardRole, monthWindow, type DashboardRole } from "@/server/analytics";

const org = { scope: "organization" as const, audit: false };
const today = () => new Date().toISOString().slice(0, 10);

/** This month's numbers and the property league (spec 11 §11.2): the top of Reports. */
export interface MonthData {
  role: DashboardRole;
  month: DashboardKpis;
  league: Array<PropertyLeagueRow & { kpi: ReturnType<typeof kpis>; outlier: boolean }>;
}

export const loadMonth = withPermission<[{ propertyId?: string | null }], MonthData>(
  "report:read",
  org,
  async (ctx, f) => {
    const repo = analytics(ctx);
    const t = today();
    const w = monthWindow(t);
    const ids = f.propertyId ? [f.propertyId] : null;
    const month = await dashboardKpis(ctx.tx, ctx.orgId, { ...w, propertyIds: ids, today: t });
    const lastYear = await repo.daily({ from: shift(w.from, -365), to: shift(w.to, -365) });
    const league = (await repo.league(w.from, w.to)).map((p) => {
      const kpi = kpis(p.facts);
      const before = kpis(lastYear.filter((x) => x.propertyId === p.propertyId)).roomRevenueMinor;
      return { ...p, kpi, outlier: before > 0 && kpi.roomRevenueMinor < before * 0.9 };
    });
    return {
      role: await dashboardRole(ctx),
      month,
      league: league.sort((a, b) => (b.kpi.revparMinor ?? -1) - (a.kpi.revparMinor ?? -1)),
    };
  },
);

const shift = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** The Reports overview (design board "Reports"): KPIs for a trailing window, weekly occupancy, channel mix. */
export const loadReportsOverview = withPermission<
  [{ days: number; propertyId?: string | null }],
  ReportsOverview & { dictionary: Record<KpiKey, KpiDefinition> }
>("report:read", org, async (ctx, f) => ({
  ...(await reportsOverview(ctx.tx, ctx.orgId, {
    today: today(),
    days: [7, 30, 90, 365].includes(f.days) ? f.days : 30,
    propertyIds: f.propertyId ? [f.propertyId] : null,
  })),
  dictionary: KPI_DICTIONARY as Record<KpiKey, KpiDefinition>,
}));

/** "Refresh now": the rollup for the last 45 days and the horizon, on demand (the nightly job does the same). */
export const refreshRollupsAction = withPermission<[FormData], void>(
  "report:read",
  { scope: "organization" },
  async (ctx) => {
    const t = today();
    await rollup(
      {
        db: (await container()).db.db,
        clock: (await container()).clock,
        crypto: (await container()).crypto,
        log: ctx.log,
        mailer: (await container()).mailer,
      },
      ctx.orgId,
      shift(t, -45),
      shift(t, 400),
      (fn) => fn(ctx.tx),
    );
    revalidatePath("/", "layout");
  },
);

export const listReports = withPermission<
  [],
  {
    catalogue: ReportDefinition[];
    schedules: Awaited<ReturnType<ReturnType<typeof analytics>["schedules"]>>;
    properties: Array<{ id: string; title: string; currency: string }>;
  }
>("report:read", org, async (ctx) => {
  const repo = analytics(ctx);
  const league = await repo.league(today(), today());
  return {
    catalogue: REPORT_CATALOGUE,
    schedules: await repo.schedules(),
    properties: league.map((p) => ({ id: p.propertyId, title: p.title, currency: p.currency })),
  };
});

const filtersSchema = z.object({
  key: z.string().min(1),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  propertyId: z.string().nullable().optional(),
  date: z.string().nullable().optional(),
});
async function gatedReport(ctx: ActorCtx, key: string): Promise<ReportDefinition> {
  const def = REPORT_CATALOGUE.find((r) => r.key === key);
  if (!def) throw new HttpProblem(404, "not_found", "Unknown report");
  return def;
}

/** Operational reports; financial ones go through `runFinancialReport` so the matrix's `report:read_financial` gates them. */
export const runOperationalReport = withPermission<[z.infer<typeof filtersSchema>], ReportResult>(
  "report:read",
  { ...org, schema: filtersSchema },
  async (ctx, f) => {
    const def = await gatedReport(ctx, f.key);
    if (def.permission !== "report:read")
      throw new HttpProblem(403, "financial", "This is a financial report");
    const c = await container();
    return runReport(ctx.tx, ctx.orgId, c.crypto, f.key, {
      from: f.from,
      to: f.to,
      propertyId: f.propertyId ?? null,
      date: f.date ?? null,
    });
  },
);

export const runFinancialReport = withPermission<[z.infer<typeof filtersSchema>], ReportResult>(
  "report:read_financial",
  { ...org, schema: filtersSchema },
  async (ctx, f) => {
    await gatedReport(ctx, f.key);
    const c = await container();
    return runReport(ctx.tx, ctx.orgId, c.crypto, f.key, {
      from: f.from,
      to: f.to,
      propertyId: f.propertyId ?? null,
      date: f.date ?? null,
    });
  },
);

export const saveScheduleAction = withPermission<[FormData], void>(
  "report:read",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "report_schedule", id: String(fd.get("reportKey")) }),
  },
  async (ctx, fd) => {
    const recipients = String(fd.get("recipients") ?? "")
      .split(/[,\s]+/)
      .map((x) => x.trim())
      .filter((x) => x.includes("@"));
    if (recipients.length === 0)
      throw new HttpProblem(422, "recipients", "Add at least one email address");
    const cadence = String(fd.get("cadence") ?? "weekly");
    await analytics(ctx).saveSchedule({
      reportKey: String(fd.get("reportKey")),
      name: String(fd.get("name") ?? "") || String(fd.get("reportKey")),
      filters: fd.get("propertyId") ? { propertyId: String(fd.get("propertyId")) } : {},
      recipients,
      cadence: cadence === "daily" ? "daily" : cadence === "monthly" ? "monthly" : "weekly",
      format: fd.get("format") === "pdf" ? "pdf" : "csv",
      createdBy: ctx.userId,
    });
    revalidatePath("/reports");
  },
);

export const deleteScheduleAction = withPermission<[FormData], void>(
  "report:read",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "report_schedule", id: String(fd.get("id")) }),
  },
  async (ctx, fd) => {
    await analytics(ctx).deleteSchedule(String(fd.get("id")));
    revalidatePath("/reports");
  },
);

export const saveBudgetAction = withPermission<[FormData], void>(
  "report:read_financial",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
  },
  async (ctx, fd) => {
    const month = String(fd.get("month") ?? "");
    if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpProblem(422, "month", "Pick a month");
    const propertyId = textOf(fd, "propertyId");
    await analytics(ctx).upsertBudget({
      propertyId,
      month: `${month}-01`,
      roomRevenueMinor: amountIn(fd, "roomRevenue", await propertyCurrency(ctx, propertyId)),
      occupancyBps: percentOf(fd, "occupancy"),
      createdBy: ctx.userId,
    });
    revalidatePath("/reports");
  },
);

export const listAlerts = withPermission<
  [{ state?: string | null }],
  { rows: AlertRow[]; stats: Array<{ type: string; raised: number; actioned: number }> }
>("report:read", org, async (ctx, f) => {
  const repo = analytics(ctx);
  return { rows: await repo.alerts(f.state ?? null, 200), stats: await repo.alertStats() };
});

export const alertStateAction = withPermission<[FormData], void>(
  "report:read",
  { scope: "organization", subject: (fd) => ({ kind: "alert", id: String(fd.get("id")) }) },
  async (ctx, fd) => {
    const state = String(fd.get("state"));
    if (state !== "acknowledged" && state !== "actioned" && state !== "resolved")
      throw new HttpProblem(422, "state", "Unknown state");
    await analytics(ctx).setAlertState(String(fd.get("id")), state, ctx.userId);
    revalidatePath("/alerts");
    revalidatePath("/");
  },
);
