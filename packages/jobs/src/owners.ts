import {
  computeStatement,
  fourEyesRequired,
  Money,
  periodEndingBefore,
  type Clock,
  type Crypto,
  type Mailer,
  type PayoutProvider,
  type StatementResult,
} from "@pms/core";
import {
  asSystem,
  DrizzleOwnerCorrectionsRepository,
  DrizzleOwnerRepository,
  listingToday,
  portfolioToday,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type PayoutRow,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import type { TxRunner } from "./channels.js";
import { eachOrg, oneByOne } from "./each-org.js";
import { notifyTeam } from "./notifications.js";
import { PAYOUT_REASON, payoutReason } from "./payout-reasons.js";
import { paperFormat, statementDocument } from "./statement-document.js";
import { statementInput } from "./statement-input.js";
import { pdfDataUri } from "./statement-pdf.js";

export interface OwnerDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
  payouts: PayoutProvider;
  /** Base URL of the owner portal in statement mails. */
  appUrl?: string;
}

const repoFor = (deps: OwnerDeps, tx: Tx, orgId: string) =>
  new DrizzleOwnerRepository(tx, orgId, deps.crypto);
const money = (minor: number, currency: string): string =>
  `${Money.of(minor, currency).toDecimalString()} ${currency}`;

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
      { tx, orgId, repo },
      agreementKey,
      period,
      draft?.id ?? null,
    );
    if (!built) return null;
    const result = computeStatement(built.input);
    const inputHash = deps.crypto.sha256Hex(JSON.stringify(built.input));
    const saved = await repo.saveDraft({
      ownerId: built.ownerId,
      agreementKey,
      propertyId: built.propertyId,
      result,
      inputHash,
      nights: built.input.nights,
      anomalies: anomalies(result, built.previous),
      previousStatementId: built.previous?.id ?? null,
    });
    await new DrizzleOwnerCorrectionsRepository(tx, orgId).standOn(
      saved.id,
      built.written.map((w) => w.id),
    );
    return { id: saved.id, changed: saved.changed, netDue: result.totals.netDue };
  });
}

/** Works the open drafts of an agreement out again, after something they are made of has changed. */
async function refreshDrafts(
  deps: OwnerDeps,
  orgId: string,
  agreementKey: string,
  tx: Tx,
): Promise<void> {
  const open = await repoFor(deps, tx, orgId).statements({ agreementKey, state: "draft" });
  // the earlier one first: what it carries forward belongs on the later one
  for (const d of open.sort((a, b) => a.periodFrom.localeCompare(b.periodFrom)))
    await generateStatement(
      deps,
      orgId,
      agreementKey,
      { from: d.periodFrom, to: d.periodTo },
      (fn) => fn(tx),
    );
}

/**
 * STMT-10: a line somebody writes by hand, for the owner (above zero) or at the owner's expense. It
 * stands on the draft it was written on. A statement that has gone out never changes (INV-13), so
 * there it is kept for the next one and says which statement it is about.
 */
export async function writeStatementLine(
  deps: OwnerDeps,
  orgId: string,
  line: { statementId: string; text: string; amountMinor: number; by: string },
  run: TxRunner = (fn) => asSystem(deps.db, orgId, fn),
): Promise<"written" | "next" | "not_found" | "approved"> {
  return run(async (tx) => {
    const st = await repoFor(deps, tx, orgId).statement(line.statementId);
    if (!st) return "not_found";
    if (st.state === "approved") return "approved";
    const draft = st.state === "draft";
    await new DrizzleOwnerCorrectionsRepository(tx, orgId).write({
      agreementKey: st.agreementKey,
      originStatementId: draft ? null : st.id,
      text: line.text,
      amountMinor: line.amountMinor,
      currency: st.currency,
      by: line.by,
    });
    await refreshDrafts(deps, orgId, st.agreementKey, tx);
    return draft ? "written" : "next";
  });
}

/** Takes a line written by hand away again; one that stands on an approved or sent statement stays. */
export async function takeBackStatementLine(
  deps: OwnerDeps,
  orgId: string,
  id: string,
  run: TxRunner = (fn) => asSystem(deps.db, orgId, fn),
): Promise<boolean> {
  return run(async (tx) => {
    const key = await new DrizzleOwnerCorrectionsRepository(tx, orgId).takeBack(id);
    if (key) await refreshDrafts(deps, orgId, key, tx);
    return key !== null;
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
    const [org] = await rawRows<{ name: string }>(
      tx,
      sql`select name from organization where id = ${orgId}`,
    );
    const locale = owner?.locale ?? "en";
    const pdf = statementDocument(st, {
      organization: org?.name ?? "",
      locale,
      issued: deps.clock.now().toString(),
    });
    await repo.markSent(statementId, pdfDataUri(pdf));
    let mailedTo: string | null = null;
    if (owner?.email) {
      mailedTo = owner.email;
      const total = (key: string) => Number(st.totals[key] ?? 0);
      const month = st.periodFrom.slice(0, 7);
      await deps.mailer.send({
        to: owner.email,
        template: "owner_statement",
        locale: owner.locale,
        params: {
          period: month,
          property: st.propertyTitle,
          netDue: paperFormat(locale, st.currency).money(total("netDue")),
          // nothing is paid out this time, so the mail does not read as if it were
          ...(total("payable") > 0 ? {} : { carried: total("netDue") < 0 ? "owed" : "kept" }),
          portalUrl: `${deps.appUrl ?? ""}/owner/statements/${statementId}`,
          attachment: pdfDataUri(pdf),
          attachmentName: `statement-${month}.pdf`,
        },
      });
    }
    return { pdfBytes: pdf.length, mailedTo };
  });
}

