import {
  channelKey,
  checkDeposit,
  planDeposit,
  settleDeposit,
  type DepositState,
  type DepositTerms,
} from "@pms/core";
import {
  DrizzleBillingRepository,
  rawRows,
  sql,
  withoutTenant,
  type DepositRow,
  type Tx,
} from "@pms/db";
import { systemRunner, type TxRunner } from "../channels.js";
import { paymentsFor } from "../sample/sandbox.js";
import { SAFE_TO_REPEAT_MINUTES } from "./refund.js";
import {
  auditMoney,
  GuestMoneyError,
  minutesSince,
  moneyRepo,
  SYSTEM,
  twice,
  type GuestMoneyDeps,
  type MoneyActor,
} from "./shared.js";

/**
 * Damage deposits (spec 08 §8.9b). The guest leaves one from their own page (`payByGuest`), it goes
 * back by itself after the stay, and somebody here can keep what the damage cost, with a reason.
 */

const log = (
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  by: MoneyActor,
  action: string,
  bookingId: string,
  after: unknown,
): Promise<void> =>
  // what staff do is in the activity log already, with what they typed
  by.type === "user"
    ? Promise.resolve()
    : auditMoney(deps, tx, orgId, by, action, bookingId, after);

/** Ask this guest for a deposit, or change what was asked for as long as they have not left it. */
export async function askDeposit(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; terms: DepositTerms; by: MoneyActor },
): Promise<string> {
  const { terms } = input;
  const ok = checkDeposit(terms);
  if (!ok.ok) throw new GuestMoneyError("amount", ok.error.message);
  const repo = moneyRepo(tx, orgId);
  const stay = await repo.facts(input.bookingId, deps.clock.now().toString(), true);
  if (!stay) throw new GuestMoneyError("not_found", "booking not found");
  // "Most hosts are not allowed to charge a security deposit": it would cost the host the listing
  if (channelKey(stay.otaName) === "airbnb")
    throw new GuestMoneyError("not_allowed", "Airbnb does not allow a deposit outside Airbnb");
  if (stay.status === "cancelled" || stay.departure < stay.today)
    throw new GuestMoneyError("deposit_state", "the stay is over");
  const d = await repo.deposit(input.bookingId, true);
  if (d?.state === "held" || d?.state === "settling")
    throw new GuestMoneyError("deposit_state", "the guest has left a deposit already");
  if (d?.state === "asked") {
    await repo.updateDeposit(d.id, terms);
    return d.id;
  }
  const id = await repo.addDeposit({
    bookingId: input.bookingId,
    currency: stay.currency,
    createdBy: input.by.type === "user" ? input.by.id : null,
    createdAt: deps.clock.now().toString(),
    ...terms,
  });
  await log(deps, tx, orgId, input.by, "deposit:ask", input.bookingId, terms);
  return id;
}

/** This guest need not leave one. */
export async function waiveDeposit(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; by: MoneyActor },
): Promise<boolean> {
  const repo = moneyRepo(tx, orgId);
  await repo.facts(input.bookingId, deps.clock.now().toString(), true);
  const d = await repo.deposit(input.bookingId, true);
  if (d?.state !== "asked") return false;
  await repo.updateDeposit(d.id, {
    state: "waived",
    settledBy: input.by.id,
    settledAt: deps.clock.now().toString(),
  });
  await log(deps, tx, orgId, input.by, "deposit:waive", input.bookingId, {});
  return true;
}

/** Handed over in cash at the door. A person gives it back too, so it waits for one. */
export async function takeDepositInCash(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; by: MoneyActor },
): Promise<void> {
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  const stay = await repo.facts(input.bookingId, nowIso, true);
  const d = await repo.deposit(input.bookingId, true);
  if (!stay || d?.state !== "asked")
    throw new GuestMoneyError("deposit_state", "no deposit is asked for");
  const { returnOn } = planDeposit({
    terms: d,
    arrival: stay.arrival,
    departure: stay.departure,
    today: stay.today,
    canHold: false,
  });
  await repo.updateDeposit(d.id, { state: "held", how: "cash", heldAt: nowIso, returnOn });
}

export interface DepositResult {
  state: DepositState;
  keptMinor: number;
  backMinor: number;
  /** What the card processor said, when it could not do what was decided. */
  problem: string | null;
}

/**
 * Settle a deposit: all of it back, or less what the damage cost. The decision is written down
 * first, then the card processor is asked, then what became of it is written down, so that a
 * broken line leaves a deposit that says "settling" and is finished by the sweep.
 */
