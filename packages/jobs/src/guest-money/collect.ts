import { LocalDate, nextSteps, NOTICE_DAYS } from "@pms/core";
import {
  DrizzlePaymentPlanRepository,
  orgsWithGuestMoney,
  withoutTenant,
  type StayFacts,
} from "@pms/db";
import { systemRunner, type TxRunner } from "../channels.js";
import { paymentsFor } from "../sample/sandbox.js";
import { returnDueDeposits, sweepDeposits } from "./deposit.js";
import { outlook, type Outlook } from "./owing.js";
import { chargeKeptCard, sweepAttempts, type PayResult } from "./pay.js";
import { sweepRefunds } from "./refund.js";
import {
  GuestMoneyError,
  moneyRepo,
  SYSTEM,
  type GuestMoneyDeps,
  type MoneyActor,
} from "./shared.js";
import {
  askForDeposit,
  askToPay,
  guestsCanPay,
  mayAskForMoney,
  tellDepositBack,
  tellOfCharge,
  thankForCharge,
} from "./write.js";

/** Nobody wants a bank message at night: guests are charged and written to in these hours. */
const FROM_HOUR = 9;
const UNTIL_HOUR = 20;

export interface CollectResult {
  charged: number;
  refused: number;
  asked: number;
  noticed: number;
  deposits: number;
  returned: number;
}

/**
 * payments.collect, every hour (spec 10 §10.4d): what falls due is taken from the card the guest
 * let us keep, or asked for with a link, in their language and at a decent hour where the property
 * is. Guests hear before their card is charged and after it worked; one the bank refuses is asked
 * for another way to pay in the same minute. After the third ask it is a person's turn, on Today.
 */
export async function collectPayments(deps: GuestMoneyDeps): Promise<CollectResult> {
  const nowIso = deps.clock.now().toString();
  const out: CollectResult = {
    charged: 0,
    refused: 0,
    asked: 0,
    noticed: 0,
    deposits: 0,
    returned: 0,
  };
  const orgs = await withoutTenant(deps.db, (tx) => orgsWithGuestMoney(tx, nowIso));
  for (const orgId of orgs) {
    try {
      await collectFor(deps, orgId, nowIso, out);
    } catch (e) {
      deps.log.error(
        { orgId, err: e instanceof Error ? e.message : String(e) },
        "payments.collect.org_failed",
      );
    }
  }
  const back = await returnDueDeposits(deps, (orgId, d, run) =>
    quietly(deps, "deposit.back", () => run((tx) => tellDepositBack(deps, tx, orgId, d, SYSTEM))),
  );
  out.returned = back.returned;
  return out;
}

/**
 * payments.sweep, every minute (spec 10 §10.4d): whatever was asked of the card processor and whose
 * answer never reached us. Returns how much was settled, for the log.
 */
export async function sweepGuestMoney(deps: GuestMoneyDeps): Promise<{
  paid: number;
  failed: number;
  dropped: number;
  refunds: number;
  refusedRefunds: number;
  deposits: number;
}> {
  const tries = await sweepAttempts(deps);
  const refunds = await sweepRefunds(deps);
  const deposits = await sweepDeposits(deps);
  return { ...tries, refunds: refunds.done, refusedRefunds: refunds.refused, deposits };
}

async function collectFor(
  deps: GuestMoneyDeps,
  orgId: string,
  nowIso: string,
  out: CollectResult,
): Promise<void> {
  const run = systemRunner(deps.db, orgId);
  const provider = await run((tx) => paymentsFor(tx, orgId, deps.payments));
  // there is nothing to pay with: what is due is on Today, for a person to ask for
  if (!(await run((tx) => guestsCanPay(deps, tx, orgId)))) return;
  const work = await run(async (tx) => {
    const repo = moneyRepo(tx, orgId);
    const due = await repo.owing(nowIso, { onlyInstalments: true });
    const soon = provider.chargeKept ? await repo.dueSoon(nowIso, NOTICE_DAYS) : [];
    const awake = (s: StayFacts) => decentHour(s.timezone, nowIso);
    return {
      due: await outlook(deps, tx, orgId, due.filter(awake), { provider }),
      soon: await outlook(deps, tx, orgId, soon.filter(awake), { provider }),
      // a deposit is left with a card, so without a card processor nobody is asked for one
      deposits:
        provider.kind !== "unconfigured" &&
        (await new DrizzlePaymentPlanRepository(tx, orgId).reminders())
          ? await repo.depositsToAsk(nowIso)
          : [],
      silent: await repo.silentProperties(),
    };
  });
  for (const o of work.due) {
    const r = await quietly(deps, "payments.collect", () => collectOne(deps, orgId, o, run));
    if (r) out[r]++;
  }
  for (const { stay, card, next } of work.soon) {
    if (!card || !next?.chargeOn || !next.noticeOn || next.noticeOn > stay.today) continue;
    const charge = { on: next.chargeOn, amountMinor: next.amountMinor, card: card.label };
    const told = await quietly(deps, "payments.notice", () =>
      run((tx) => tellOfCharge(deps, tx, orgId, stay, charge, SYSTEM)).then(() => true),
    );
    if (told) out.noticed++;
  }
  for (const d of work.deposits) {
    const told = await quietly(deps, "deposit.ask", () =>
      askDepositOnce(deps, orgId, d, nowIso, work.silent, run),
    );
    if (told) out.deposits++;
  }
}

