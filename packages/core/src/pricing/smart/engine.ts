import type { LocalDate } from "../../shared/local-date.js";
import { Money } from "../../shared/money.js";
import type { PriceRounding } from "../defaults.js";
import type { HolidayNight } from "./holidays.js";
import { bookedShareAt, monthlyValue, usualOccupancy, type DemandModel } from "./demand.js";
import type { PricingStrategy, SmartPricingSettings } from "./settings.js";

/**
 * The price of one night, reason by reason (spec 06 §6.5c). A chain of small, named steps
 * from the base price to the final one, so the screen can answer "why is Saturday €142?"
 * with the same numbers that made it €142. No step is hidden, and none is random.
 *
 * All arithmetic is on integers: minor units moved by basis points.
 */
export type PriceFactor =
  | "season"
  | "own_season"
  | "weekday"
  | "holiday"
  | "pace"
  | "rooms_left"
  | "last_minute"
  | "far_out"
  | "gap";
/** Not reasons but limits: they say when a rule of the host's stopped the price. */
export type PriceLimit = "floor" | "ceiling" | "step" | "rounding";

export interface PriceStep {
  factor: PriceFactor | PriceLimit;
  fromMinor: number;
  toMinor: number;
  /** What the sentence needs: a month, a weekday, how many rooms are left. */
  params: Readonly<Record<string, string | number>>;
}

export interface NightPrice {
  priceMinor: number;
  /** The host's own limit that decided the price, when one did. */
  rail: "floor" | "ceiling" | "step" | null;
  steps: PriceStep[];
}

/** How full the host's places are around a night, against how full they usually are by now. */
export interface Pace {
  /** Unit nights that can be sold in the window. */
  available: number;
  sold: number;
  /** Unit nights usually sold by now, in thousandths. */
  usualMilli: number;
}

export interface NightInput {
  date: LocalDate;
  today: LocalDate;
  baseMinor: number;
  currency: string;
  model: DemandModel;
  settings: SmartPricingSettings;
  rounding: PriceRounding;
  /** Units of the room type and how many are sold on the night. */
  units: number;
  sold: number;
  holiday?: HolidayNight | null;
  /** The host's own season or event with a price change on it. */
  ownSeason?: { name: string; upliftBps: number } | null;
  pace?: Pace | null;
  /** Length of the run of free nights between two stays this night belongs to, when short. */
  gap?: number | null;
  /** The price now, for the largest daily move; absent or null, the move is not limited. */
  currentMinor?: number | null;
  /** Limit the move from the current price (autopilot only: a person sees the whole suggestion). */
  limitStep?: boolean;
}

const BPS = 10_000;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** How strongly each strategy leans on a reason that raises (up) or lowers (down) the price. */
const LEAN: Readonly<Record<PricingStrategy, { up: number; down: number; late: number }>> = {
  fill: { up: 70, down: 130, late: 2_500 },
  balanced: { up: 100, down: 100, late: 1_800 },
  earn: { up: 130, down: 60, late: 1_000 },
};
/** Stays between two bookings are hard to sell; the shorter the hole the lower the price. */
const GAP_BPS: Readonly<Record<number, number>> = { 1: -1_200, 2: -800, 3: -400 };
export const MAX_GAP = 3;

const lean = (bps: number, s: PricingStrategy): number =>
  Math.round((bps * (bps >= 0 ? LEAN[s].up : LEAN[s].down)) / 100);

/** Whole units of the currency: €1, TND 1, and ¥100, whose unit is too small to be a price step. */
export function priceUnit(currency: string, rounding: PriceRounding): number {
  const exp = Money.exponent(currency);
  const unit = exp === 0 ? 100 : 10 ** exp;
  return rounding === "five" ? unit * 5 : unit;
}

