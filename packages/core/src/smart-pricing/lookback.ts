import { priceNights } from "./engine.js";
import type { NightState, SmartPricingSettings } from "./types.js";

/** A night that has been and gone. */
export interface PastNight {
  date: string;
  sellable: number;
  booked: number;
  /** What the booked rooms paid for the night, together, minor units. */
  soldMinor: number;
  /** The last price the calendar asked. */
  askedMinor: number | null;
  /** How many days ahead the first booking came in; null when nobody booked. */
  bookedLead: number | null;
}

export interface LookBackNight {
  date: string;
  outcome: "sold" | "empty";
  /** What was paid, or what was asked and not taken. */
  actualMinor: number | null;
  /** What the rules would have asked: on the day it was booked, or on the day itself. */
  rulesMinor: number;
}

export interface LookBack {
  nights: LookBackNight[];
  soldNights: number;
  soldAverageMinor: number | null;
  /** Average the rules would have asked for the same sold nights, on the day each was booked. */
  soldRulesAverageMinor: number | null;
  emptyNights: number;
  emptyAskedAverageMinor: number | null;
  emptyRulesAverageMinor: number | null;
  /** Empty nights the rules would have offered for less than was asked, and their total. */
  loweredNights: number;
  loweredTotalMinor: number;
}

const average = (xs: readonly number[]): number | null =>
  xs.length === 0 ? null : Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

/**
 * YR-3: what these rules would have asked over nights that already happened. It reports two
 * things that are known (what sold and for how much, what stayed empty and at which price)
 * next to one that can be worked out (what the rules would have asked). It does not say what
 * guests would have done, because nobody can know that; the page leaves the reader a sum to
 * judge ("one in four of those nights at that price is …").
 *
 * Demand is left out: the look-back prices each night on its own terms, and guessing the
 * state of the calendar on every past day would make the answer less honest, not more.
 */
export function lookBack(
  settings: SmartPricingSettings,
  past: readonly PastNight[],
  currency: string,
): LookBack {
  const nights = past
    .filter((p) => p.sellable > 0)
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((p): LookBackNight => {
      const sold = p.booked > 0;
      const askedOn = shift(p.date, sold ? -(p.bookedLead ?? 0) : 0);
      const state: NightState = { date: p.date, sellable: 1, booked: 0 };
      const [priced] = priceNights(settings, [state], { today: askedOn, currency, pace: null });
      return {
        date: p.date,
        outcome: sold ? "sold" : "empty",
        actualMinor: sold ? Math.round(p.soldMinor / p.booked) : p.askedMinor,
        rulesMinor: priced!.priceMinor,
      };
    });
  const sold = nights.filter((n) => n.outcome === "sold");
  const empty = nights.filter((n) => n.outcome === "empty");
  const lowered = empty.filter((n) => n.actualMinor !== null && n.rulesMinor < n.actualMinor);
  return {
    nights,
    soldNights: sold.length,
    soldAverageMinor: average(sold.flatMap((n) => (n.actualMinor === null ? [] : [n.actualMinor]))),
    soldRulesAverageMinor: average(sold.map((n) => n.rulesMinor)),
    emptyNights: empty.length,
    emptyAskedAverageMinor: average(
      empty.flatMap((n) => (n.actualMinor === null ? [] : [n.actualMinor])),
    ),
    emptyRulesAverageMinor: average(empty.map((n) => n.rulesMinor)),
    loweredNights: lowered.length,
    loweredTotalMinor: lowered.reduce((a, n) => a + n.rulesMinor, 0),
  };
}

function shift(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
