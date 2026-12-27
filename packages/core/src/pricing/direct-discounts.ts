import type { PricingDiscounts } from "./defaults.js";

/**
 * What a guest who books direct gets off (spec 10 §10.5a). One rule keeps the price
 * readable: of all the discounts a stay earns, only the largest counts. Discounts that pile
 * up are how a week in March ends up below cost without anybody having decided it.
 *
 * Persona: the owner-operator who sets them and the guest who reads the reason next to the
 * price.
 */
export const DIRECT_DISCOUNTS = ["weekly", "monthly", "early_bird", "last_minute"] as const;
export type DirectDiscountKind = (typeof DIRECT_DISCOUNTS)[number];

export interface DirectDiscount {
  kind: DirectDiscountKind;
  bps: number;
  /** What the stay had to reach: nights for a length, days before arrival for the others. */
  threshold: number;
}

const WEEK = 7;
const MONTH = 28;

/** Every discount a stay earns, the largest first. */
export function directDiscounts(
  stay: {
    nights: number;
    /** Days from today to the arrival, counted in the listing's own calendar. */
    daysAhead: number;
  },
  d: PricingDiscounts,
): DirectDiscount[] {
  const rules: Array<[DirectDiscountKind, number | null, number, boolean]> = [
    ["weekly", d.weeklyBps, WEEK, stay.nights >= WEEK],
    ["monthly", d.monthlyBps, MONTH, stay.nights >= MONTH],
    ["early_bird", d.earlyBirdBps, d.earlyBirdDays, stay.daysAhead >= d.earlyBirdDays],
    [
      "last_minute",
      d.lastMinuteBps,
      d.lastMinuteDays,
      stay.daysAhead >= 0 && stay.daysAhead <= d.lastMinuteDays,
    ],
  ];
  return rules
    .flatMap(([kind, bps, threshold, earned]) =>
      earned && bps !== null && bps > 0 ? [{ kind, bps, threshold }] : [],
    )
    .sort((a, b) => b.bps - a.bps);
}

/** The one that counts, or null when the stay earns none. */
export function bestDirectDiscount(
  stay: { nights: number; daysAhead: number },
  d: PricingDiscounts,
): DirectDiscount | null {
  return directDiscounts(stay, d)[0] ?? null;
}
