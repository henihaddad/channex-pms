"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Id, type ExpenseCategory } from "@pms/core";
import {
  DrizzleIdentityRepository,
  DrizzleOwnerCorrectionsRepository,
  enqueueOutbox,
  rawRows,
  sql,
  type AgreementRow,
  type ExpenseRow,
  type OwnerRow,
  type PayoutRow,
  type StatementLineRow,
  type StatementRow,
  type WrittenLine,
} from "@pms/db";
import {
  approveStatements,
  generateDueStatements,
  generateStatement,
  initiatePayout,
  sendStatement,
  sendStatements,
  takeBackStatementLine,
  writeStatementLine,
  type OwnerDeps,
} from "@pms/jobs";
import { portfolioToday } from "@/server/today";
import { withPermission, type ActorCtx } from "@/server/with-permission";
import { container } from "@/server/container";
import { EXPENSE_CATEGORIES } from "@/lib/agreement-terms";
import { decimalToMinor } from "@/lib/amounts";
import { isId } from "@/lib/from-address";
import { HttpProblem } from "@/server/errors";
import { identity } from "@/server/auth-flows";
import {
  ownerConversation,
  owners,
  propertyCurrency,
  saveAgreement,
  type AgreementProblem,
} from "@/server/owners";

const org = { scope: "organization" as const };
const ownerDeps = (c: Awaited<ReturnType<typeof container>>): OwnerDeps => ({
  db: c.db.db,
  clock: c.clock,
  crypto: c.crypto,
  log: c.log,
  mailer: c.mailer,
  payouts: c.payouts,
  appUrl: c.config.NEXT_PUBLIC_APP_URL,
});
const propertyScope = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: String(fd.get("propertyId")) }),
};

// ---- owners and agreements (spec 17 §17.1) ---------------------------------------------------

export const listOwners = withPermission<[], OwnerRow[]>(
  "owner:read",
  { ...org, audit: false },
  async (ctx) => (await owners(ctx)).listOwners(),
);

export interface OwnersBoard {
  owners: OwnerRow[];
  agreements: AgreementRow[];
  statements: StatementRow[];
  /** STMT-5: approved statements go out by themselves after `days` unless turned off. */
  autoSend: { on: boolean; days: number };
  today: string;
}
/** The Owners board: each owner with their agreements and statements, and the statement schedule. */
export const loadOwnersBoard = withPermission<[], OwnersBoard>(
  "owner:read",
  { ...org, audit: false },
  async (ctx) => {
    const repo = await owners(ctx);
    const [list, agreements, statements, on, days] = await Promise.all([
      repo.listOwners(),
      repo.listAgreements(),
      repo.statements({}),
      repo.orgSetting("statement_auto_send"),
      repo.orgSetting("statement_auto_send_days"),
    ]);
    const today = (await portfolioToday(ctx)).toString();
    return {
      owners: list,
      agreements,
      statements,
      autoSend: { on: on !== "off", days: Number(days ?? 7) },
      today,
    };
  },
);

/** "Generate October statements": the nightly sweep (spec 17 §17.2), run now for this organisation. */
export const generateDueStatementsAction = withPermission<[FormData], void>(
  "statement:generate",
  { ...org, subject: () => ({ kind: "organization", id: "statements" }) },
  async (ctx) => {
    const c = await container();
    await generateDueStatements(ownerDeps(c), ctx.orgId, (fn) => fn(ctx.tx));
    revalidatePath("/owners", "layout");
  },
);

const scheduleSchema = z.object({
  send: z.enum(["auto", "manual"]),
  days: z.coerce.number().int().min(0).max(60),
});
/** The statement schedule: send by hand only, or automatically N days after approval (STMT-5). */
export const saveStatementScheduleAction = withPermission<[FormData], void>(
  "statement:send",
  { ...org, subject: () => ({ kind: "organization", id: "statement_schedule" }) },
  async (ctx, fd) => {
    const v = scheduleSchema.parse({ send: fd.get("send"), days: fd.get("days") ?? 7 });
    await (await owners(ctx)).setStatementAutoSend(v.send === "auto", v.days);
    revalidatePath("/owners");
  },
);

