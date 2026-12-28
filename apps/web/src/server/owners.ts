import {
  DrizzleMessagingRepository,
  DrizzleOwnerRepository,
  rawRows,
  sql,
  type OwnerRow,
} from "@pms/db";
import { executePayout, notifyTeam, type TeamNotice } from "@pms/jobs";
import { readTerms, type TermsProblem } from "@/lib/agreement-terms";
import { isDay, isId } from "@/lib/from-address";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";

export async function owners(ctx: ActorCtx): Promise<DrizzleOwnerRepository> {
  const c = await container();
  return new DrizzleOwnerRepository(ctx.tx, ctx.orgId, c.crypto);
}

/** OWN-3 / RBAC-9: a portal handler starts from the owner this login belongs to, or 403. */
export async function portalOwner(ctx: ActorCtx): Promise<OwnerRow> {
  const o = await (await owners(ctx)).ownerForUser(ctx.userId);
  if (!o) throw new HttpProblem(403, "not_an_owner", "This login is not linked to an owner");
  return o;
}

/** Driver errors wrap the database message in `cause`; read the whole chain. */
const errorChain = (e: unknown): string => {
  let out = "";
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur instanceof Error; i++) {
    out += ` ${cur.message}`;
    cur = cur.cause;
  }
  return out;
};

/** Why an agreement was not saved; the form says it in the reader's language. */
export type AgreementProblem = TermsProblem | "home" | "date" | "early" | "overlap";

/**
 * AGR-1..3: a first version, or a new one that takes over from its day on. The terms are read in the
 * currency of the listing; two agreements over the same units and dates are refused by the database
 * (INV-12), inside a savepoint so that the answer can still be given.
 */
export async function saveAgreement(
  ctx: ActorCtx,
  fd: FormData,
): Promise<{ ownerId: string } | { problem: AgreementProblem }> {
  const text = (k: string) => String(fd.get(k) ?? "").trim();
  const [propertyId, from, agreementKey] = [
    text("propertyId"),
    text("effectiveFrom"),
    text("agreementKey") || null,
  ];
  if (!isId(propertyId)) return { problem: "home" };
  if (!isDay(from)) return { problem: "date" };
  const currency = await propertyCurrency(ctx, propertyId);
  const read = readTerms(text, currency);
  if ("problem" in read) return read;
  const ownerId = text("ownerId");
  const repo = await owners(ctx);
  if (!isId(ownerId) || !(await repo.owner(ownerId))) return { problem: "home" };
  if (agreementKey) {
    const before = (await repo.listAgreements({ ownerId, propertyId })).filter(
      (a) => a.agreementKey === agreementKey,
    );
    if (before.length === 0) return { problem: "home" };
    if (before.some((a) => a.effectiveFrom >= from)) return { problem: "early" };
  }
  const unitIds = fd.getAll("unitIds").map(String).filter(isId);
  const { crypto } = await container();
  try {
    await ctx.tx.transaction((tx) =>
      new DrizzleOwnerRepository(tx, ctx.orgId, crypto).saveAgreement({
        ...read.terms,
        ownerId,
        propertyId,
        unitIds: unitIds.length > 0 ? unitIds : null,
        currency,
        effectiveFrom: from,
        effectiveTo: null,
        agreementKey,
        createdBy: ctx.userId,
      }),
    );
  } catch (e) {
    if (/INV-12|overlaps/.test(errorChain(e))) return { problem: "overlap" };
    throw e;
  }
  return { ownerId };
}

export async function propertyCurrency(ctx: ActorCtx, propertyId: string): Promise<string> {
  const [p] = await rawRows<{ currency: string }>(
    ctx.tx,
    sql`select currency from property where id = ${propertyId}`,
  );
  if (!p) throw new HttpProblem(404, "not_found", "Property not found");
  return p.currency;
}

/** PORT-2: owner actions notify the responsible manager through the outbox like any other actor's. */
export async function notifyManager(
  ctx: ActorCtx,
  notice: Pick<TeamNotice, "propertyId" | "params" | "path"> & { kind: string; text: string },
): Promise<void> {
  await notifyTeam(ctx.tx, ctx.orgId, new Date().toISOString(), {
    ...notice,
    to: null,
    dedupeKey: `${JSON.stringify([notice.propertyId, notice.params])}:${String(Date.now())}`,
  });
}

export const money = (minor: number, currency: string): string =>
  `${(minor / 100).toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;

/** Test hooks and the drain: run a queued payout now. */
export async function runPayoutNow(orgId: string, payoutId: string): Promise<void> {
  const c = await container();
  await executePayout(
    {
      db: c.db.db,
      clock: c.clock,
      crypto: c.crypto,
      log: c.log,
      mailer: c.mailer,
      payouts: c.payouts,
    },
    orgId,
    payoutId,
  );
}

/** What an owner and the team wrote to each other about a statement, oldest first. */
export async function ownerConversation(ctx: ActorCtx, threadId: string) {
  const { crypto, clock } = await container();
  const repo = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, crypto);
  const thread = await repo.detail(threadId, clock.now().toString());
  return (thread?.messages ?? [])
    .filter((m) => m.kind === "guest_message")
    .map((m) => ({
      id: m.id,
      mine: m.direction === "inbound",
      body: m.body,
      sentAt: m.sentAt,
    }));
}

/** Dispute threads land in the inbox as a `owner` conversation (ADR-0003). */
export async function openDisputeThread(
  ctx: ActorCtx,
  statementId: string,
  ownerName: string,
  body: string,
): Promise<string> {
  const c = await container();
  const repo = await owners(ctx);
  const st = await repo.statement(statementId);
  if (!st) throw new HttpProblem(404, "not_found", "Statement not found");
  const msgs = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, c.crypto);
  const { threadId } = await msgs.upsertFromProvider(
    st.propertyId,
    {
      id: `dispute:${statementId}`,
      provider: "owner",
      guestName: ownerName,
      kind: "inquiry",
      state: "open",
      updatedAt: new Date().toISOString(),
      messages: [
        {
          id: `dispute:${statementId}:${String(Date.now())}`,
          direction: "inbound",
          authorType: "guest",
          body,
          sentAt: new Date().toISOString(),
        },
      ],
    },
    new Date().toISOString(),
  );
  await msgs.setTags(threadId, ["dispute", `statement:${statementId.slice(-6)}`]);
  await repo.setDispute(statementId, "open", threadId);
  return threadId;
}
