import type { RateCell, RestrictionValues } from "../inventory/ari.js";
import { planRateImport } from "../pricing/service.js";
import type { PricingGuardRails, RateImportPlan } from "../pricing/types.js";
import type { PricedNight, PriceFactor } from "./types.js";

/** What smart pricing keeps about a night it priced, so the calendar can explain it later. */
export interface NightExplanation {
  date: string;
  priceMinor: number;
  minStay: number | null;
  /** The minimum stay before this engine changed it; null when it is the usual one. */
  usualMinStay: number | null;
  factors: PriceFactor[];
}

export interface SmartPlan {
  changes: RateCell[];
  /** Applying these puts every night back exactly (BULK-2). */
  inverse: RateCell[];
  /** The explanation of each changed night, ready to store next to it. */
  explanations: NightExplanation[];
  /** Nights left alone because a person priced them since smart pricing took over (YR-5). */
  kept: string[];
  /** Nights a property guard rail refused, with the reason (YR-2). */
  refused: Array<{ date: string; priceMinor: number; reason: string }>;
}

/**
 * Turn priced nights into the smallest set of calendar changes. Only open nights are
 * touched. The property's guard rails are the same ones the rate import obeys: a price
 * outside them is refused and reported, never bent to fit.
 *
 * `keepSince` is when smart pricing took over this rate plan. A price a person typed after
 * that stands until they hand the night back; what was there before is fair game, because
 * replacing it is what turning smart pricing on means.
 */
export function planSmartPrices(input: {
  ratePlanId: string;
  nights: readonly PricedNight[];
  /** Current values by date. */
  current: ReadonlyMap<string, RestrictionValues>;
  /** When a person last set each night, by date (`manualEditedAt`). */
  handEditedAt: ReadonlyMap<string, string>;
  keepSince: string | null;
  usualMinStay: ReadonlyMap<string, number>;
  guardRails: PricingGuardRails;
  nowIso: string;
  /** The day at the listing. */
  today: string;
  /** Price these nights even though a person set them (the "hand back" button). */
  handBack?: ReadonlySet<string>;
  /** Only these nights, when the manager ticked some of the list. */
  only?: ReadonlySet<string>;
}): SmartPlan {
  const kept: string[] = [];
  const open: PricedNight[] = [];
  for (const n of input.nights) {
    if (n.status !== "open") continue;
    if (input.only && !input.only.has(n.date)) continue;
    const edited = input.handEditedAt.get(n.date);
    const since = input.keepSince === null ? Infinity : Date.parse(input.keepSince);
    if (edited && Date.parse(edited) > since && !input.handBack?.has(n.date)) {
      kept.push(n.date);
      continue;
    }
    open.push(n);
  }
  const key = (date: string): string => `${input.ratePlanId}|${date}`;
  const plan: RateImportPlan = planRateImport(
    {
      rows: open.map((n) => ({
        date: n.date,
        listingRef: "smart",
        priceMinor: n.priceMinor,
        ...(n.minStay === null ? {} : { minStay: n.minStay }),
      })),
      mapping: new Map([["smart", input.ratePlanId]]),
      horizonEnd: input.nights.at(-1)?.date ?? input.today,
      guardRails: input.guardRails,
      nowIso: input.nowIso,
      today: input.today,
    },
    new Map([...input.current].map(([date, values]) => [key(date), values])),
  );
  const changed = new Set(plan.changes.map((c) => c.date));
  return {
    changes: plan.changes,
    inverse: plan.inverse,
    explanations: open
      .filter((n) => changed.has(n.date))
      .map((n) => {
        const remembered = input.usualMinStay.get(n.date) ?? null;
        const usual = remembered ?? input.current.get(n.date)?.minStay ?? 1;
        return {
          date: n.date,
          priceMinor: n.priceMinor,
          minStay: n.minStay,
          usualMinStay:
            n.minStayReason === null ? remembered : n.minStayReason === "usual" ? null : usual,
          factors: n.factors,
        };
      }),
    kept,
    refused: plan.refused.map((r) => ({
      date: r.row.date,
      priceMinor: r.row.priceMinor,
      reason: r.reason,
    })),
  };
}