export interface OwnerDetail {
  owner: OwnerRow;
  agreements: AgreementRow[];
  statements: StatementRow[];
  documents: Awaited<ReturnType<Awaited<ReturnType<typeof owners>>["documents"]>>;
  properties: Array<{ id: string; title: string; currency: string }>;
  units: Array<{ id: string; propertyId: string; name: string }>;
}
export const loadOwner = withPermission<[{ id: string }], OwnerDetail | null>(
  "owner:read",
  { ...org, audit: false },
  async (ctx, { id }) => {
    const repo = await owners(ctx);
    const owner = await repo.owner(id);
    if (!owner) return null;
    const properties = await rawRows<{ id: string; title: string; currency: string }>(
      ctx.tx,
      sql`select id, title, currency from property where org_id = ${ctx.orgId} and archived_at is null order by title`,
    );
    const units = await rawRows<{ id: string; property_id: string; name: string }>(
      ctx.tx,
      sql`select id, property_id, name from unit where org_id = ${ctx.orgId} order by name`,
    );
    return {
      owner,
      agreements: await repo.listAgreements({ ownerId: id }),
      statements: await repo.statements({ ownerId: id }),
      documents: await repo.documents(id),
      properties,
      units: units.map((u) => ({ id: u.id, propertyId: u.property_id, name: u.name })),
    };
  },
);

const ownerSchema = z.object({
  type: z.enum(["individual", "company"]),
  name: z.string().min(1),
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  taxId: z.string().nullable(),
  locale: z.string().min(2).max(5),
});
export const createOwnerAction = withPermission<[FormData], void>(
  "owner:create",
  { ...org, redact: ["taxId"] },
  async (ctx, fd) => {
    const opt = (k: string) => String(fd.get(k) ?? "").trim() || null;
    const o = ownerSchema.parse({
      type: fd.get("type") ?? "individual",
      name: fd.get("name"),
      email: opt("email"),
      phone: opt("phone"),
      taxId: opt("taxId"),
      locale: String(fd.get("locale") ?? "en"),
    });
    await (await owners(ctx)).createOwner({ ...o, address: {}, notes: null });
    revalidatePath("/owners");
  },
);

/** PAY-1: bank details are sealed on entry and shown masked ever after. */
export const setPayoutDetailsAction = withPermission<[FormData], void>(
  "owner:update",
  {
    ...org,
    redact: ["payoutDetails"],
    subject: (fd) => ({ kind: "owner", id: String(fd.get("ownerId")) }),
  },
  async (ctx, fd) => {
    const v = String(fd.get("payoutDetails") ?? "").trim();
    if (v.length < 6)
      throw new HttpProblem(
        422,
        "invalid",
        "Enter the account reference (IBAN or connected account id)",
      );
    await (await owners(ctx)).setPayoutDetails(String(fd.get("ownerId")), v);
    revalidatePath(`/owners/${String(fd.get("ownerId"))}`);
  },
);

/** Portal access: a passwordless user with the `owner` role on the owner's group (spec 02 §2.1, magic-link login). */
export const grantPortalAction = withPermission<[FormData], void>(
  "owner:update",
  { ...org, subject: (fd) => ({ kind: "owner", id: String(fd.get("ownerId")) }) },
  async (ctx, fd) => {
    const repo = await owners(ctx);
    const owner = await repo.owner(String(fd.get("ownerId")));
    if (!owner?.email || !owner.groupId)
      throw new HttpProblem(422, "needs_email", "The owner needs an email address first");
    const ids = new DrizzleIdentityRepository(ctx.tx);
    let user = await ids.findUserByEmail(owner.email.toLowerCase());
    if (!user) {
      const svc = await identity(ctx.tx);
      const r = await svc.createPasswordlessUser({
        email: owner.email,
        name: owner.name,
        locale: owner.locale,
      });
      if (!r.ok) throw new HttpProblem(422, r.error.code, r.error.message);
      user = r.value;
    }
    await ids.createGrant({
      id: Id.next(),
      orgId: ctx.orgId as Id,
      subjectType: "user",
      subjectId: user.id,
      roleKey: "owner",
      customRoleId: null,
      scopeType: "group",
      scopeId: owner.groupId as Id,
      overrides: null,
      expiresAt: null,
      createdBy: ctx.userId as Id,
    });
    await repo.linkPortalUser(owner.id, user.id);
    revalidatePath(`/owners/${owner.id}`);
  },
);

