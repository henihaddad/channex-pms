import {
  NEVER_WENT,
  NOBODY_KNOWS,
  planRefund,
  refundRefusal,
  timeToLook,
  withDiscount,
  worthAnotherTry,
  type DomainEvent,
  type Id,
  type PaymentMethod,
  type RefundRefusal,
} from "@pms/core";
import {
  asSystem,
  DrizzleBillingRepository,
  DrizzleRefundRepository,
  DrizzleTermsRepository,
  enqueueOutbox,
  refundsToSettle,
  withoutTenant,
  type CardRefund,
  type Db,
  type StayMoney,
  type Tx,
} from "@pms/db";
import { minutesSince, type AttemptDeps } from "./attempts.js";
import { followPayments, stayCost } from "./booking-money.js";
import type { TxRunner } from "./channels.js";
import { eachOfOrgs } from "./each-org.js";
import {
  backKey,
  endOf,
  mayStep,
  sendBack,
  tooLateToRepeat,
  watchMoneyBack,
  type SeeTo,
  type SentBack,
  type StuckEnd,
} from "./money-back.js";

/**
 * Giving money back (spec 08 §8.9 BILL-4, 10 §10.4b PAY-9). A refund is an entry of its own beside
 * the payment it returns, never a change to it, so a part can go back today and the rest next week.
 * It is on the bill before the money moves: whoever presses twice, or presses while a job is at it,
 * gives nothing back twice, and nothing is lost on the way. Money that came by card goes back to
 * that card through the processor, outside any transaction; what somebody hands over is written down.
 */
export type RefundDeps = AttemptDeps;

export interface GiveBack {
  bookingId: string;
  amountMinor: number;
  /** What the guest reads on the bill when the price goes down; else for the host's own records. */
  reason: string;
  /** One payment only; left out, all of the booking in the order of `planRefund`. */
  paymentId?: string;
  /** Not to the cards it came from: somebody hands it over. A card may be closed by now. */
  notToCards?: boolean;
  /** How somebody here hands over what goes to no card. Without it nobody is there to do so. */
  byHand?: PaymentMethod;
  /** Never more than the guest has paid too much. */
  onlyCredit?: boolean;
  /**
   * The stay costs that much less from now on. Without it what goes back is owed again, and the
   * next instalment asks for it: right when the guest pays another way, wrong for a goodwill.
   */
  offThePrice?: boolean;
  createdBy?: string;
}

export interface GivenBack {
  /** Gone, or on its way to a card, or written down as handed over. */
  refundedMinor: number;
  /** What the processor would not send: the guest still has it to come. */
  refusedMinor: number;
  /** What nobody has given back: it came by hand and nobody was there, or it was never paid. */
  leftMinor: number;
  /** Why a card was refused, where one was. */
  refused: RefundRefusal | null;
}

/** What the guest has paid more than the stay costs. */
const creditOf = (stay: StayMoney | null): number =>
  stay ? Math.max(0, stay.receivedMinor - stayCost(stay)) : 0;

/** Give an amount back: decided and written down in one go, then each card is asked by itself. */
export async function giveBack(
  deps: RefundDeps,
  orgId: string,
  g: GiveBack,
  run: TxRunner,
): Promise<GivenBack> {
  const { cards, byHandMinor, wantedMinor } = await run((tx) => decide(deps, tx, orgId, g));
  const out: GivenBack = {
    refundedMinor: byHandMinor,
    refusedMinor: 0,
    leftMinor: wantedMinor - byHandMinor,
    refused: null,
  };
  for (const r of cards) {
    const end = await carryOut(deps, orgId, r, run);
    out.leftMinor -= r.amountMinor;
    if (end === null || end.done) out.refundedMinor += r.amountMinor;
    else {
      out.refusedMinor += r.amountMinor;
      out.refused ??= refundRefusal(end.why);
    }
  }
  return out;
}

