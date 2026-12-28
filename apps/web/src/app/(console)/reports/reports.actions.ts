"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { byCharacter, kpis, KPI_DICTIONARY, type KpiDefinition, type KpiKey } from "@pms/core";
import { DrizzleMessagingRepository, type AlertRow, type PropertyLeagueRow } from "@pms/db";
import {
  dashboardKpis,
  REPORT_CATALOGUE,
  reportRights,
  reportsOverview,
  rollup,
  runReport,
  type DashboardKpis,
  type ReportDefinition,
  type ReportResult,
  type ReportsOverview,
} from "@pms/jobs";
import { dayOfPage, portfolioToday, type DayOfPage } from "@/server/today";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";
import { analytics, dashboardRole, monthWindow, type DashboardRole } from "@/server/analytics";
import { parseAmount } from "@/server/money";
import { propertyCurrency } from "@/server/owners";

const org = { scope: "organization" as const, audit: false };

export interface DashboardData {
  role: DashboardRole;
  day: DayOfPage;
  month: DashboardKpis;
  board: Awaited<ReturnType<ReturnType<typeof analytics>["today"]>>;
  queue: Awaited<ReturnType<ReturnType<typeof analytics>["actionQueue"]>>;
  details: Awaited<ReturnType<ReturnType<typeof analytics>["todayDetails"]>>;
  next7: Array<{ date: string; occupancyBps: number | null }>;
  league: Array<PropertyLeagueRow & { kpi: ReturnType<typeof kpis>; outlier: boolean }>;
  alerts: AlertRow[];
  inbox: { needsReply: number; breaching: number };
  dictionary: Record<KpiKey, KpiDefinition>;
  properties: Array<{ id: string; title: string }>;
}

/** Every role dashboard reads the same rollups (spec 11 §11.2); widgets the role cannot see are simply not rendered. */
export const loadDashboard = withPermission<[{ propertyId?: string | null }], DashboardData>(
  "report:read",
  org,
  async (ctx, f) => {
    const c = await container();
    const repo = analytics(ctx);
    const day = await dayOfPage(ctx, f.propertyId ?? null);
    const t = day.today;
    const w = monthWindow(t);
    const ids = f.propertyId ? [f.propertyId] : null;
    const month = await dashboardKpis(ctx.tx, ctx.orgId, { ...w, propertyIds: ids, today: t });
    const next = await repo.daily({ from: t, to: shift(t, 7), propertyIds: ids });
    const byDate = new Map<string, typeof next>();
    for (const r of next) byDate.set(r.date, [...(byDate.get(r.date) ?? []), r]);
    const league = (await repo.league(w.from, w.to)).map((p) => ({
      ...p,
      kpi: kpis(p.facts),
      outlier: false,
    }));
    const lastYear = await repo.daily({ from: shift(w.from, -365), to: shift(w.to, -365) });
    for (const p of league) {
      const ly = kpis(lastYear.filter((x) => x.propertyId === p.propertyId));
      p.outlier = ly.roomRevenueMinor > 0 && p.kpi.roomRevenueMinor < ly.roomRevenueMinor * 0.9;
    }
    const msgs = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, c.crypto);
    const counts = await msgs.counts(ctx.userId, new Date().toISOString());
    return {
      role: await dashboardRole(ctx),
      day,
      month,
      board: await repo.today(t, ids),
      queue: await repo.actionQueue(t),
      details: await repo.todayDetails(t, ids),
      next7: [...byDate.entries()]
        .sort(([a], [b]) => byCharacter(a, b))
        .map(([date, rows]) => ({ date, occupancyBps: kpis(rows).occupancyBps })),
      league: [...league].sort((a, b) => (b.kpi.revparMinor ?? -1) - (a.kpi.revparMinor ?? -1)),
      alerts: await repo.alerts("open", 10),
      inbox: { needsReply: counts.needsReply, breaching: counts.breaching },
      dictionary: KPI_DICTIONARY as Record<KpiKey, KpiDefinition>,
      properties: league.map((p) => ({ id: p.propertyId, title: p.title })),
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
    today: (await portfolioToday(ctx)).toString(),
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
    const t = (await portfolioToday(ctx)).toString();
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

/** The reports that the reader may run, and the listings to run them for. */
export const listReports = withPermission<
  [],
  {
    catalogue: ReportDefinition[];
    schedules: Awaited<ReturnType<ReturnType<typeof analytics>["schedules"]>>;
    properties: Array<{ id: string; title: string }>;
  }
>("report:read", org, async (ctx) => {
  const repo = analytics(ctx);
  const t = (await portfolioToday(ctx)).toString();
  const league = await repo.league(t, t);
  return {
    catalogue: REPORT_CATALOGUE.filter((r) => reportRights(r.key).every(ctx.may)),
    schedules: ctx.may("export:execute") ? await repo.schedules() : [],
    properties: league.map((p) => ({ id: p.propertyId, title: p.title })),
  };
});

const filtersSchema = z.object({
  key: z.string().min(1),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  propertyId: z.string().nullable().optional(),
  date: z.string().nullable().optional(),
});

/** Any report of the catalogue, for whoever has the rights it takes. */
export const runCatalogueReport = withPermission<[z.infer<typeof filtersSchema>], ReportResult>(
  "report:read",
  { ...org, schema: filtersSchema, also: (f) => reportRights(f.key) },
  async (ctx, f) => {
    if (!REPORT_CATALOGUE.some((r) => r.key === f.key))
      throw new HttpProblem(404, "not_found", "Unknown report");
    const c = await container();
    return runReport(ctx.tx, ctx.orgId, c, f.key, {
      from: f.from,
      to: f.to,
      propertyId: f.propertyId ?? null,
      date: f.date ?? null,
    });
  },
);

/** A report by e-mail is a file that leaves the product: the right to export, and the report's own. */
export const saveScheduleAction = withPermission<[FormData], void>(
  "export:execute",
  {
    scope: "organization",
    also: (fd) => reportRights(String(fd.get("reportKey"))),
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
  "export:execute",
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
    const propertyId = String(fd.get("propertyId"));
    const roomRevenueMinor = parseAmount(
      String(fd.get("roomRevenue") ?? ""),
      await propertyCurrency(ctx, propertyId),
    );
    if (roomRevenueMinor === null) throw new HttpProblem(422, "amount", "Enter an amount");
    await analytics(ctx).upsertBudget({
      propertyId,
      month: `${month}-01`,
      roomRevenueMinor,
      occupancyBps: fd.get("occupancy") ? Math.round(Number(fd.get("occupancy")) * 100) : null,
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

/** An alert is closed for everybody, so it takes more than looking at the numbers (`viewer`). */
export const alertStateAction = withPermission<[FormData], void>(
  "report:read",
  {
    scope: "organization",
    also: () => "booking:read",
    subject: (fd) => ({ kind: "alert", id: String(fd.get("id")) }),
  },
  async (ctx, fd) => {
    const state = String(fd.get("state"));
    if (state !== "acknowledged" && state !== "actioned" && state !== "resolved")
      throw new HttpProblem(422, "state", "Unknown state");
    await analytics(ctx).setAlertState(String(fd.get("id")), state, ctx.userId);
    revalidatePath("/alerts");
    revalidatePath("/");
  },
);