export const addDocumentAction = withPermission<[FormData], void>(
  "owner:update",
  { ...org, subject: (fd) => ({ kind: "owner", id: String(fd.get("ownerId")) }) },
  async (ctx, fd) => {
    const file = fd.get("file");
    const filename = file instanceof File ? file.name : String(fd.get("filename") ?? "document");
    const bytes = file instanceof File ? Buffer.from(await file.arrayBuffer()) : Buffer.from("");
    await (
      await owners(ctx)
    ).addDocument({
      ownerId: String(fd.get("ownerId")),
      kind: String(fd.get("kind") ?? "other"),
      filename,
      storageRef: `data:${file instanceof File ? file.type || "application/octet-stream" : "text/plain"};base64,${bytes.toString("base64")}`,
      expiresAt: String(fd.get("expiresAt") ?? "") || null,
    });
    revalidatePath(`/owners/${String(fd.get("ownerId"))}`);
  },
);

/** AGR-1..3: a first version or a new one; what is wrong with it goes back to the form. */
export const saveAgreementAction = withPermission<
  [AgreementProblem | null, FormData],
  AgreementProblem | null
>(
  "agreement:manage",
  {
    scope: "property",
    resolveScope: (_, fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (_, fd) => ({
      kind: "owner_agreement",
      id: String(fd.get("agreementKey") ?? "") || "new",
    }),
  },
  async (ctx, _, fd) => {
    const saved = await saveAgreement(ctx, fd);
    if ("problem" in saved) return saved.problem;
    revalidatePath(`/owners/${saved.ownerId}`);
    return null;
  },
);

// ---- expenses (spec 17 §17.3) --------------------------------------------------------------

export const listExpenses = withPermission<
  [{ state?: string | null }],
  {
    rows: ExpenseRow[];
    properties: Array<{ id: string; title: string; currency: string }>;
    fourEyes: boolean;
    me: string;
  }
>("expense:read", { ...org, audit: false }, async (ctx, f) => {
  const repo = await owners(ctx);
  const properties = await rawRows<{ id: string; title: string; currency: string }>(
    ctx.tx,
    sql`select id, title, currency from property where org_id = ${ctx.orgId} and archived_at is null order by title`,
  );
  return {
    rows: await repo.listExpenses({ state: f.state ?? null }),
    properties,
    fourEyes: (await repo.orgSetting("expense_four_eyes")) === "on",
    me: ctx.userId,
  };
});

const expenseSchema = z.object({
  propertyId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  category: z.enum(EXPENSE_CATEGORIES as [ExpenseCategory, ...ExpenseCategory[]]),
  vendor: z.string().nullable(),
  description: z.string().trim().min(1),
  rebillable: z.boolean(),
  rebillReason: z.string().nullable(),
});
export type NewExpense =
  { ok: true; id: string } | { ok: false; code: "fields" | "amount" | "billed" | "not_billed" };
/** The receipt follows on its own (`PUT /api/v1/expenses/:id/receipt`): a photo is too large for a form. */
export const createExpenseAction = withPermission<[FormData], NewExpense>(
  "expense:create",
  propertyScope,
  async (ctx, fd) => {
    const read = expenseSchema.safeParse({
      propertyId: fd.get("propertyId"),
      date: fd.get("date"),
      category: fd.get("category"),
      vendor: String(fd.get("vendor") ?? "").trim() || null,
      description: fd.get("description"),
      rebillable: fd.get("rebillable") === "on",
      rebillReason: String(fd.get("rebillReason") ?? "").trim() || null,
    });
    if (!read.success) return { ok: false, code: "fields" };
    const e = read.data;
    const currency = await propertyCurrency(ctx, e.propertyId);
    const amountMinor = decimalToMinor(String(fd.get("amount") ?? ""), currency);
    if (!amountMinor) return { ok: false, code: "amount" };
    const repo = await owners(ctx);
    const suggested = await repo.suggestRebillable(e.propertyId, e.category, e.date);
    if (e.rebillable !== suggested && !e.rebillReason)
      return { ok: false, code: suggested ? "billed" : "not_billed" };
    const by = { unitId: null, submittedBy: ctx.userId };
    const id = await repo.createExpense({ ...e, ...by, amountMinor, currency });
    revalidatePath("/owners/expenses");
    return { ok: true, id };
  },
);

/** EXP-1: approval before a statement; the approver cannot be the submitter when the org enables four-eyes. */
export const approveExpenseAction = withPermission<[FormData], void>(
  "expense:approve",
  { ...propertyScope, subject: (fd) => ({ kind: "owner_expense", id: String(fd.get("id")) }) },
  async (ctx, fd) => {
    const repo = await owners(ctx);
    const fourEyes = (await repo.orgSetting("expense_four_eyes")) === "on";
    try {
      if (fd.get("decision") === "reject")
        await repo.rejectExpense(
          String(fd.get("id")),
          ctx.userId,
          String(fd.get("reason") ?? "rejected"),
        );
      else await repo.approveExpense(String(fd.get("id")), ctx.userId, fourEyes);
    } catch (e) {
      throw new HttpProblem(422, "expense_approval", e instanceof Error ? e.message : String(e));
    }
    revalidatePath("/owners/expenses");
  },
);

// ---- statements (spec 17 §17.2, STMT-5) ----------------------------------------------------

/** The list, and after how many days an approved statement goes out by itself (null: never). */
export const listStatements = withPermission<
  [{ state?: string | null }],
  { rows: StatementRow[]; sentAfterDays: number | null }
>("statement:read", { ...org, audit: false }, async (ctx, f) => {
  const repo = await owners(ctx);
  const bySelf = (await repo.orgSetting("statement_auto_send")) !== "off";
  const days = Number((await repo.orgSetting("statement_auto_send_days")) ?? 7);
  return {
    rows: await repo.statements({ state: f.state ?? null }),
    sentAfterDays: bySelf ? days : null,
  };
});

export interface StatementView {
  statement: StatementRow & { lines: StatementLineRow[]; payouts: PayoutRow[] };
  previous: (StatementRow & { lines: StatementLineRow[] }) | null;
  /** Earlier statements of the same agreement, newest first. */
  history: StatementRow[];
  /** The agreement version in force at the end of the period, for the split. */
  agreement: AgreementRow | null;
  /** Lines written by hand for the next statement, while there is no draft they stand on. */
  waiting: WrittenLine[];
  /** What the owner asked about it and what was answered; `mine` is the owner's side. */
  conversation: Awaited<ReturnType<typeof ownerConversation>>;
  fourEyesThreshold: number;
  payoutProvider: string;
}
export const loadStatement = withPermission<[{ id: string }], StatementView | null>(
  "statement:read",
  { ...org, subject: (i) => ({ kind: "owner_statement", id: i.id }) },
  async (ctx, { id }) => {
    const repo = await owners(ctx);
    const statement = await repo.statement(id);
    if (!statement) return null;
    const previous = statement.previousStatementId
      ? await repo.statement(statement.previousStatementId)
      : null;
    const c = await container();
    const history = (await repo.statements({ agreementKey: statement.agreementKey }))
      .filter((x) => x.id !== statement.id && x.periodFrom < statement.periodFrom)
      .sort((a, b) => (a.periodFrom < b.periodFrom ? 1 : -1))
      .slice(0, 6);
    const agreement =
      (await repo.listAgreements({ ownerId: statement.ownerId }))
        .filter(
          (a) => a.agreementKey === statement.agreementKey && a.effectiveFrom < statement.periodTo,
        )
        .at(-1) ?? null;
    const corrections = new DrizzleOwnerCorrectionsRepository(ctx.tx, ctx.orgId);
    return {
      statement,
      previous,
      history,
      agreement,
      waiting: await corrections.written(statement.agreementKey, null),
      conversation: statement.disputeThreadId
        ? await ownerConversation(ctx, statement.disputeThreadId)
        : [],
      fourEyesThreshold: await repo.fourEyesThreshold(),
      payoutProvider: c.payouts.kind,
    };
  },
);

/** Generate or refresh the draft for an agreement's period; sent statements are never touched (INV-13). */
export const generateStatementAction = withPermission<[FormData], void>(
  "statement:generate",
  { ...org, subject: (fd) => ({ kind: "owner_agreement", id: String(fd.get("agreementKey")) }) },
  async (ctx, fd) => {
    const c = await container();
    const month = String(fd.get("periodMonth") ?? "");
    if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpProblem(422, "period", "Pick a month");
    const from = `${month}-01`;
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + 1);
    const agreementKey = String(fd.get("agreementKey"));
    // one that was approved or has gone out is shown as it is, never written a second time
    const done = (await (await owners(ctx)).statements({ agreementKey })).find(
      (s) => s.periodFrom === from && !["draft", "void"].includes(s.state),
    );
    const st =
      done ??
      (await generateStatement(
        ownerDeps(c),
        ctx.orgId,
        agreementKey,
        { from, to: d.toISOString().slice(0, 10) },
        (fn) => fn(ctx.tx),
      ));
    if (!st) throw new HttpProblem(422, "no_agreement", "No agreement version covers that period");
    revalidatePath("/owners", "layout");
    ctx.goTo(`/owners/statements/${st.id}`);
  },
);