export function priceNight(i: NightInput): NightPrice {
  const { settings: s, model, date } = i;
  const on = s.factors;
  const daysAhead = Math.max(0, i.today.daysUntil(date));
  const steps: PriceStep[] = [];
  let price = i.baseMinor;
  const move = (factor: PriceFactor, bps: number, params: PriceStep["params"]) => {
    if (bps === 0) return;
    const to = Math.round((price * (BPS + bps)) / BPS);
    if (to === price) return;
    steps.push({ factor, fromMinor: price, toMinor: to, params });
    price = to;
  };

  // the season: the host's own word for these nights first, then what past stays say
  if (i.ownSeason) move("own_season", i.ownSeason.upliftBps, { name: i.ownSeason.name });
  else if (on.season)
    move("season", monthlyValue(model.month, date) - BPS, {
      month: date.toString().slice(0, 7),
      basis: model.basis,
    });
  if (on.weekday)
    move("weekday", model.weekday[date.dayOfWeek - 1]! - BPS, {
      weekday: date.dayOfWeek,
      basis: model.basis,
    });
  if (on.holidays && i.holiday && !i.ownSeason)
    move("holiday", lean(i.holiday.bps, s.strategy), {
      code: i.holiday.code,
      date: i.holiday.date,
    });

  if (on.pace && i.pace) {
    const p = paceBps(i.pace);
    if (p !== 0)
      move("pace", lean(p, s.strategy), {
        booked: Math.round((i.pace.sold * 100) / i.pace.available),
        usual: Math.round(i.pace.usualMilli / 10 / i.pace.available),
      });
  }
  if (on.rooms && i.units > 1) {
    const left = i.units - i.sold;
    const soldBps = Math.round((i.sold * BPS) / i.units);
    const bps =
      left <= 0
        ? 0
        : left === 1 && soldBps >= 6_000
          ? 1_200
          : soldBps >= 7_500
            ? 800
            : soldBps >= 5_000
              ? 300
              : soldBps < 2_500 && daysAhead <= 14
                ? -400
                : 0;
    move("rooms_left", lean(bps, s.strategy), { left, units: i.units });
  }

  if (on.lead) {
    // what share of guests usually still book from here on; once under half, waiting costs
    const late = BPS - bookedShareAt(model, daysAhead);
    if (late < 5_000) {
      const bps = -Math.round((LEAN[s.strategy].late * (5_000 - late)) / 5_000);
      if (bps <= -100) move("last_minute", bps, { days: daysAhead, late: Math.round(late / 100) });
    } else if (daysAhead >= 120 && late >= 8_500 && s.strategy !== "fill")
      move("far_out", lean(400, s.strategy), {
        days: daysAhead,
        early: Math.round((BPS - late) / 100),
      });
  }
  if (on.gaps && i.gap && i.units === 1 && GAP_BPS[i.gap])
    move("gap", lean(GAP_BPS[i.gap]!, s.strategy), { nights: i.gap });

  return limited(i, price, steps);
}

/** Rounding and the host's limits, each a step of its own so nothing is held back silently (YR-2). */
function limited(i: NightInput, wanted: number, steps: PriceStep[]): NightPrice {
  const { settings: s } = i;
  let price = wanted;
  let rail: NightPrice["rail"] = null;
  const put = (factor: PriceLimit, to: number, params: PriceStep["params"] = {}) => {
    if (to === price) return;
    steps.push({ factor, fromMinor: price, toMinor: to, params });
    price = to;
  };
  const unit = priceUnit(i.currency, i.rounding);
  put("rounding", Math.max(unit, Math.round(price / unit) * unit));

  if (i.limitStep && s.maxStepBps !== null && i.currentMinor != null && i.currentMinor > 0) {
    const room = Math.floor((i.currentMinor * s.maxStepBps) / BPS);
    const to = clamp(price, i.currentMinor - room, i.currentMinor + room);
    // back onto a round price, on the side of the limit that keeps the promise; a price too
    // small for the limit to reach the next round one stays where it is
    const round =
      to === price
        ? to
        : to > i.currentMinor
          ? Math.max(Math.floor(to / unit) * unit, i.currentMinor)
          : Math.min(Math.ceil(to / unit) * unit, i.currentMinor);
    if (round !== price) {
      put("step", round, { max: Math.round(s.maxStepBps / 100) });
      rail = "step";
    }
  }
  if (s.minMinor !== null && price < s.minMinor) {
    put("floor", s.minMinor);
    rail = "floor";
  }
  if (s.maxMinor !== null && price > s.maxMinor) {
    put("ceiling", s.maxMinor);
    rail = "ceiling";
  }
  return { priceMinor: price, rail, steps };
}

/**
 * Whether the days around a night fill faster or slower than they usually do by now. Two
 * nights are added to both sides so three early bookings do not read as a rush, and the
 * effect is capped: −6 % when quiet, +12 % when hot.
 */
function paceBps(p: Pace): number {
  if (p.available < 7) return 0;
  const usual = p.usualMilli / 1_000;
  if (usual < 1.5 && p.sold < 3) return 0;
  const ratio = (p.sold + 2) / (usual + 2);
  const bps = clamp(Math.round((ratio - 1) * 2_000), -600, 1_200);
  return Math.abs(bps) < 100 ? 0 : bps;
}

/** The window the pace is read over: three nights either side. */
export const PACE_WINDOW = 3;

/** Sold and usual over the nights around one, from the whole portfolio's nights. */
export function paceAround(
  date: LocalDate,
  today: LocalDate,
  model: DemandModel,
  market: ReadonlyMap<string, { available: number; sold: number }>,
): Pace {
  const p: Pace = { available: 0, sold: 0, usualMilli: 0 };
  for (let k = -PACE_WINDOW; k <= PACE_WINDOW; k++) {
    const d = date.plusDays(k);
    if (d.isBefore(today)) continue;
    const m = market.get(d.toString());
    if (!m || m.available <= 0) continue;
    p.available += m.available;
    p.sold += m.sold;
    // occupancy × share booked by now, both in basis points: 10^8 is one night
    p.usualMilli += Math.round(
      (m.available * usualOccupancy(model, d) * bookedShareAt(model, today.daysUntil(d))) / 100_000,
    );
  }
  return p;
}
