/** A payment that can still go back to the guest, all of it or a part. */
export interface RefundSource {
  id: string;
  /** What came in, less what went back since. */
  leftMinor: number;
  /** The card processor took it, so it can send it back to the same card. */
  byCard: boolean;
  /** Kept of a damage deposit. */
  forDamage: boolean;
  receivedAt: string;
}

export interface RefundPart {
  paymentId: string;
  amountMinor: number;
  byCard: boolean;
  forDamage: boolean;
}

/**
 * Which payments an amount goes back from (spec 08 §8.9, BILL-4): cards first, because that money
 * arrives without anybody doing anything, then what somebody has to hand over; what was kept for
 * damage is the last to be touched. The newest first in each. `shortMinor` is what the guest never
 * paid, so nobody can give it back.
 */
export function planRefund(
  sources: readonly RefundSource[],
  amountMinor: number,
): { parts: RefundPart[]; shortMinor: number } {
  const inTurn = sources
    .filter((s) => s.leftMinor > 0)
    .sort(
      (a, b) =>
        Number(a.forDamage) - Number(b.forDamage) ||
        Number(b.byCard) - Number(a.byCard) ||
        b.receivedAt.localeCompare(a.receivedAt) ||
        b.id.localeCompare(a.id),
    );
  let left = Math.max(0, amountMinor);
  const parts: RefundPart[] = [];
  for (const { id, leftMinor, byCard, forDamage } of inTurn) {
    if (left === 0) break;
    const take = Math.min(left, leftMinor);
    parts.push({ paymentId: id, amountMinor: take, byCard, forDamage });
    left -= take;
  }
  return { parts, shortMinor: left };
}

/**
 * How much of each part comes off the price (BILL-5). What the guest had paid too much goes back,
 * and that is all. Whatever goes back beyond it is a discount: without a line that says so the stay
 * would cost the same as before, and the guest would be asked for the money again. What was kept
 * for damage comes off the damage.
 */
export function withDiscount(
  parts: readonly RefundPart[],
  creditMinor: number,
): Array<RefundPart & { offMinor: number }> {
  let credit = Math.max(0, creditMinor);
  return parts.map((p) => {
    const theirs = Math.min(credit, p.amountMinor);
    credit -= theirs;
    return { ...p, offMinor: p.amountMinor - theirs };
  });
}

/**
 * What stands in `last_error` when no answer came for most of a day: the money may have gone back or
 * not, so only a person can tell, who looks at the card processor.
 */
export const NOBODY_KNOWS = "no answer";

/** What stands there once somebody has looked: it never went, so it may be sent again. */
export const NEVER_WENT = "never went";

/** Why money did not reach a guest's card, as far as somebody here can do something about it. */
export type RefundRefusal =
  /** There is not enough money in the host's own account at the processor. */
  | "balance"
  /** The guest went to their bank about this payment, which decides now. */
  | "disputed"
  /** The processor says it went back before: somebody did it in the processor's own office. */
  | "already"
  /** The card is closed, lost or expired. */
  | "card"
  /** Nobody ever said whether it went. */
  | "silent"
  | "other";

/** A processor has its own words for each; the first that fit are taken. */
const REFUSALS: ReadonlyArray<readonly [RegExp, RefundRefusal]> = [
  [/insufficient_funds|balance_insufficient|insufficient balance/, "balance"],
  [/disputed|charged[ _]back/, "disputed"],
  [/already[ _](been[ _])?refunded|unrefunded amount/, "already"],
  [/lost_or_stolen|expired_or_cancell?ed|^declined$/, "card"],
];

export function refundRefusal(reason: string): RefundRefusal {
  if (reason === NOBODY_KNOWS) return "silent";
  const words = reason.toLowerCase();
  return REFUSALS.find(([like]) => like.test(words))?.[1] ?? "other";
}

/** Asked again tomorrow it may well go through; a closed card or a dispute says no for good. */
export const worthAnotherTry = (reason: string): boolean =>
  ["balance", "other"].includes(refundRefusal(reason));

/** So many days it is asked for again, once a day, before it is left to a person. */
export const ASKED_AGAIN_DAYS = 7;

/** It may have reached the guest all the same, so somebody has to look before anything is sent again. */
export const mayHaveGone = (why: RefundRefusal): boolean => why === "silent" || why === "already";

/**
 * What somebody does about money that would not go back to a card (spec 10 §10.4b, PAY-9). Where it
 * may have gone all the same they look at the card processor first, and say what they saw: only
 * what is known not to have gone is sent once more, or handed over another way.
 */
export const STUCK_STEPS = ["again", "byHand", "gone", "notGone"] as const;
export type StuckStep = (typeof STUCK_STEPS)[number];
export const stepsFor = (why: RefundRefusal): [StuckStep, StuckStep] =>
  mayHaveGone(why) ? ["gone", "notGone"] : ["byHand", "again"];