export const approveStatementAction = withPermission<[FormData], void>(
  "statement:approve",
  { ...org, subject: (fd) => ({ kind: "owner_statement", id: String(fd.get("id")) }) },
  async (ctx, fd) => {
    await (await owners(ctx)).approve(String(fd.get("id")), ctx.userId);
    revalidatePath(`/owners/statements/${String(fd.get("id"))}`);
  },
);

/** An approved statement that has not gone out yet: back to a draft, to be changed. */
export const reopenStatementAction = withPermission<[FormData], void>(
  "statement:approve",
  { ...org, subject: (fd) => ({ kind: "owner_statement", id: String(fd.get("id")) }) },
  async (ctx, fd) => {
    await (await owners(ctx)).reopen(String(fd.get("id")));
    revalidatePath(`/owners/statements/${String(fd.get("id"))}`);
  },
);

export type LineProblem = "text" | "amount" | "approved" | "gone";

/** STMT-10: a line written by hand; the amount is typed without a sign, the side gives it one. */
export const writeStatementLineAction = withPermission<
  [LineProblem | null, FormData],
  LineProblem | null
>(
  "statement:generate",
  { ...org, subject: (_, fd) => ({ kind: "owner_statement", id: String(fd.get("statementId")) }) },
  async (ctx, _, fd) => {
    const statementId = String(fd.get("statementId"));
    const st = isId(statementId) ? await (await owners(ctx)).statement(statementId) : null;
    if (!st) return "gone";
    const text = String(fd.get("text") ?? "").trim();
    if (text === "" || text.length > 120) return "text";
    const amount = decimalToMinor(String(fd.get("amount") ?? ""), st.currency);
    if (!amount) return "amount";
    const c = await container();
    const line = {
      statementId,
      text,
      amountMinor: fd.get("side") === "manager" ? -amount : amount,
      by: ctx.userId,
    };
    const done = await writeStatementLine(ownerDeps(c), ctx.orgId, line, (fn) => fn(ctx.tx));
    if (done === "approved") return "approved";
    revalidatePath("/owners", "layout");
    return done === "not_found" ? "gone" : null;
  },
);

