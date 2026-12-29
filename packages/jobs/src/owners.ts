import {
  computeStatement,
  fourEyesRequired,
  Money,
  periodEndingBefore,
  restatementAdjustments,
  type Clock,
  type Crypto,
  type Id,
  type LocalDate,
  type PayoutProvider,
  type StatementInput,
  type StatementResult,
} from "@pms/core";
import {
  asSystem,
  DrizzleOwnerRepository,
  enqueueOutbox,
  listingToday,
  portfolioToday,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type Tx,
  inTurn,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { askAccountMail } from "./account-mail.js";
import type { TxRunner } from "./channels.js";
import { eachOrg, oneByOne } from "./each-org.js";
import { pdfDataUri, textPdf } from "./statement-pdf.js";

export interface OwnerDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  payouts: PayoutProvider;
}

const repoFor = (deps: OwnerDeps, tx: Tx, orgId: string) =>
  new DrizzleOwnerRepository(tx, orgId, deps.crypto);
const money = (minor: number, currency: string): string =>
  `${Money.of(minor, currency).toDecimalString()} ${currency}`;

/**
 * Build the engine's input for one agreement key and period, entirely from the
 * recorded terms and the ledgers (AGR-3): nights, approved expenses, owner
 * stays, restatements of nights billed on sent statements, and the previous
 * statement's hold-back. Pure data out; the caller runs `computeStatement`.
 */