/**
 * STMT-5: month end, several drafts approved in one go. A draft that carries a flag is left for
 * somebody to read, whatever the page showed that asked for it.
 */
export async function approveStatements(
  deps: OwnerDeps,
  tx: Tx,
  orgId: string,
  ids: readonly string[],
  by: string,
): Promise<number> {
  const repo = repoFor(deps, tx, orgId);
  const clear = (await repo.statements({ state: "draft" })).filter(
    (s) => ids.includes(s.id) && s.anomalies.length === 0,
  );
  for (const s of clear) await repo.approve(s.id, by);
  return clear.length;
}

/** The same for sending. A mail that does not go out holds back its own statement, and no other. */
export async function sendStatements(
  deps: OwnerDeps,
  orgId: string,
  ids: readonly string[],
  run: TxRunner = (fn) => asSystem(deps.db, orgId, fn),
): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  for (const id of ids)
    try {
      await sendStatement(deps, orgId, id, run);
      out.sent++;
    } catch (e) {
      out.failed++;
      deps.log.error(
        { orgId, statementId: id, err: e instanceof Error ? e.message : String(e) },
        "statement.send.failed",
      );
    }
  return out;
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
    return (await sendStatements(deps, org, ids)).sent;
  });
  return sent.reduce((n, k) => n + k, 0);
}

/**
 * PAY-1/2: a payout moves money through the port (or records a manual transfer).
 * The provider call happens outside the transaction; the state lands afterwards.
 */
export async function executePayout(
  deps: OwnerDeps,
  orgId: string,
  payoutId: string,
): Promise<{ state: string; providerRef: string | null }> {
  const p = await asSystem(deps.db, orgId, async (tx) => {
    const repo = repoFor(deps, tx, orgId);
    const [row] = (await repo.payouts({})).filter((x) => x.id === payoutId);
    if (!row) throw new Error("payout not found");
    if (row.state !== "pending") throw new Error(`payout is ${row.state}`);
    const destination = await repo.payoutDestination(row.ownerId);
    return { ...row, destination };
  });
  if (p.method === "manual") {
    // the money went by bank already: it was paid when somebody wrote that down, not now
    await asSystem(deps.db, orgId, (tx) =>
      repoFor(deps, tx, orgId).updatePayout(payoutId, {
        state: "paid",
        providerRef: p.reference,
        paidAt: p.updatedAt,
      }),
    );
    return { state: "paid", providerRef: p.reference };
  }
  if (!p.destination) {
    await payoutFailed(deps, orgId, p, PAYOUT_REASON.noDestination);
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
  if (outcome.state === "failed")
    await payoutFailed(deps, orgId, p, outcome.failureReason ?? null, outcome.providerRef);
  else
    await asSystem(deps.db, orgId, (tx) =>
      repoFor(deps, tx, orgId).updatePayout(payoutId, {
        state: outcome.state,
        providerRef: outcome.providerRef,
      }),
    );
  return { state: outcome.state, providerRef: outcome.providerRef };
}

/** PAY-2: a payout that failed says why, and finance hears of it. */
async function payoutFailed(
  deps: OwnerDeps,
  orgId: string,
  p: Pick<PayoutRow, "id" | "statementId" | "ownerName" | "amountMinor" | "currency">,
  reason: string | null,
  providerRef?: string | null,
): Promise<void> {
  deps.log.error({ orgId, payoutId: p.id, reason }, "payout.failed");
  await asSystem(deps.db, orgId, async (tx) => {
    const repo = repoFor(deps, tx, orgId);
    await repo.updatePayout(p.id, {
      state: "failed",
      failureReason: reason,
      ...(providerRef ? { providerRef } : {}),
    });
    const statement = await repo.statement(p.statementId);
    await notifyTeam(tx, orgId, deps.clock.now().toString(), {
      kind: "payout_failed",
      to: null,
      propertyId: statement?.propertyId ?? null,
      params: {
        owner: p.ownerName,
        amount: money(p.amountMinor, p.currency),
        detail: payoutReason(reason ?? "", "en"),
        detail_fr: payoutReason(reason ?? "", "fr"),
        detail_ar: payoutReason(reason ?? "", "ar"),
        ...(statement ? { period: statement.periodFrom } : {}),
      },
      path: `/owners/statements/${p.statementId}`,
      dedupeKey: p.id,
    });
  });
}

/** After this long nobody sends money by itself any more: the owner may have been paid by hand since. */
const STILL_WANTED = "2 days";

/**
 * Consumer of `payout.execute` (PAY-1, PAY-2). The same payout twice is carried out once, and one that
 * waited for days is not sent but handed back, to be started again by a person.
 */
export async function carryOutPayout(
  deps: OwnerDeps,
  orgId: string,
  payoutId: string,
): Promise<string | null> {
  const p = await asSystem(deps.db, orgId, async (tx) => {
    const [row] = (await repoFor(deps, tx, orgId).payouts({ state: "pending" })).filter(
      (x) => x.id === payoutId,
    );
    if (!row) return null;
    const [age] = await rawRows<{ late: boolean }>(
      tx,
      sql`select ${row.updatedAt}::timestamptz < now() - ${STILL_WANTED}::interval as late`,
    );
    return { ...row, late: age?.late === true };
  });
  if (!p) return null;
  if (p.late && p.method !== "manual") {
    await payoutFailed(deps, orgId, p, PAYOUT_REASON.tooLate);
    return "failed";
  }
  return (await executePayout(deps, orgId, payoutId)).state;
}

/** The sweep behind the event: payouts somebody asked for a while ago that nothing has carried out. */
export async function carryOutLatePayouts(deps: OwnerDeps, orgId?: string): Promise<number> {
  const rows = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string; org_id: string }>(
      tx,
      sql`select id, org_id from owner_payout where state = 'pending' and updated_at < now() - interval '10 minutes'
          ${orgId ? sql`and org_id = ${orgId}` : sql``} order by updated_at`,
    ),
  );
  for (const r of rows)
    await carryOutPayout(deps, r.org_id, r.id).catch((e: unknown) => {
      deps.log.error(
        { orgId: r.org_id, payoutId: r.id, err: e instanceof Error ? e.message : String(e) },
        "payout.carry_out.failed",
      );
    });
  return rows.length;
}