export const takeBackStatementLineAction = withPermission<[FormData], void>(
  "statement:generate",
  { ...org, subject: (fd) => ({ kind: "owner_adjustment", id: String(fd.get("id")) }) },
  async (ctx, fd) => {
    const c = await container();
    const id = String(fd.get("id"));
    if (isId(id)) await takeBackStatementLine(ownerDeps(c), ctx.orgId, id, (fn) => fn(ctx.tx));
    revalidatePath("/owners", "layout");
  },
);

export const sendStatementAction = withPermission<[FormData], void>(
  "statement:send",
  { ...org, subject: (fd) => ({ kind: "owner_statement", id: String(fd.get("id")) }) },
  async (ctx, fd) => {
    const c = await container();
    await sendStatement(ownerDeps(c), ctx.orgId, String(fd.get("id")), (fn) => fn(ctx.tx));
    revalidatePath(`/owners/statements/${String(fd.get("id"))}`);
  },
);

const several = { ...org, subject: () => ({ kind: "owner_statement", id: "several" }) };
const chosen = (fd: FormData) => fd.getAll("id").map(String).filter(isId);

/** STMT-5: every draft of the list that carries no flag, approved in one go. */
export const approveStatementsAction = withPermission<[FormData], void>(
  "statement:approve",
  { ...several, auditInput: (fd) => ({ ids: chosen(fd) }) },
  async (ctx, fd) => {
    await approveStatements(
      ownerDeps(await container()),
      ctx.tx,
      ctx.orgId,
      chosen(fd),
      ctx.userId,
    );
    revalidatePath("/owners/statements");
  },
);

