"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  ACCOUNT_LANGUAGES,
  CADENCES,
  isMailAddress,
  isReportKey,
  REPORT_KEYS,
  type Cadence,
} from "@pms/core";
import type { AlertRow } from "@pms/db";
import { REPORT_FORMATS, restate } from "@pms/jobs";
import type { Said } from "@/lib/report-address";
import { MOST_ADDRESSES } from "@/lib/mail-addresses";
import { analytics } from "@/server/analytics";
import { readBudgets, writeBudgets, type BudgetInput, type BudgetYear } from "@/server/budgets";
import { container } from "@/server/container";
import { HttpProblem, notFound } from "@/server/errors";
import { currentUserEmail } from "@/server/inbox";
import {
  firstMails,
  mailedReports,
  resumeMail,
  setUpMail,
  stopMail,
  type FirstMail,
  type MailedReport,
  type NewMail,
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
const everywhere = { scope: "organization" as const };
const reading = { ...everywhere, audit: false };
/** Which mail, and what it brings: the activity log names the report after the mail is gone. */
type OneMail = Pick<MailedReport, "id" | "report">;
const mail = {
  ...everywhere,
  schema: z.object({ id: z.uuid(), report: z.enum(REPORT_KEYS) }),
  subject: ({ id }: OneMail) => ({ kind: "report_schedule", id }),
};
const reports = () => revalidatePath("/reports", "layout");

export interface OverviewPage extends OverviewRead {
  /** Null for a reader who may not send anything out. */
  mails: MailedReport[] | null;
  /** Budgets are money: not for everybody who may read the numbers. */
  mayPlan: boolean;
  /** Everything the account holds in one file is where its bill is. */
  mayTakeAll: boolean;
}

export const loadOverview = withPermission<[Said], OverviewPage>(
  "report:read",
  reading,
  async (ctx, said) => ({
    ...(await readOverview(ctx, said)),
    mails: ctx.can("export:execute") ? await mailedReports(ctx) : null,
    mayPlan: ctx.can("report:read_financial"),
    mayTakeAll: ctx.can("billing:read"),
  }),
);

/** What takes a report out of the console: its files, and the mails that bring it by themselves. */
export interface ReportOut {
  mails: MailedReport[];
  first: Record<Cadence, FirstMail>;
  /** The reader's own address: most people set a mail up for themselves. */
  email: string;
}
export interface ReportPage extends ReportRead {
  listings: Listing[];
  /** Null for a reader who may not take anything out. */
  out: ReportOut | null;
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
          first: await firstMails(ctx, key, read.place),
          email: (await currentUserEmail(ctx)) ?? "",
        }
      : null;
    return { ...read, listings: await listings(ctx), out };
  },
);

/** The id of the mail; null when the report already goes to all of them like this. */
export const setUpMailAction = withPermission<[NewMail], string | null>(
  "export:execute",
  {
    ...everywhere,
    schema: z.object({
      report: z.enum(REPORT_KEYS),
      propertyId: z.uuid().nullable(),
      recipients: z.array(z.string().refine(isMailAddress)).min(1).max(MOST_ADDRESSES),
      cadence: z.enum(CADENCES),
      format: z.enum(REPORT_FORMATS),
      name: z.string().max(200).optional(),
      language: z.enum(ACCOUNT_LANGUAGES).optional(),
      enabled: z.boolean().optional(),
    }),
    subject: (m) => ({ kind: "report_schedule", id: m.report }),
  },
  async (ctx, m) => {
    const id = await setUpMail(ctx, m);
    if (id) reports();
    return id;
  },
);

export const stopMailAction = withPermission<[OneMail], void>(
  "export:execute",
  mail,
  async (ctx, { id }) => {
    await stopMail(ctx, id);
    reports();
  },
);

export const resumeMailAction = withPermission<[OneMail], void>(
  "export:execute",
  mail,
  async (ctx, { id }) => {
    await resumeMail(ctx, id);
    reports();
  },
);

/** "Count again": what the nightly job does, now (spec 11 §11.5). */
export const refreshRollupsAction = withPermission<[FormData], void>(
  "report:read",
  everywhere,
  async (ctx) => {
    const c = await container();
    await restate({ db: c.db.db, clock: c.clock }, ctx.orgId, {}, (fn) => fn(ctx.tx));
    revalidatePath("/", "layout");
  },
);

export const loadBudgets = withPermission<[Said], BudgetYear>(
  "report:read_financial",
  reading,
  readBudgets,
);

export const saveBudgetsAction = withPermission<[BudgetInput], void>(
  "report:read_financial",
  {
    scope: "property",
    schema: z.object({
      propertyId: z.uuid(),
      months: z
        .array(
          z.object({
            month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
            roomRevenueMinor: z.int().min(0).nullable(),
          }),
        )
        .max(12),
    }),
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    subject: (i) => ({ kind: "budget", id: i.propertyId }),
  },
  async (ctx, i) => {
    await writeBudgets(ctx, i);
    reports();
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
  { ...everywhere, subject: (fd) => ({ kind: "alert", id: String(fd.get("id")) }) },
  async (ctx, fd) => {
    const state = String(fd.get("state"));
    if (state !== "acknowledged" && state !== "actioned" && state !== "resolved")
      throw new HttpProblem(422, "state", "Unknown state");
    await analytics(ctx).setAlertState(String(fd.get("id")), state, ctx.userId);
    revalidatePath("/alerts");
    revalidatePath("/");
  },
);