/** Write down what goes back from which payment, and what it does to the price. */
async function decide(
  deps: RefundDeps,
  tx: Tx,
  orgId: string,
  g: GiveBack,
): Promise<{ cards: CardRefund[]; byHandMinor: number; wantedMinor: number }> {
  const repo = new DrizzleRefundRepository(tx);
  const billing = new DrizzleBillingRepository(tx, orgId);
  await repo.hold(g.bookingId);
  const from = await repo.refundable(g.bookingId, g.paymentId ?? null);
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(g.bookingId);
  const credit = creditOf(stay);
  const asked = Math.max(0, g.amountMinor);
  const wantedMinor = g.onlyCredit ? Math.min(asked, credit) : asked;
  const { parts } = planRefund(
    from
      .map((p) => ({ ...p, byCard: p.byCard && !g.notToCards }))
      .filter((p) => p.byCard || g.byHand),
    wantedMinor,
  );
  const at = deps.clock.now().toString();
  const out = { cards: [] as CardRefund[], byHandMinor: 0, wantedMinor };
  const off = new Map<string, number>();
  for (const { offMinor, ...p } of withDiscount(parts, credit)) {
    const { folioId, method } = from.find((x) => x.id === p.paymentId)!;
    const id = await billing.addPayment(
      folioId,
      {
        method: p.byCard ? method : g.byHand!,
        amountMinor: -p.amountMinor,
        state: p.byCard ? "refunding" : "refunded",
        ...(g.reason ? { reason: g.reason } : {}),
        refundOf: p.paymentId,
        receivedAt: at,
        ...(p.byCard ? { askedAt: at } : {}),
      },
      g.createdBy,
    );
    if (p.byCard) out.cards.push((await repo.get(id))!);
    else out.byHandMinor += p.amountMinor;
    const line = `${folioId} ${p.forDamage ? "damage" : "adjustment"}`;
    if (offMinor > 0) off.set(line, (off.get(line) ?? 0) + offMinor);
  }
  if (parts.length === 0) return out;
  if (g.offThePrice && stay)
    for (const [line, minor] of off) {
      const [folioId, kind] = line.split(" ") as [string, "damage" | "adjustment"];
      await billing.addLine(
        folioId,
        {
          kind,
          description: g.reason,
          date: deps.clock.today(stay.timezone).toString(),
          amountMinor: -minor,
        },
        g.createdBy,
      );
    }
  await followPayments(deps, tx, orgId, g.bookingId);
  return out;
}

/** Ask the processor for one that is written down, and write down what became of it. */
async function carryOut(
  deps: RefundDeps,
  orgId: string,
  r: CardRefund,
  run: TxRunner,
): Promise<SentBack> {
  const end = await sendBack(deps, { ...r, key: backKey("refund", r.id, r.askedAt) });
  // nobody answers: it says "on its way", and is asked for again within minutes
  if (end) await run((tx) => writeEnd(deps, tx, orgId, r.id, end));
  return end;
}

/** Once: a job, or a second press of the button, may have been quicker. */
async function writeEnd(
  deps: Pick<RefundDeps, "clock">,
  tx: Tx,
  orgId: string,
  id: string,
  end: NonNullable<SentBack>,
): Promise<void> {
  const repo = new DrizzleRefundRepository(tx);
  const r = await repo.get(id, true);
  if (r?.state !== "refunding") return;
  await repo.update(
    id,
    end.done
      ? { state: "refunded", providerRef: end.ref || null }
      : { state: "failed", lastError: end.why },
  );
  await seenTo(deps, tx, orgId, r.bookingId);
}

