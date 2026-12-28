"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { HttpProblem } from "@/server/errors";
import { textOf } from "@/server/fields";
import {
  changeIssue,
  placeOf,
  repairs,
  reportable,
  reportIssue,
  type Repairs,
  type ReportablePlace,
} from "@/server/maintenance";
import { withPermission } from "@/server/with-permission";

/** What a form answers: a sentence that says it is done, or what is wrong, and at which field. */
export interface RepairAnswer {
  ok?: string;
  error?: string;
  field?: string;
}

/** Everybody's repairs for whoever runs the board; their own for the person who repairs. */
export const loadRepairs = withPermission<[], Repairs>(
  "maintenance:read",
  { scope: "organization", ownRows: true, audit: false },
  (ctx) => repairs(ctx),
);

/** The units a problem can be reported in, for whoever may report one. */
export const loadReportable = withPermission<[], { places: ReportablePlace[]; mayBlock: boolean }>(
  "maintenance:create",
  { scope: "organization", audit: false },
  (ctx) => reportable(ctx),
);

/** A refusal the person can do something about comes back to the form, with all they typed in it. */
async function answering(work: () => Promise<void>, ok: string): Promise<RepairAnswer> {
  try {
    await work();
  } catch (e) {
    if (!(e instanceof HttpProblem) || e.status !== 422) throw e;
    const t = await getTranslations("maintenance.errors");
    const { field } = e.extras as { field?: string };
    return {
      error: e.code === "amount_unreadable" ? t("amount") : e.title,
      ...(field ? { field } : {}),
    };
  }
  revalidatePath("/maintenance");
  return { ok };
}

export const reportIssueAction = withPermission<[RepairAnswer, FormData], RepairAnswer>(
  "maintenance:create",
  {
    scope: "property",
    resolveScope: (_p, fd) => ({ kind: "property", id: placeOf(fd).propertyId }),
    subject: (_p, fd) => ({ kind: "maintenance_issue", id: placeOf(fd).unitId ?? "property" }),
    auditInput: (_p, fd) => ({ unit: textOf(fd, "unit"), severity: textOf(fd, "severity") }),
  },
  async (ctx, _prev, fd) => {
    const t = await getTranslations("maintenance");
    return answering(() => reportIssue(ctx, fd), t("report.sent"));
  },
);

export const changeIssueAction = withPermission<[RepairAnswer, FormData], RepairAnswer>(
  "maintenance:update",
  {
    scope: "organization",
    ownRows: true,
    subject: (_p, fd) => ({ kind: "maintenance_issue", id: textOf(fd, "issueId") }),
    // the words stay out of the log, which is never erased: they may name a guest
    auditInput: (_p, fd) =>
      Object.fromEntries([...fd].filter(([k]) => !k.startsWith("$") && k !== "outcome")),
  },
  async (ctx, _prev, fd) => {
    const t = await getTranslations("maintenance");
    return answering(() => changeIssue(ctx, fd), t("saved"));
  },
);