export async function closeDeposit(
  deps: GuestMoneyDeps,
  orgId: string,
  input: { bookingId: string; damageMinor: number; reason: string; by: MoneyActor },
  run: TxRunner,
): Promise<DepositResult> {
  const start = await run(async (tx) => {
    const repo = moneyRepo(tx, orgId);
    await repo.facts(input.bookingId, deps.clock.now().toString(), true);
    const d = await repo.deposit(input.bookingId, true);
    if (!d) throw new GuestMoneyError("not_found", "no deposit");
    const r = settleDeposit(d, input.damageMinor, input.reason);
    if (!r.ok) {
      const code = { "deposit.state": "deposit_state", "deposit.reason": "reason" } as const;
      throw new GuestMoneyError(
        code[r.error.code as keyof typeof code] ?? "amount",
        r.error.message,
      );
    }
    await repo.updateDeposit(d.id, {
      state: "settling",
      keptMinor: r.value.keptMinor,
      damageMinor: r.value.damageMinor,
      reason: input.reason.trim() || null,
      settledBy: input.by.id,
      // when it was decided: how long the card processor has had to answer counts from here
      settledAt: deps.clock.now().toString(),
      lastError: null,
    });
    const decided = (await repo.depositById(d.id))!;
    return d.how === "cash"
      ? { done: await finish(deps, tx, orgId, decided, { ok: true }, input.by) }
      : { decided };
  });
  if ("done" in start) return start.done;
  return moveDeposit(deps, orgId, start.decided, input.by, run);
}

type Answer = { ok: true; ref?: string } | { ok: false; reason: string };

/** Ask the card processor for what was decided, and write down what became of it. */
async function moveDeposit(
  deps: GuestMoneyDeps,
  orgId: string,
  d: DepositRow,
  by: MoneyActor,
  run: TxRunner,
): Promise<DepositResult> {
  const provider = await run((tx) => paymentsFor(tx, orgId, deps.payments));
  const ref = d.providerRef ?? "";
  const backMinor = d.amountMinor - d.keptMinor;
  let answer: Answer;
  try {
    if (d.how === "hold" && d.keptMinor === 0) {
      const r = await twice(() => provider.release?.(ref) ?? Promise.resolve({ released: false }));
      // a hold nobody can let go lapses at the bank within the week: nothing was ever taken
      answer = { ok: true };
      if (!r.released) deps.log.warn({ depositId: d.id }, "deposit.release_refused");
    } else if (d.how === "hold") {
      const r = await twice(() => provider.capture(ref, d.keptMinor));
      answer =
        r.status === "succeeded"
          ? { ok: true, ref: r.intentId }
          : { ok: false, reason: r.failureReason ?? "refused" };
    } else if (backMinor > 0) {
      const r = await twice(() => provider.refund(ref, backMinor, `deposit:${d.id}:back`));
      answer = r.status === "succeeded" ? { ok: true } : { ok: false, reason: "refused" };
    } else answer = { ok: true };
  } catch (e) {
    deps.log.warn(
      { depositId: d.id, err: e instanceof Error ? e.message : String(e) },
      "deposit.no_answer",
    );
    return { state: "settling", keptMinor: d.keptMinor, backMinor, problem: null };
  }
  const known = answer;
  return run(async (tx) => {
    const repo = moneyRepo(tx, orgId);
    await repo.facts(d.bookingId, deps.clock.now().toString(), true);
    const now = await repo.depositById(d.id, true);
    // the sweep was quicker
    if (now?.state !== "settling")
      return {
        state: now?.state ?? "returned",
        keptMinor: now?.keptMinor ?? 0,
        backMinor: d.amountMinor - (now?.keptMinor ?? 0),
        problem: now?.lastError ?? null,
      };
    return finish(deps, tx, orgId, now, known, by);
  });
}