/** PAY-2: in-transit payouts are polled until the provider settles or fails them. */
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
  const poll = async (r: (typeof rows)[number]) => {
    const o = await deps.payouts.getTransfer(r.provider_ref);
    if (o.state === "in_transit" || o.state === "pending") return;
    if (o.state === "paid") {
      await asSystem(deps.db, r.org_id, (tx) =>
        repoFor(deps, tx, r.org_id).updatePayout(r.id, { state: "paid" }),
      );
      out.paid++;
      return;
    }
    const [p] = await asSystem(deps.db, r.org_id, async (tx) =>
      (await repoFor(deps, tx, r.org_id).payouts({})).filter((x) => x.id === r.id),
    );
    if (p) await payoutFailed(deps, r.org_id, p, o.failureReason ?? null);
    out.failed++;
  };
  await oneByOne(rows, poll, (r, err) => {
    deps.log.error({ orgId: r.org_id, payoutId: r.id, err }, "payouts.poll.failed");
  });
  return out;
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

/**
 * What a repair cost becomes an expense for the owner that waits for approval (spec 08 §8.8), once, and
 * once more after it was refused.
 */
export async function expenseFromIssue(
  tx: Tx,
  orgId: string,
  crypto: Crypto,
  issueId: string,
  submittedBy: string | null,
): Promise<string | null> {
  const [i] = await rawRows<{
    property_id: string;
    unit_id: string | null;
    description: string;
    vendor: string | null;
    cost_minor: number;
    currency: string;
    date: string;
  }>(
    tx,
    sql`select m.property_id, m.unit_id, m.description, m.vendor, m.cost_minor, p.currency,
          (m.closed_at at time zone p.timezone)::date::text as date
        from maintenance_issue m join property p on p.id = m.property_id
          left join owner_expense e on e.id = m.owner_expense_id
        where m.id = ${issueId} and m.rebill_to_owner and m.state = 'closed' and m.cost_minor > 0
          and (e.id is null or e.state = 'rejected')`,
  );
  if (!i) return null;
  const repo = new DrizzleOwnerRepository(tx, orgId, crypto);
  return repo.createExpense({
    propertyId: i.property_id,
    unitId: i.unit_id,
    date: i.date,
    category: "maintenance",
    vendor: i.vendor,
    description: i.description,
    amountMinor: Number(i.cost_minor),
    currency: i.currency,
    rebillable: await repo.suggestRebillable(i.property_id, "maintenance", i.date, i.unit_id),
    rebillReason: null,
    submittedBy,
    maintenanceIssueId: issueId,
  });
}
