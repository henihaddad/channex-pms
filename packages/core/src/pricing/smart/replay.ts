import { byText } from "../../shared/order.js";
import { LocalDate } from "../../shared/local-date.js";
import type { PriceRounding } from "../defaults.js";
import type { DemandModel } from "./demand.js";
import { paceAround, priceNight, type PriceStep } from "./engine.js";
import { holidayNights } from "./holidays.js";
import type { SmartPricingSettings } from "./settings.js";

/**
 * YR-3: what the engine would have done on nights that already happened, so nobody has to
 * switch it on blind. Each sold night is priced as it would have been on the day it was
 * booked, with only what was known then; an empty night as it would have been three days before.
 *
 * Nobody can know what guests would have done at another price, so the answer is a range with
 * its assumption said out loud, never one confident number:
 * - careful: a price 10 % higher loses 10 % of the bookings, and no empty night gets sold
 * - hopeful: every guest still books, and a cheaper empty night has some chance to sell
 */
export interface ReplayStay {
  date: string;
  /** The day the stay was booked. */
  bookedOn: string;
  paidMinor: number;
}

export interface ReplayInput {
  currency: string;
  rounding: PriceRounding;
  country: string | null;
  settings: SmartPricingSettings;
  baseMinor: number;
  /** Learned from nights before the replayed ones, so the engine cannot peek. */
  model: DemandModel;
  units: number;
  /** Sold unit nights in the replayed window. */
  stays: readonly ReplayStay[];
  /** Nights with something unsold, with the price they were offered at when we know it. */
  empty: ReadonlyArray<{ date: string; offeredMinor: number | null }>;
  /** Everything the host sold around the window, to know how full things were on any day. */
  market: {
    available: ReadonlyMap<string, number>;
    booked: ReadonlyArray<{ date: string; bookedOn: string }>;
  };
}

export interface ReplayNight {
  date: string;
  paidMinor: number | null;
  priceMinor: number;
  steps: PriceStep[];
}

export interface ReplayResult {
  soldNights: number;
  emptyNights: number;
  /** Sold nights the engine would have priced higher, lower, or about the same. */
  higher: number;
  lower: number;
  same: number;
  paidMinor: number;
  carefulMinor: number;
  hopefulMinor: number;
  /** The sold nights where the engine would have differed the most, for the screen to show. */
  examples: ReplayNight[];
}

/** The engine looks at a night that stayed empty this many days before it. */
const EMPTY_DAYS_BEFORE = 3;