export async function statementInput(
  repo: DrizzleOwnerRepository,
  agreementKey: string,
  period: { from: string; to: string },
  /** The day it is at a listing: what we put right is dated with it. */
  todayAt: (propertyId: string) => Promise<LocalDate>,
  currentDraftId: string | null,
): Promise<{
  input: StatementInput;
  ownerId: string;
  propertyId: string;
  previousId: string | null;
} | null> {
  const segments = await repo.segmentsFor(agreementKey, period);
  const latest = segments.at(-1);
  if (!latest) return null;
  const nights = (await inTurn(segments.map((s) => () => repo.nightsFor(s, period)))).flat();
  // a night belongs to one segment: the terms in force on its date; dedupe across segments by (room, date)
  const seen = new Set<string>();
  const uniqueNights = nights.filter((n) => {
    const k = `${n.roomKey}:${n.date}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const expenses = (
    await inTurn(segments.map((s) => () => repo.approvedExpensesFor(s, period, currentDraftId)))
  ).flat();
  const uniqueExpenses = expenses.filter((e, i) => expenses.findIndex((x) => x.id === e.id) === i);
  const ownerStays = await repo.ownerStayNightsFor(latest, period);
  const billed = await repo.billedNights(agreementKey);
  const current = await repo.currentNightStates(
    [...new Set(billed.map((b) => b.bookingId))],
    latest.propertyId,
  );
  const already = await repo.billedAdjustmentIds(agreementKey, currentDraftId);
  const asOf = (await todayAt(latest.propertyId)).toString();
  const adjustments = restatementAdjustments(billed, current, asOf).filter(
    (a) => !already.has(a.id),
  );
  const previous = await repo.previousStatement(agreementKey, period.from);
  return {
    input: {
      period,
      currency: latest.currency,
      segments,
      nights: uniqueNights,
      expenses: uniqueExpenses,
      ownerStays,
      adjustments,
      holdBackReleasedMinor: previous ? Number(previous.totals.holdBackRetained ?? 0) : 0,
      ownerStayNightsUsedBefore: await repo.ownerStayNightsUsedBefore(
        latest.ownerId,
        latest.propertyId,
        period.from,
      ),
    },
    ownerId: latest.ownerId,
    propertyId: latest.propertyId,
    previousId: previous?.id ?? null,
  };
}

/** Review aids (STMT-5): what looks different from last period. */
export function anomalies(
  result: StatementResult,
  previous: { totals: Record<string, number> } | null,
): string[] {
  const out: string[] = [];
  const t = result.totals;
  if (t.netDue < 0) out.push("net due is negative: the owner owes the manager this period");
  if (previous) {
    const prevGross = Number(previous.totals.grossRevenue ?? 0);
    if (prevGross > 0 && Math.abs(t.grossRevenue - prevGross) / prevGross > 0.5)
      out.push(
        `gross revenue moved ${String(Math.round(((t.grossRevenue - prevGross) / prevGross) * 100))}% against the previous statement`,
      );
  }
  if (t.estimatedCommissionNights > 0)
    out.push(`${String(t.estimatedCommissionNights)} night(s) use an estimated OTA commission`);
  if (t.adjustments !== 0)
    out.push(`adjustments of ${String(t.adjustments)} minor units restate earlier statements`);
  if (result.lines.some((l) => l.kind === "expense" && l.basis.receipt === false))
    out.push("an expense without a receipt is billed");
  return out;
}

/** Generate (or regenerate) the draft for one agreement key and period. Idempotent: the same inputs write the same statement. */
export async function generateStatement(
  deps: OwnerDeps,
  orgId: string,
  agreementKey: string,
  period: { from: string; to: string },
  run: TxRunner = (fn) => asSystem(deps.db, orgId, fn),
): Promise<{ id: string; changed: boolean; netDue: number } | null> {
  return run(async (tx) => {
    const repo = repoFor(deps, tx, orgId);
    const [draft] = (await repo.statements({ agreementKey })).filter(
      (s) => s.periodFrom === period.from && s.state === "draft",
    );
    const built = await statementInput(
      repo,
      agreementKey,
      period,
      (propertyId) => listingToday(tx, propertyId, deps.clock),
      draft?.id ?? null,
    );
    if (!built) return null;
    const result = computeStatement(built.input);
    const inputHash = deps.crypto.sha256Hex(JSON.stringify(built.input));
    const previous = built.previousId
      ? ((await repo.statements({ agreementKey })).find((s) => s.id === built.previousId) ?? null)
      : null;
    const saved = await repo.saveDraft({
      ownerId: built.ownerId,
      agreementKey,
      propertyId: built.propertyId,
      result,
      inputHash,
      nights: built.input.nights,
      anomalies: anomalies(result, previous),
      previousStatementId: built.previousId,
    });
    return { id: saved.id, changed: saved.changed, netDue: result.totals.netDue };
  });
}

/**
 * The scheduled run (spec 17 §17.2): every agreement whose latest period has ended gets a draft;
 * existing drafts are refreshed. `run` keeps one organisation's sweep inside the caller's
 * transaction ("Generate <month> statements" on the Owners page).
 */
export async function generateDueStatements(
  deps: OwnerDeps,
  orgId?: string,
  run?: TxRunner,
): Promise<{ generated: number; refreshed: number }> {
  const orgs = orgId
    ? [orgId]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ org_id: string }>(tx, sql`select distinct org_id from owner_agreement`),
        )
      ).map((r) => r.org_id);
  const out = { generated: 0, refreshed: 0 };
  await eachOrg(deps.log, "statements.sweep", orgs, async (org) => {
    const inOrg: TxRunner = run && orgId ? run : (fn) => asSystem(deps.db, org, fn);
    const keys = await inOrg(async (tx) => {
      const repo = repoFor(deps, tx, org);
      const today = (await portfolioToday(tx, org, deps.clock)).toString();
      const monthly = await repo.agreementKeysActive(periodEndingBefore("monthly", today));
      const fortnightly = await repo.agreementKeysActive(periodEndingBefore("fortnightly", today));
      return [
        ...monthly.filter((k) => k.frequency === "monthly"),
        ...fortnightly.filter((k) => k.frequency === "fortnightly"),
      ];
    });
    for (const k of keys) {
      const { period, existing } = await inOrg(async (tx) => ({
        // a month is over when it is over at the listing
        period: periodEndingBefore(
          k.frequency,
          (await listingToday(tx, k.propertyId, deps.clock)).toString(),
        ),
        existing: await repoFor(deps, tx, org).statements({ agreementKey: k.agreementKey }),
      }));
      const forPeriod = existing.find((s) => s.periodFrom === period.from);
      if (forPeriod && forPeriod.state !== "draft") continue;
      try {
        const r = await generateStatement(deps, org, k.agreementKey, period, inOrg);
        if (!r) continue;
        if (forPeriod) {
          if (r.changed) out.refreshed++;
        } else out.generated++;
      } catch (e) {
        deps.log.warn(
          {
            orgId: org,
            agreementKey: k.agreementKey,
            err: e instanceof Error ? e.message : String(e),
          },
          "statement.generate.failed",
        );
      }
    }
  });
  return out;
}

/** Statement text for the PDF and the mail: every line, the segments and the basis printed (STMT-1, STMT-6). */
export function renderStatementText(
  st: {
    ownerName: string;
    propertyTitle: string;
    periodFrom: string;
    periodTo: string;
    currency: string;
    totals: Record<string, number>;
    segments: unknown[];
    warnings: string[];
  },
  lines: Array<{
    date: string;
    kind: string;
    description: string;
    amountMinor: number;
    agreementVersion: number;
  }>,
): string[] {
  const out: string[] = [];
  const to = new Date(Date.parse(st.periodTo) - 86_400_000).toISOString().slice(0, 10);
  out.push(
    `Owner: ${st.ownerName}`,
    `Property: ${st.propertyTitle}`,
    `Period: ${st.periodFrom} to ${to}`,
    `Currency: ${st.currency}`,
    "",
  );
  for (const seg of st.segments as Array<{
    version: number;
    from: string;
    to: string;
    commissionBasis: string;
    model: { kind: string; rateBps?: number; amountMinor?: number };
  }>) {
    const m = seg.model;
    const how =
      m.kind === "commission_pct"
        ? `${String((m.rateBps ?? 0) / 100)}% commission`
        : m.kind === "fixed_fee"
          ? `fixed fee ${money(m.amountMinor ?? 0, st.currency)}`
          : m.kind === "guaranteed_rent"
            ? `guaranteed rent ${money(m.amountMinor ?? 0, st.currency)}`
            : "tiered commission";
    out.push(
      `Agreement v${String(seg.version)} (${seg.from} to ${seg.to}): ${how} on ${seg.commissionBasis.replace(/_/g, " ")} basis`,
    );
  }
  out.push("", "Lines");
  for (const l of lines)
    out.push(
      `  ${l.date}  ${l.kind.padEnd(16)} ${l.description.slice(0, 60).padEnd(60)} ${money(l.amountMinor, st.currency).padStart(16)}`,
    );
  const t = st.totals;
  out.push(
    "",
    `Gross booking revenue          ${money(t.grossRevenue ?? 0, st.currency)}`,
    `- OTA commission               ${money(t.otaCommission ?? 0, st.currency)}`,
    `- Taxes withheld by OTA        ${money(t.withheldTax ?? 0, st.currency)}`,
    `= Revenue basis                ${money(t.revenueBasis ?? 0, st.currency)}`,
    `- Management fee               ${money(t.managementFee ?? 0, st.currency)}`,
    `- VAT on fee                   ${money(t.feeVat ?? 0, st.currency)}`,
    `- Rebillable expenses          ${money(t.expenses ?? 0, st.currency)}`,
    `+ Cleaning fees to owner       ${money(t.cleaning ?? 0, st.currency)}`,
    `- Owner stay charges           ${money(t.ownerStays ?? 0, st.currency)}`,
    `+/- Adjustments                ${money(t.adjustments ?? 0, st.currency)}`,
    `+ Hold-back released           ${money(t.holdBackReleased ?? 0, st.currency)}`,
    `- Hold-back retained           ${money(t.holdBackRetained ?? 0, st.currency)}`,
    `= Net due to owner             ${money(t.netDue ?? 0, st.currency)}`,
    `Payable now                    ${money(t.payable ?? 0, st.currency)}`,
  );
  if (st.warnings.length) out.push("", ...st.warnings.map((w) => `Note: ${w}`));
  return out;
}

/** STMT-5 send: PDF, portal (the row itself) and email; the state moves to `sent` and the statement freezes (INV-13). */
export async function sendStatement(
  deps: OwnerDeps,
  orgId: string,
  statementId: string,
  run: TxRunner = (fn) => asSystem(deps.db, orgId, fn),
): Promise<{ pdfBytes: number; mailedTo: string | null }> {
  return run(async (tx) => {
    const repo = repoFor(deps, tx, orgId);
    const st = await repo.statement(statementId);
    if (!st) throw new Error("statement not found");
    const owner = await repo.owner(st.ownerId);
    const text = renderStatementText(st, st.lines);
    const pdf = textPdf(text, { title: `Owner statement ${st.periodFrom.slice(0, 7)}` });
    await repo.markSent(statementId, pdfDataUri(pdf));
    // the owner's mail leaves once the statement is really sent (ADR-0007)
    const mailedTo = owner?.email ?? null;
    if (mailedTo)
      await askAccountMail(deps, tx, orgId, { template: "owner_statement", statementId });
    return { pdfBytes: pdf.length, mailedTo };
  });
}

/** STMT-5: approved statements go out by themselves after N days when the org enables it (default 7). */
export async function autoSendStatements(deps: OwnerDeps, orgId?: string): Promise<number> {
  const orgs = orgId
    ? [orgId]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ org_id: string }>(
            tx,
            sql`select distinct org_id from owner_statement where state = 'approved'`,
          ),
        )
      ).map((r) => r.org_id);
  const sent = await eachOrg(deps.log, "statements.autosend", orgs, async (org) => {
    const ids = await asSystem(deps.db, org, async (tx) => {
      const repo = repoFor(deps, tx, org);
      const enabled = (await repo.orgSetting("statement_auto_send")) !== "off";
      if (!enabled) return [];
      return repo.approvedOlderThan(
        Number((await repo.orgSetting("statement_auto_send_days")) ?? 7),
      );
    });
    const done = await oneByOne(
      ids,
      (id) => sendStatement(deps, org, id),
      (id, err) => {
        deps.log.error({ orgId: org, statementId: id, err }, "statement.send.failed");
      },
    );
    return done.length;
  });
  return sent.reduce((n, k) => n + k, 0);
}

/**
 * How long an order to pay somebody stands. One that nobody carried out in two days (a worker that
 * was off, an order that was lost) is not carried out later by itself: the owner may have been paid
 * another way by then. The payout says that it was never sent and can be paid again.
 */
const PAYOUT_STANDS_MS = 2 * 86_400_000;

/** Asks the worker to carry a payout out, once the change that allows it is written (ADR-0007). */
export async function askPayout(
  tx: Tx,
  orgId: string,
  payoutId: string,
  nowIso: string,
): Promise<void> {
  await enqueueOutbox(tx, {
    type: "payout.execute",
    orgId: orgId as Id,
    aggregate: { kind: "owner_payout", id: payoutId as Id },
    payload: { payoutId },
    occurredAt: nowIso,
    dedupeKey: `payout.execute:${payoutId}`,
  });
}

/**
 * PAY-1/2: a payout moves money through the port (or records a manual transfer).
 * The provider call happens outside the transaction; the state lands afterwards.
 */
export async function executePayout(
  deps: OwnerDeps,
  orgId: string,
  payoutId: string,
  askedAt: string | null = null,
): Promise<{ state: string; providerRef: string | null }> {
  const p = await asSystem(deps.db, orgId, async (tx) => {
    const repo = repoFor(deps, tx, orgId);
    const [row] = (await repo.payouts({})).filter((x) => x.id === payoutId);
    if (!row) throw new Error("payout not found");
    const destination = await repo.payoutDestination(row.ownerId);
    return { ...row, destination };
  });
  // the event may be delivered twice: what is under way or settled is left as it is
  if (p.state !== "pending") return { state: p.state, providerRef: p.providerRef };
  if (p.method === "manual") {
    await asSystem(deps.db, orgId, (tx) =>
      repoFor(deps, tx, orgId).updatePayout(payoutId, { state: "paid", providerRef: p.reference }),
    );
    return { state: "paid", providerRef: p.reference };
  }
  const late =
    askedAt !== null && deps.clock.now().epochMilliseconds - Date.parse(askedAt) > PAYOUT_STANDS_MS;
  if (late || !p.destination) {
    const failureReason = late ? "never_sent" : "no_destination";
    await asSystem(deps.db, orgId, (tx) =>
      repoFor(deps, tx, orgId).updatePayout(payoutId, { state: "failed", failureReason }),
    );
    deps.log.warn({ orgId, payoutId, askedAt, failureReason }, "payout.not_sent");
    return { state: "failed", providerRef: null };
  }
  const outcome = await deps.payouts.createTransfer({
    payoutId,
    ownerId: p.ownerId,
    destinationRef: p.destination,
    amountMinor: p.amountMinor,
    currency: p.currency,
    description: `Owner statement ${p.statementId.slice(-6)}`,
    idempotencyKey: `payout:${payoutId}`,
  });
  await asSystem(deps.db, orgId, (tx) =>
    repoFor(deps, tx, orgId).updatePayout(payoutId, {
      state: outcome.state,
      providerRef: outcome.providerRef,
      failureReason: outcome.failureReason ?? null,
    }),
  );
  if (outcome.state === "failed")
    deps.log.error({ orgId, payoutId, reason: outcome.failureReason }, "payout.failed");
  return { state: outcome.state, providerRef: outcome.providerRef };
}

/**
 * PAY-2: in-transit payouts are polled until the provider settles or fails them. One whose order
 * was lost says so after two days instead of waiting for ever.
 */
export async function pollPayouts(
  deps: OwnerDeps,
  orgId?: string,
): Promise<{ paid: number; failed: number }> {
  const rows = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string; org_id: string; provider_ref: string }>(
      tx,
      sql`select id, org_id, provider_ref from owner_payout where state = 'in_transit' and provider_ref is not null ${orgId ? sql`and org_id = ${orgId}` : sql``}`,
    ),
  );
  const out = { paid: 0, failed: 0 };
  const since = new Date(deps.clock.now().epochMilliseconds - PAYOUT_STANDS_MS).toISOString();
  const lost = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string; org_id: string; asked: string }>(
      tx,
      sql`select id, org_id, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as asked from owner_payout where state = 'pending' and updated_at < ${since} ${orgId ? sql`and org_id = ${orgId}` : sql``}`,
    ),
  );
  const states = await oneByOne(
    [
      ...lost.map((r) => ({
        ...r,
        look: async () => (await executePayout(deps, r.org_id, r.id, r.asked)).state,
      })),
      ...rows.map((r) => ({ ...r, look: () => transferred(deps, r) })),
    ],
    (r) => r.look(),
    (r, err) => {
      deps.log.error({ orgId: r.org_id, payoutId: r.id, err }, "payouts.poll.failed");
    },
  );
  for (const state of states)
    if (state === "paid") out.paid++;
    else if (state !== null) out.failed++;
  return out;
}

/** What the provider says about a transfer, kept once it is settled; null while it is under way. */
async function transferred(
  deps: OwnerDeps,
  r: { id: string; org_id: string; provider_ref: string },
): Promise<string | null> {
  const o = await deps.payouts.getTransfer(r.provider_ref);
  if (o.state === "in_transit" || o.state === "pending") return null;
  await asSystem(deps.db, r.org_id, (tx) =>
    repoFor(deps, tx, r.org_id).updatePayout(r.id, {
      state: o.state,
      failureReason: o.failureReason ?? null,
    }),
  );
  return o.state;
}

/** Start a payout for a sent statement: four-eyes above the org threshold parks it as awaiting_approval (PAY-1). */
export async function initiatePayout(
  tx: Tx,
  orgId: string,
  crypto: Crypto,
  input: {
    statementId: string;
    method: "manual" | "provider";
    initiatedBy: string;
    reference: string | null;
    providerKind: string;
  },
): Promise<{ payoutId: string; awaitingApproval: boolean; amountMinor: number }> {
  const repo = new DrizzleOwnerRepository(tx, orgId, crypto);
  const st = await repo.statement(input.statementId);
  if (!st) throw new Error("statement not found");
  if (st.state !== "sent")
    throw new Error(`statement is ${st.state}; only a sent statement is paid`);
  if (st.payouts.some((p) => p.state !== "failed"))
    throw new Error("a payout already exists for this statement");
  const amount = Number(st.totals.payable ?? 0);
  if (amount <= 0) throw new Error("nothing payable on this statement");
  const awaitingApproval = fourEyesRequired(amount, await repo.fourEyesThreshold());
  const payoutId = await repo.createPayout({
    statementId: st.id,
    ownerId: st.ownerId,
    amountMinor: amount,
    currency: st.currency,
    method: input.method === "manual" ? "manual" : input.providerKind,
    initiatedBy: input.initiatedBy,
    awaitingApproval,
    reference: input.reference,
  });
  return { payoutId, awaitingApproval, amountMinor: amount };
}

export type RepairCharge =
  /** The owner's expense says what the repair says; somebody approves it on the expenses page. */
  | "submitted"
  /** The owner is not asked to pay for it, or no longer. */
  | "none"
  /** Approved, or on a statement already: the cost is no longer the repair's to change. */
  | "settled";

/**
 * What a fixed repair costs its owner (spec 08 §8.8, spec 17 EXP-1): one submitted expense, which
 * follows the repair for as long as nobody has approved it. It goes away when the repair is opened
 * again or the owner is not to pay after all. One that was refused stays as it is; another amount
 * asks again.
 */
export async function followRepairCost(
  tx: Tx,
  orgId: string,
  crypto: Crypto,
  issueId: string,
  by: string | null,
): Promise<RepairCharge> {
  const [i] = await rawRows<{
    propertyId: string;
    unitId: string | null;
    words: string;
    vendor: string | null;
    cost: string | null;
    currency: string;
    /** On the place's own calendar: the statement it lands on goes by it. */
    fixedOn: string | null;
    /** Fixed, with a cost, ticked for the owner, and the agreement lets the owner pay for repairs. */
    charge: boolean;
    expenseId: string | null;
    expense: string | null;
    asked: string | null;
  }>(
    tx,
    sql`select m.property_id as "propertyId", m.unit_id as "unitId", coalesce(nullif(trim(m.outcome), ''), m.description) as words, m.vendor, m.cost_minor::text as cost, p.currency,
        (m.closed_at at time zone p.timezone)::date::text as "fixedOn", x.id as "expenseId", x.amount_minor::text as asked,
        case when x.statement_id is not null then 'billed' else x.state end as expense,
        m.state = 'closed' and m.rebill_to_owner and coalesce(m.cost_minor, 0) > 0 and coalesce(a.pays, false) as charge
      from maintenance_issue m join property p on p.id = m.property_id left join owner_expense x on x.id = m.owner_expense_id
        left join lateral (
          select coalesce(deductibles->'maintenance'->>'kind', '') <> 'absorbed' as pays from owner_agreement
          where property_id = p.id and effective_from <= (coalesce(m.closed_at, now()) at time zone p.timezone)::date
            and (effective_to is null or effective_to > (coalesce(m.closed_at, now()) at time zone p.timezone)::date) order by effective_from desc limit 1
        ) a on true
      where m.id = ${issueId} and m.org_id = ${orgId}`,
  );
  if (!i) return "none";
  if (i.expense === "approved" || i.expense === "billed") return "settled";
  const repo = new DrizzleOwnerRepository(tx, orgId, crypto);
  if (!i.charge || i.cost === null || i.fixedOn === null) {
    if (i.expenseId && i.expense === "submitted") await repo.withdrawExpense(i.expenseId);
    return "none";
  }
  const amountMinor = Number(i.cost);
  if (i.expenseId && i.expense === "submitted") {
    await repo.reviseExpense(i.expenseId, {
      amountMinor,
      description: i.words,
      vendor: i.vendor,
      date: i.fixedOn,
    });
    return "submitted";
  }
  if (i.expense === "rejected" && Number(i.asked) === amountMinor) return "none";
  await repo.createExpense({
    propertyId: i.propertyId,
    unitId: i.unitId,
    date: i.fixedOn,
    category: "maintenance",
    vendor: i.vendor,
    description: i.words,
    amountMinor,
    currency: i.currency,
    receiptRef: null,
    rebillable: true,
    rebillReason: null,
    submittedBy: by,
    maintenanceIssueId: issueId,
  });
  return "submitted";
}