/** After whatever a refund came to: what the guest still pays follows, and so does the alert. */
async function seenTo(
  deps: Pick<RefundDeps, "clock">,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<void> {
  await followPayments(deps, tx, orgId, bookingId);
  await watchMoneyBack(tx, orgId, deps.clock.now().epochMilliseconds);
}

// ---- one the processor would not do --------------------------------------------------------------------------

/** Somebody sees to a refund that did not go back; the job does it as well, once a day. */
export async function seeToRefund(
  deps: RefundDeps,
  orgId: string,
  { id, step, method }: SeeTo,
  run: TxRunner,
): Promise<StuckEnd> {
  const now = await run(async (tx) => {
    const repo = new DrizzleRefundRepository(tx);
    const was = await repo.get(id);
    if (!was) return null;
    await repo.hold(was.bookingId);
    const r = await repo.get(id, true);
    if (r?.state !== "failed" || !mayStep(step, r.lastError ?? "")) return null;
    // what is not the guest's to have any more is neither sent nor handed over
    if (!r.owed && (step === "again" || step === "byHand")) return null;
    // the bank may have sent it back once: under its old name it must not be found again
    const gone = { state: "refunded", lastError: null, providerRef: null } as const;
    const askedAt = deps.clock.now().toString();
    const to = {
      // a processor remembers its refusals: another moment makes it another request
      again: { ...gone, state: "refunding" as const, askedAt },
      byHand: { ...gone, ...(method ? { method } : {}) },
      gone,
      notGone: { state: "failed" as const, lastError: NEVER_WENT },
    };
    await repo.update(id, to[step]);
    // one that is sent again is no news until it is known what became of it
    if (step === "again") await followPayments(deps, tx, orgId, r.bookingId);
    else await seenTo(deps, tx, orgId, r.bookingId);
    return repo.get(id);
  });
  if (!now) return { state: "closed" };
  if (step === "again") return endOf(await carryOut(deps, orgId, now, run));
  return { state: step === "notGone" ? "open" : "done" };
}

/**
 * payments.sweep: ask again for refunds nobody has heard the end of, and once a day for those the
 * processor refused for a reason that may pass.
 */
export async function sweepRefunds(
  deps: RefundDeps & { db: Db },
): Promise<{ done: number; refused: number }> {
  const now = deps.clock.now();
  const minute = Math.floor(now.epochMilliseconds / 60_000) % 60;
  const due = (await withoutTenant(deps.db, (tx) => refundsToSettle(tx, now.toString()))).filter(
    (r) =>
      r.state === "failed"
        ? worthAnotherTry(r.lastError ?? "")
        : timeToLook(minutesSince(r.askedAt, deps.clock), minute),
  );
  const ends = await eachOfOrgs(deps.log, "refunds.sweep", due, async ({ orgId, ...r }) => {
    const run: TxRunner = (fn) => asSystem(deps.db, orgId, fn);
    if (r.state === "failed") return seeToRefund(deps, orgId, { id: r.id, step: "again" }, run);
    if (!tooLateToRepeat(r.askedAt, deps.clock)) return endOf(await carryOut(deps, orgId, r, run));
    const silent = { done: false as const, why: NOBODY_KNOWS };
    await run((tx) => writeEnd(deps, tx, orgId, r.id, silent));
    return endOf(silent);
  });
  const count = (state: StuckEnd["state"]) => ends.filter((e) => e?.state === state).length;
  return { done: count("done"), refused: count("refused") };
}

// ---- what a cancellation leaves to give back ---------------------------------------------------------

interface RefundAsked {
  bookingId: string;
  amountMinor: number;
  reason: string;
  createdBy?: string;
}

/**
 * Ask for a refund in the transaction that makes it due (ADR-0008). The booking is cancelled
 * whatever the processor answers, and one that cannot be reached is asked again, whoever
 * cancelled: the guest on their page, the front desk or an assistant.
 */
export async function askRefund(
  deps: Pick<RefundDeps, "clock">,
  tx: Tx,
  orgId: string,
  r: RefundAsked,
): Promise<void> {
  if (r.amountMinor <= 0) return;
  const now = deps.clock.now();
  await enqueueOutbox(tx, {
    type: "payment.refund",
    orgId: orgId as Id,
    aggregate: { kind: "booking", id: r.bookingId as Id },
    payload: r,
    occurredAt: now.toString(),
    dedupeKey: `payment.refund:${r.bookingId}:${String(now.epochMilliseconds)}`,
  });
}

/**
 * Consumer of `payment.refund`. Never more than the guest has too much at this moment, so an
 * event delivered twice, or after the host gave the money back by hand, gives nothing twice.
 */
export async function refundAsked(
  deps: RefundDeps & { db: Db },
  event: DomainEvent,
): Promise<GivenBack> {
  const asked = event.payload as RefundAsked;
  const run: TxRunner = (fn) => asSystem(deps.db, event.orgId, fn);
  const r = await giveBack(deps, event.orgId, { ...asked, onlyCredit: true }, run);
  // money that came in cash or by transfer, or a card that refuses: the folio shows it is owed back
  if (r.leftMinor + r.refusedMinor > 0)
    deps.log.warn({ orgId: event.orgId, bookingId: asked.bookingId, ...r }, "payment.refund.left");
  return r;
}