export function replay(i: ReplayInput): ReplayResult {
  const dates = [...i.stays.map((s) => s.date), ...i.empty.map((e) => e.date)].sort(byText);
  const out: ReplayResult = {
    soldNights: i.stays.length,
    emptyNights: i.empty.length,
    higher: 0,
    lower: 0,
    same: 0,
    paidMinor: 0,
    carefulMinor: 0,
    hopefulMinor: 0,
    examples: [],
  };
  const from = dates[0];
  const to = dates.at(-1);
  if (from === undefined || to === undefined) return out;
  const holidays = i.settings.factors.holidays
    ? holidayNights(i.country, from, to)
    : new Map<string, never>();
  const bookedBy = new Map<string, string[]>();
  for (const b of i.market.booked)
    bookedBy.set(b.date, [...(bookedBy.get(b.date) ?? []), b.bookedOn]);

  const price = (dateIso: string, asOfIso: string) => {
    const date = LocalDate.parse(dateIso);
    const asOf = asOfIso > dateIso ? date : LocalDate.parse(asOfIso);
    const market = new Map<string, { available: number; sold: number }>();
    for (let k = -3; k <= 3; k++) {
      const d = date.plusDays(k).toString();
      const available = i.market.available.get(d) ?? 0;
      if (available > 0)
        market.set(d, {
          available,
          // booked before that morning: the stay itself is not a reason for its own price
          sold: (bookedBy.get(d) ?? []).filter((x) => x < asOf.toString()).length,
        });
    }
    return priceNight({
      date,
      today: asOf,
      baseMinor: i.baseMinor,
      currency: i.currency,
      model: i.model,
      settings: i.settings,
      rounding: i.rounding,
      units: i.units,
      sold: 0,
      holiday: holidays.get(dateIso) ?? null,
      pace: paceAround(date, asOf, i.model, market),
    });
  };

  const all: Array<ReplayNight & { delta: number }> = [];
  for (const s of i.stays) {
    const p = price(s.date, s.bookedOn);
    const delta = p.priceMinor - s.paidMinor;
    out.paidMinor += s.paidMinor;
    out.hopefulMinor += delta;
    if (Math.abs(delta) * 50 < s.paidMinor) out.same += 1;
    else if (delta > 0) out.higher += 1;
    else out.lower += 1;
    if (delta > 0 && s.paidMinor > 0) {
      // the raise loses guests in proportion: +10 % keeps nine out of ten
      const keepBps = Math.max(0, 10_000 - Math.round((delta * 10_000) / s.paidMinor));
      out.carefulMinor += Math.round((p.priceMinor * keepBps) / 10_000) - s.paidMinor;
    } else out.carefulMinor += delta;
    all.push({
      date: s.date,
      paidMinor: s.paidMinor,
      priceMinor: p.priceMinor,
      steps: p.steps,
      delta,
    });
  }
  for (const e of i.empty) {
    if (e.offeredMinor === null || e.offeredMinor <= 0) continue;
    const p = price(e.date, LocalDate.parse(e.date).minusDays(EMPTY_DAYS_BEFORE).toString());
    if (p.priceMinor >= e.offeredMinor) continue;
    // every 10 % off sells about 15 % of the nights that would have stayed empty, half at most
    const offBps = Math.round(((e.offeredMinor - p.priceMinor) * 10_000) / e.offeredMinor);
    out.hopefulMinor += Math.round((p.priceMinor * Math.min(5_000, (offBps * 3) / 2)) / 10_000);
  }
  const seen = new Set<string>();
  out.examples = all
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || (a.date < b.date ? -1 : 1))
    // a place with several rooms sells the same night more than once: show each night once
    .filter((n) => !seen.has(n.date) && seen.add(n.date))
    .slice(0, 6)
    .map(({ delta: _delta, ...n }) => n)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  return out;
}

/** One night the engine priced and that has since sold (or not), as the job stored it. */
export interface PricedNight {
  date: string;
  /** The price before the engine first changed the night. */
  baselineMinor: number | null;
  /** The engine's price in force when it was booked. */
  priceMinor: number;
  /** Units booked after the engine set its price. */
  soldAfter: number;
}

export interface SmartEarnings {
  nights: number;
  /** Nights sold above the old price, and by how much altogether. */
  aboveNights: number;
  aboveMinor: number;
  /** Nights sold below it: cheaper than before, and perhaps only sold because of it. */
  belowNights: number;
  belowMinor: number;
  /** Above less below. */
  netMinor: number;
}

/** What the engine earned, counted from bookings and against the prices it replaced. */
export function earnings(nights: readonly PricedNight[]): SmartEarnings {
  const out: SmartEarnings = {
    nights: 0,
    aboveNights: 0,
    aboveMinor: 0,
    belowNights: 0,
    belowMinor: 0,
    netMinor: 0,
  };
  for (const n of nights) {
    if (n.soldAfter <= 0 || n.baselineMinor === null) continue;
    const delta = (n.priceMinor - n.baselineMinor) * n.soldAfter;
    out.nights += n.soldAfter;
    if (delta > 0) {
      out.aboveNights += n.soldAfter;
      out.aboveMinor += delta;
    } else if (delta < 0) {
      out.belowNights += n.soldAfter;
      out.belowMinor -= delta;
    }
  }
  out.netMinor = out.aboveMinor - out.belowMinor;
  return out;
}