async function finish(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  d: DepositRow,
  answer: Answer,
  by: MoneyActor,
): Promise<DepositResult> {
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  const stay = (await repo.facts(d.bookingId, nowIso))!;
  if (!answer.ok && d.how === "charge") {
    // the guest's money is still here: it stays a deposit, and is tried again tomorrow
    const tomorrow = new Date(Date.parse(`${stay.today}T00:00:00Z`) + 86_400_000);
    await repo.updateDeposit(d.id, {
      state: "held",
      keptMinor: 0,
      damageMinor: 0,
      reason: null,
      settledBy: null,
      returnOn: tomorrow.toISOString().slice(0, 10),
      lastError: answer.reason.slice(0, 300),
    });
    return { state: "held", keptMinor: 0, backMinor: 0, problem: answer.reason };
  }
  // the bank let the hold go before we took anything of it: the damage is still on the bill
  const keptMinor = answer.ok ? d.keptMinor : 0;
  const state: DepositState = !answer.ok
    ? "lapsed"
    : keptMinor === 0
      ? "returned"
      : keptMinor < d.amountMinor
        ? "part_kept"
        : "kept";
  await repo.updateDeposit(d.id, {
    state,
    keptMinor,
    settledAt: nowIso,
    lastError: answer.ok ? null : answer.reason.slice(0, 300),
  });
  const billing = new DrizzleBillingRepository(tx, orgId);
  if (d.damageMinor > 0)
    await billing.addLine(
      await billing.ensureFolio(d.bookingId),
      {
        kind: "damage",
        description: d.reason ?? "",
        date: stay.today,
        amountMinor: d.damageMinor,
        postingKey: `damage:${d.id}`,
      },
      by.id,
    );
  if (keptMinor > 0)
    await billing.addPayment(
      await billing.ensureFolio(d.bookingId),
      {
        method: d.how === "cash" ? "cash" : "card",
        amountMinor: keptMinor,
        state: "captured",
        receivedAt: nowIso,
        ...(d.reason ? { reason: d.reason } : {}),
        // so that some of it can still be given back later
        ...(d.providerRef ? { providerRef: d.providerRef } : {}),
      },
      by.id,
    );
  await repo.refreshAgreement(d.bookingId, nowIso);
  await log(deps, tx, orgId, by, "deposit:return", d.bookingId, { state, keptMinor });
  return {
    state,
    keptMinor,
    backMinor: d.amountMinor - keptMinor,
    problem: answer.ok ? null : answer.reason,
  };
}

const orgsWithDeposits = (deps: GuestMoneyDeps, state: "held" | "settling"): Promise<string[]> =>
  withoutTenant(deps.db, async (tx) =>
    (
      await rawRows<{ org_id: string }>(
        tx,
        sql`select distinct org_id from deposit where state = ${state}`,
      )
    ).map((r) => r.org_id),
  );

/** payments.collect: deposits whose day has come go back without anybody doing anything. */
export async function returnDueDeposits(
  deps: GuestMoneyDeps,
  returned?: (orgId: string, d: DepositRow, run: TxRunner) => Promise<unknown>,
): Promise<{ returned: number; refused: number }> {
  const nowIso = deps.clock.now().toString();
  const out = { returned: 0, refused: 0 };
  for (const orgId of await orgsWithDeposits(deps, "held")) {
    const run = systemRunner(deps.db, orgId);
    for (const d of await run((tx) => moneyRepo(tx, orgId).depositsToReturn(nowIso))) {
      try {
        const r = await closeDeposit(
          deps,
          orgId,
          { bookingId: d.bookingId, damageMinor: 0, reason: "", by: SYSTEM },
          run,
        );
        if (r.state === "returned") {
          out.returned++;
          await returned?.(orgId, d, run);
        } else if (r.problem) out.refused++;
      } catch (e) {
        deps.log.warn(
          { depositId: d.id, err: e instanceof Error ? e.message : String(e) },
          "deposit.return_failed",
        );
      }
    }
  }
  return out;
}

/** payments.sweep: deposits that were decided and whose answer never came. */
export async function sweepDeposits(deps: GuestMoneyDeps): Promise<number> {
  const nowMs = deps.clock.now().epochMilliseconds;
  let done = 0;
  for (const orgId of await orgsWithDeposits(deps, "settling")) {
    const run = systemRunner(deps.db, orgId);
    for (const d of await run((tx) => moneyRepo(tx, orgId).depositsSettling())) {
      const age = minutesSince(d.settledAt ?? d.createdAt, nowMs);
      if (age < 2) continue;
      const by: MoneyActor =
        d.settledBy && d.settledBy !== SYSTEM.id ? { type: "user", id: d.settledBy } : SYSTEM;
      try {
        // giving back twice is only safe while the card processor remembers the first time
        if (d.how === "charge" && age > SAFE_TO_REPEAT_MINUTES)
          await run((tx) =>
            finish(
              deps,
              tx,
              orgId,
              d,
              { ok: false, reason: "no answer: check the card processor" },
              by,
            ),
          );
        else await moveDeposit(deps, orgId, d, by, run);
        done++;
      } catch (e) {
        deps.log.warn(
          { depositId: d.id, err: e instanceof Error ? e.message : String(e) },
          "deposit.sweep_failed",
        );
      }
    }
  }
  return done;
}
