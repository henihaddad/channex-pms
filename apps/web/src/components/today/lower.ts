import { Money } from "@pms/core";
import type { EmptyNightView, EmptyPlace } from "@/server/today";

/** How the empty nights get their new price: smart pricing's own, or a round cut. */
export type How = "tips" | "ten" | "twenty";

export interface NewPrice {
  toMinor: number;
  /** A shorter minimum stay, when that comes with it. */
  minStay: number | null;
}

/**
 * What an empty night would ask under a choice, or null when nothing would change. A cut is
 * rounded to whole money and never goes below the price the host set as the lowest.
 */
export function newPrice(
  place: Pick<EmptyPlace, "currency" | "floorMinor">,
  night: Pick<EmptyNightView, "nowMinor" | "toMinor" | "toMinStay">,
  how: How,
): NewPrice | null {
  if (how === "tips")
    return night.toMinor === null && night.toMinStay === null
      ? null
      : { toMinor: night.toMinor ?? night.nowMinor, minStay: night.toMinStay };
  const keep = how === "ten" ? 90 : 80;
  const unit = 10 ** Money.exponent(place.currency);
  const cut = Math.round((night.nowMinor * keep) / (100 * unit)) * unit;
  const toMinor = Math.max(cut, place.floorMinor ?? 0, unit);
  return toMinor < night.nowMinor ? { toMinor, minStay: null } : null;
}

export interface Change extends NewPrice {
  ratePlanId: string;
  date: string;
  nowMinor: number;
}

/** Every night that would change, over the places that are ticked. */
export const changesOf = (
  places: readonly EmptyPlace[],
  how: How,
  skip: ReadonlySet<string>,
): Change[] =>
  places
    .filter((p) => !skip.has(p.ratePlanId))
    .flatMap((p) =>
      p.nights.flatMap((n) => {
        const next = newPrice(p, n, how);
        return next
          ? [{ ratePlanId: p.ratePlanId, date: n.date, nowMinor: n.nowMinor, ...next }]
          : [];
      }),
    );