/** One stay with an instalment due: the kept card first, then a message, each on its own days. */
async function collectOne(
  deps: GuestMoneyDeps,
  orgId: string,
  { stay, money, history: h, card, next, write }: Outlook,
  run: TxRunner,
): Promise<"charged" | "refused" | "asked" | null> {
  if (money.instalmentsMinor <= 0 || !next) return null;
  let askOn = next.askOn;
  let refused = false;
  if (card && next.chargeOn && next.chargeOn <= stay.today) {
    const r = await chargeKeptCard(deps, orgId, { bookingId: stay.bookingId, by: SYSTEM }, run);
    if (r.state === "paid") {
      const charge = { amountMinor: r.amountMinor, card: r.card };
      if (write)
        await quietly(deps, "payments.receipt", () =>
          run((tx) => thankForCharge(deps, tx, orgId, stay.bookingId, charge, SYSTEM)),
        );
      return "charged";
    }
    if (r.state !== "declined") return null;
    refused = true;
    // the bank has just said no: the guest hears it in the same minute, with another way to pay
    const after = { ...h, refusals: h.refusals + 1, lastTryOn: stay.today };
    askOn = nextSteps(money, after, { charge: true, write })?.askOn ?? null;
  }
  if (!askOn || askOn > stay.today) return refused ? "refused" : null;
  await run((tx) =>
    askToPay(deps, tx, orgId, {
      bookingId: stay.bookingId,
      by: SYSTEM,
      refusedCard: card && (refused || h.refusals > 0) ? card.label : null,
    }),
  );
  return refused ? "refused" : "asked";
}

/**
 * Charge the kept card because somebody here asked for it, for what is due now or, when nothing is,
 * for all that is open. The guest gets their receipt like after a charge that came by itself.
 */
export async function chargeByHand(
  deps: GuestMoneyDeps,
  orgId: string,
  input: { bookingId: string; by: MoneyActor },
  run: TxRunner,
): Promise<PayResult & { card: string }> {
  const r = await chargeKeptCard(deps, orgId, input, run);
  if (r.state === "paid")
    await quietly(deps, "payments.receipt", () =>
      run((tx) => thankForCharge(deps, tx, orgId, input.bookingId, r, input.by)),
    );
  return r;
}

/** Asked for on the first day it can be left, and once more the day before arrival. */
async function askDepositOnce(
  deps: GuestMoneyDeps,
  orgId: string,
  d: { bookingId: string; asks: number; lastAskOn: string | null },
  nowIso: string,
  silent: ReadonlySet<string>,
  run: TxRunner,
): Promise<boolean> {
  return run(async (tx) => {
    const stay = await moneyRepo(tx, orgId).facts(d.bookingId, nowIso);
    if (!stay || silent.has(stay.propertyId)) return false;
    if (!mayAskForMoney(stay) || !decentHour(stay.timezone, nowIso)) return false;
    const eve = LocalDate.parse(stay.arrival).minusDays(1).toString();
    const again = d.asks === 1 && stay.today >= eve && (d.lastAskOn ?? "") < stay.today;
    if (d.asks > 0 && !again) return false;
    await askForDeposit(deps, tx, orgId, { bookingId: d.bookingId, by: SYSTEM });
    return true;
  });
}

function decentHour(timezone: string, nowIso: string): boolean {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", hourCycle: "h23" })
      .format(new Date(nowIso))
      .slice(0, 2),
  );
  return hour >= FROM_HOUR && hour < UNTIL_HOUR;
}

/** One stay that cannot be collected or written to never stops the others. */
async function quietly<T>(
  deps: Pick<GuestMoneyDeps, "log">,
  what: string,
  fn: () => Promise<T>,
): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    const known = e instanceof GuestMoneyError ? e.code : undefined;
    deps.log[known ? "info" : "warn"](
      { ...(known ? { code: known } : { err: e instanceof Error ? e.message : String(e) }) },
      `${what}.skipped`,
    );
    return null;
  }
}
