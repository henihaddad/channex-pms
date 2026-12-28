"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import { Id } from "@pms/core";
import {
  DrizzleOperationsRepository,
  rawRows,
  sql,
  type AgreementRow,
  type ExpenseRow,
  type PayoutRow,
  type StatementLineRow,
  type StatementRow,
} from "@pms/db";
import { withPermission } from "@/server/with-permission";
import { HttpProblem } from "@/server/errors";
import { dayMonth } from "@/lib/format";
import { isDay, isId } from "@/lib/from-address";
import { ownScope } from "@/server/owner-scope";
import {
  giveNightsBack,
  keepNights,
  ownerAhead,
  ownerHomes,
  ownerMonth,
  ownersDay,
  stillTheirs,
  type OwnerAhead,
  type OwnerMonthView,
} from "@/server/owner-portal";
import {
  notifyManager,
  openDisputeThread,
  ownerConversation,
  owners,
  portalOwner,
} from "@/server/owners";

/** The first page: this month in figures, and the next 60 nights of every home. */
export const loadPortalHome = withPermission<[], OwnerAhead>(
  "statement:read_own",
  ownScope,
  async (ctx) => ownerAhead(ctx, 60),
);

/** Who is signed in to the portal and whose portal it is, for the header. */
export const loadPortalWho = withPermission<[], { ownerName: string; orgName: string }>(
  "statement:read_own",
  ownScope,
  async (ctx) => {
    const o = await portalOwner(ctx);
    const [org] = await rawRows<{ name: string }>(
      ctx.tx,
      sql`select name from organization where id = ${ctx.orgId}`,
    );
    return { ownerName: o.name, orgName: org?.name ?? "" };
  },
);

/** One home and one month of the calendar. */
export const loadPortalMonth = withPermission<[{ home?: string; month?: string }], OwnerMonthView>(
  "booking:read",
  ownScope,
  async (ctx, q) => ownerMonth(ctx, q),
);

export interface OwnerStayState {
  /** What went wrong, in the owner's language; the dates they picked come back in `values`. */
  error?: string;
  /** "Blocked 14 Nov → 16 Nov" once the nights have left every channel. */
  done?: string;
  values?: Record<string, string>;
}

/** The listing a form is about, and the home in it: "<listing>~<home>". */
const homeIn = (fd: FormData): [string, string] => {
  const [propertyId = "", home = ""] = String(fd.get("home") ?? "").split("~");
  return [propertyId, home];
};

/**
 * PORT-3: an owner stay is inventory; it goes through unit_block, availability and the push pipeline
 * like any block. What cannot be comes back as a sentence, not an error page, with the dates kept.
 */
export const ownerStayAction = withPermission<[OwnerStayState, FormData], OwnerStayState>(
  "block:manage",
  {
    scope: "property",
    resolveScope: (_prev, fd) => ({ kind: "property", id: homeIn(fd)[0] }),
    narrows: ["own_stays"],
    subject: () => ({ kind: "unit_block", id: "owner_stay" }),
  },
  async (ctx, _prev, fd) => {
    const [t, locale] = [await getTranslations("owner"), await getLocale()];
    const text = (k: string) => String(fd.get(k) ?? "").trim();
    const values = Object.fromEntries(
      ["home", "dateFrom", "lastNight", "note"].map((k) => [k, text(k)]),
    );
    const [from, lastNight, [propertyId, home]] = [text("dateFrom"), text("lastNight"), homeIn(fd)];
    if (!isDay(from) || !isDay(lastNight)) return { error: t("stayDates"), values };
    const kept = await keepNights(ctx, { home, propertyId, from, lastNight, note: text("note") });
    if ("refused" in kept) {
      const why = { dates: "stayDates", home: "stayNoRoom", taken: "stayOccupied" } as const;
      return { error: t(why[kept.refused]), values };
    }
    revalidatePath("/owner", "layout");
    const [a, b] = [dayMonth(from, locale), dayMonth(lastNight, locale)];
    return { done: t("stayBlocked", { from: a, to: b }) };
  },
);

/** PORT-3a: nights of their own go back on sale, on every channel. */
export const giveStayBackAction = withPermission<[FormData], void>(
  "block:manage",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    narrows: ["own_stays"],
    subject: (fd) => ({ kind: "unit_block", id: String(fd.get("id")) }),
  },
  async (ctx, fd) => {
    const [id, propertyId] = [String(fd.get("id")), String(fd.get("propertyId"))];
    if (!(await giveNightsBack(ctx, { id, propertyId })))
      throw new HttpProblem(404, "not_found", "No nights of yours to give back");
    revalidatePath("/owner", "layout");
  },
);

export const loadPortalStatements = withPermission<[], StatementRow[]>(
  "statement:read_own",
  ownScope,
  async (ctx) => {
    const o = await portalOwner(ctx);
    return (await (await owners(ctx)).statements({ ownerId: o.id })).filter(
      (s) => s.state !== "draft" && s.state !== "approved",
    );
  },
);