/** STMT-5: every approved statement of the list, each mailed to its owner. */
export const sendStatementsAction = withPermission<[FormData], void>(
  "statement:send",
  { ...several, auditInput: (fd) => ({ ids: chosen(fd) }) },
  async (ctx, fd) => {
    const { sent, failed } = await sendStatements(
      ownerDeps(await container()),
      ctx.orgId,
      chosen(fd),
      (fn) => ctx.tx.transaction(fn),
    );
    revalidatePath("/owners/statements");
    ctx.goTo(`/owners/statements?sent=${String(sent)}&failed=${String(failed)}`);
  },
);

export const resolveDisputeAction = withPermission<[FormData], void>(
  "statement:approve",
  { ...org, subject: (fd) => ({ kind: "owner_statement", id: String(fd.get("id")) }) },
  async (ctx, fd) => {
    await (await owners(ctx)).setDispute(String(fd.get("id")), "resolved", null);
    revalidatePath(`/owners/statements/${String(fd.get("id"))}`);
  },
);

// ---- payouts (spec 17 §17.4, PAY-1..3) -----------------------------------------------------

/** `payout:execute` is `!` in the matrix: step-up applies; four-eyes above the threshold parks the payout for a second person. */
export const initiatePayoutAction = withPermission<[FormData], void>(
  "payout:execute",
  { ...org, subject: (fd) => ({ kind: "owner_statement", id: String(fd.get("statementId")) }) },
  async (ctx, fd) => {
    const c = await container();
    const r = await initiatePayout(ctx.tx, ctx.orgId, c.crypto, {
      statementId: String(fd.get("statementId")),
      method: fd.get("method") === "manual" ? "manual" : "provider",
      initiatedBy: ctx.userId,
      reference: String(fd.get("reference") ?? "").trim() || null,
      providerKind: c.payouts.kind,
    }).catch((e: unknown) => {
      throw new HttpProblem(422, "payout", e instanceof Error ? e.message : String(e));
    });
    if (!r.awaitingApproval) await queuePayoutExecution(ctx, r.payoutId);
    revalidatePath(`/owners/statements/${String(fd.get("statementId"))}`);
    revalidatePath("/owners/payouts");
  },
);

export const approvePayoutAction = withPermission<[FormData], void>(
  "payout:execute",
  { ...org, subject: (fd) => ({ kind: "owner_payout", id: String(fd.get("id")) }) },
  async (ctx, fd) => {
    await (
      await owners(ctx)
    )
      .approvePayout(String(fd.get("id")), ctx.userId)
      .catch((e: unknown) => {
        throw new HttpProblem(422, "four_eyes", e instanceof Error ? e.message : String(e));
      });
    await queuePayoutExecution(ctx, String(fd.get("id")));
    revalidatePath("/owners/payouts");
  },
);

/** The provider call runs after the transaction (ADR-0007): the worker or the test drain picks up `payout.execute`. */
async function queuePayoutExecution(ctx: ActorCtx, payoutId: string): Promise<void> {
  await enqueueOutbox(ctx.tx, {
    type: "payout.execute",
    orgId: ctx.orgId as Id,
    aggregate: { kind: "owner_payout", id: payoutId as Id },
    payload: { payoutId },
    occurredAt: new Date().toISOString(),
    dedupeKey: `payout.execute:${payoutId}`,
  });
}

export const listPayouts = withPermission<[], PayoutRow[]>(
  "payout:read",
  { ...org, audit: false, opens: () => "/owners/payouts" },
  async (ctx) => (await owners(ctx)).payouts({}),
);
