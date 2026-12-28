"use server";

import { revalidatePath } from "next/cache";
import { isReportKey, LocalDate } from "@pms/core";
import type { AlertRow } from "@pms/db";
import { rollup } from "@pms/jobs";
import type { Said } from "@/lib/report-address";
import { analytics } from "@/server/analytics";
import { readBudgets, writeBudgets, type BudgetAnswer, type BudgetYear } from "@/server/budgets";
import { container } from "@/server/container";
import { HttpProblem, notFound } from "@/server/errors";
import { currentUserEmail } from "@/server/inbox";
import { portfolioToday } from "@/server/portfolio-day";
import {
  mailedReports,
  mailPromises,
  resumeMail,
  setUpMail,
  stopMail,
  type MailAnswer,
  type MailedReport,
} from "@/server/report-mails";
import {
  listings,
  readOverview,
  readReport,
  type Listing,
  type OverviewRead,
  type ReportRead,
} from "@/server/reports";
import { withPermission } from "@/server/with-permission";

/**
 * Reports, budgets and alerts (spec 11; personas: portfolio manager, bookkeeper, revenue manager,
 * front desk). A report asks for its own permission besides (`readReport`): money needs
 * `report:read_financial`, and what leaves the console needs `export:execute`.
 */

const reading = { scope: "organization" as const, audit: false };
const mailing = {
  scope: "organization" as const,
  auditInput: (_p: MailAnswer, fd: FormData) => fd,
  subject: (_p: MailAnswer, fd: FormData) => ({
    kind: "report_schedule",
    id: String(fd.get("report")),
  }),
};
const mail = {
  scope: "organization" as const,
  subject: (fd: FormData) => ({ kind: "report_schedule", id: String(fd.get("id")) }),
};
const reports = () => revalidatePath("/reports", "layout");

export interface OverviewPage extends OverviewRead {
  /** Null for a reader who may not send anything out. */
  mails: MailedReport[] | null;
  /** Budgets are money: not for everybody who may read the numbers. */
  mayPlan: boolean;
}

export const loadOverview = withPermission<[Said], OverviewPage>(
  "report:read",
  reading,
  async (ctx, said) => ({
    ...(await readOverview(ctx, said)),
    mails: ctx.can("export:execute") ? await mailedReports(ctx) : null,
    mayPlan: ctx.can("report:read_financial"),
  }),
);

export interface ReportPage extends ReportRead {
  listings: Listing[];
  /** Files and mails; null for a reader who may not take anything out. */
  out: { mails: MailedReport[]; promises: Record<string, string>; email: string } | null;
}

export const loadReport = withPermission<[string, Said], ReportPage>(
  "report:read",
  reading,
  async (ctx, key, said) => {
    if (!isReportKey(key)) throw notFound();
    const read = await readReport(ctx, key, said);
    const out = ctx.can("export:execute")
      ? {
          mails: await mailedReports(ctx, key),
          promises: await mailPromises(ctx, key, read.place),
          email: (await currentUserEmail(ctx)) ?? "",
        }
      : null;
    return { ...read, listings: await listings(ctx), out };
  },
);

export const setUpMailAction = withPermission<[MailAnswer, FormData], MailAnswer>(
  "export:execute",
  mailing,
  async (ctx, _prev, fd) => {
    const answer = await setUpMail(ctx, fd);
    if (answer.ok) reports();
    return answer;
  },
);

export const stopMailAction = withPermission<[FormData], void>(
  "export:execute",
  mail,
  async (ctx, fd) => {
    await stopMail(ctx, fd);
    reports();
  },
);

export const resumeMailAction = withPermission<[FormData], void>(
  "export:execute",
  mail,
  async (ctx, fd) => {
    await resumeMail(ctx, fd);
    reports();
  },
);

/** "Count again": what the nightly run does, now (spec 11 §11.5). */
export const recountAction = withPermission<[FormData], void>(
  "report:read",
  { scope: "organization" },
  async (ctx) => {
    const c = await container();
    const today = LocalDate.parse(await portfolioToday(ctx));
    await rollup(
      { db: c.db.db, clock: c.clock, crypto: c.crypto, log: ctx.log, mailer: c.mailer },
      ctx.orgId,
      today.minusDays(45).toString(),
      today.plusDays(400).toString(),
      (run) => run(ctx.tx),
    );
    revalidatePath("/", "layout");
  },
);

export const loadBudgets = withPermission<[Said], BudgetYear>(
  "report:read_financial",
  reading,
  readBudgets,
);

export const saveBudgetsAction = withPermission<[BudgetAnswer, FormData], BudgetAnswer>(
  "report:read_financial",
  {
    scope: "property",
    resolveScope: (_p, fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    auditInput: (_p, fd) => fd,
  },
  async (ctx, _prev, fd) => {
    const answer = await writeBudgets(ctx, fd);
    if (answer.ok) reports();
    return answer;
  },
);

export const listAlerts = withPermission<
  [{ state?: string | null }],
  { rows: AlertRow[]; stats: Array<{ type: string; raised: number; actioned: number }> }
>("report:read", reading, async (ctx, f) => {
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