export type PortalStatement = StatementRow & {
  lines: StatementLineRow[];
  payouts: PayoutRow[];
  receipts: string[];
  /** What the owner asked about it and what the manager answered; notes of the team stay with the team. */
  conversation: Array<{ id: string; mine: boolean; body: string; sentAt: string }>;
};
export const loadPortalStatement = withPermission<[{ id: string }], PortalStatement | null>(
  "statement:read_own",
  { ...ownScope, audit: true, subject: (i) => ({ kind: "owner_statement", id: i.id }) },
  async (ctx, { id }) => {
    const o = await portalOwner(ctx);
    const repo = await owners(ctx);
    const st = isId(id) ? await repo.statement(id) : null;
    if (!st || st.ownerId !== o.id || st.state === "draft" || st.state === "approved") return null;
    const billed = st.lines.flatMap((l) => (l.kind === "expense" && l.expenseId) || []);
    return {
      ...st,
      receipts: [...(await repo.withReceipt(billed))],
      conversation: st.disputeThreadId ? await ownerConversation(ctx, st.disputeThreadId) : [],
    };
  },
);

/** A dispute opens a thread with the manager (spec 17 §17.5, ADR-0003); the statement stays as sent. */
export const disputeStatementAction = withPermission<[FormData], void>(
  "statement:read_own",
  {
    ...ownScope,
    audit: true,
    subject: (fd) => ({ kind: "owner_statement", id: String(fd.get("id")) }),
  },
  async (ctx, fd) => {
    const o = await portalOwner(ctx);
    const id = String(fd.get("id"));
    const st = await (await owners(ctx)).statement(id);
    if (!st || st.ownerId !== o.id) throw new HttpProblem(404, "not_found", "Statement not found");
    const reason = String(fd.get("reason") ?? "").trim();
    if (reason === "") throw new HttpProblem(422, "reason", "Say what looks wrong");
    await openDisputeThread(ctx, id, o.name, reason);
    await notifyManager(ctx, {
      kind: "statement_dispute",
      text: `${o.name} disputed statement ${st.periodFrom.slice(0, 7)}`,
      propertyId: st.propertyId,
      params: { owner: o.name, period: st.periodFrom.slice(0, 7) },
      path: `/owners/statements/${id}`,
    });
    revalidatePath(`/owner/statements/${id}`);
  },
);

export const loadPortalExpenses = withPermission<[], ExpenseRow[]>(
  "expense:read",
  ownScope,
  async (ctx) => {
    const o = await portalOwner(ctx);
    return (await (await owners(ctx)).listExpenses({ ownerId: o.id, state: "approved" })).filter(
      (e) => e.statementId !== null,
    );
  },
);

export const loadPortalIssues = withPermission<
  [],
  {
    issues: Awaited<ReturnType<ReturnType<typeof ownerHomes>["issues"]>>;
    /** The homes that are theirs today, each listing once. */
    properties: Array<{ id: string; title: string }>;
  }
>("maintenance:read", ownScope, async (ctx) => {
  const [o, repo] = [await portalOwner(ctx), ownerHomes(ctx)];
  const homes = await repo.homes(o.id);
  const now = stillTheirs(homes, await ownersDay(homes));
  return {
    issues: await repo.issues(o.id, ctx.userId),
    properties: now.map((h) => ({ id: `${h.propertyId}~${h.unitId ?? ""}`, title: h.title })),
  };
});

export const raiseIssueAction = withPermission<[FormData], void>(
  "maintenance:create",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: homeIn(fd)[0] }),
    narrows: ["own"],
    subject: () => ({ kind: "maintenance_issue", id: "owner" }),
  },
  async (ctx, fd) => {
    const [o, [propertyId, unit]] = [await portalOwner(ctx), homeIn(fd)];
    const home = (await ownerHomes(ctx).homes(o.id)).find(
      (h) => h.propertyId === propertyId && (h.unitId ?? "") === unit,
    );
    if (!home) throw new HttpProblem(403, "not_yours", "Not one of your properties");
    const description = String(fd.get("description") ?? "").trim();
    if (description === "") throw new HttpProblem(422, "description", "Describe the problem");
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).insertIssue({
      id: Id.next(),
      propertyId,
      unitId: home.unitId,
      reportedBy: ctx.userId,
      reportedVia: "owner",
      severity: "normal",
      category: "general",
      description,
    });
    await notifyManager(ctx, {
      kind: "owner_issue",
      text: `${o.name} raised an issue`,
      propertyId,
      params: { owner: o.name },
      path: "/maintenance",
    });
    revalidatePath("/owner/maintenance");
  },
);

export const loadPortalReviews = withPermission<
  [],
  Awaited<ReturnType<ReturnType<typeof ownerHomes>["reviews"]>>
>("review:read", ownScope, async (ctx) => ownerHomes(ctx).reviews((await portalOwner(ctx)).id));

export const loadPortalDocuments = withPermission<
  [],
  {
    documents: Awaited<ReturnType<Awaited<ReturnType<typeof owners>>["documents"]>>;
    agreements: AgreementRow[];
    /** What tells the terms in force from those to come and those before. */
    today: string;
  }
>("agreement:read", ownScope, async (ctx) => {
  const [o, repo] = [await portalOwner(ctx), await owners(ctx)];
  return {
    documents: await repo.documents(o.id),
    agreements: await repo.listAgreements({ ownerId: o.id }),
    today: await ownersDay(await ownerHomes(ctx).homes(o.id)),
  };
});
