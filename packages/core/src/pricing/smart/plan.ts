import { NO_RESTRICTION, type RateCell, type RestrictionValues } from "../../inventory/ari.js";
import { LocalDate } from "../../shared/local-date.js";
import type { PriceRounding } from "../defaults.js";
import type { DemandModel } from "./demand.js";
import { MAX_GAP, paceAround, priceNight, priceUnit, type PriceStep } from "./engine.js";
import { holidayNights } from "./holidays.js";
import type { SmartPricingSettings } from "./settings.js";

/**
 * One run over a rate plan's future nights (spec 06 §6.5c): what each night should cost and
 * why, which nights are left alone, and the change with its undo. Pure: the job reads the
 * nights and writes the outcome.
 */
export interface SmartNight {
  date: string;
  /** The price now, when the night has one. */
  rateMinor: number | null;
  minStay: number | null;
  units: number;
  sold: number;
  /** Units blocked by the host or the owner on the night. */
  blocked: number;
  closed?: boolean;
  /** When a person last set this night by hand (null: we did). */
  handEditedAt?: string | null;
  /** The minimum stay before the engine opened a gap, so it can be put back. */
  minStayBefore?: number | null;
}

export interface OwnSeason {
  name: string;
  ranges: ReadonlyArray<{ from: string; to: string }>;
  upliftBps: number;
}

export interface SmartPlanInput {
  ratePlanId: string;
  /** Today where the property is. */
  today: string;
  nowIso: string;
  currency: string;
  rounding: PriceRounding;
  country: string | null;
  settings: SmartPricingSettings;
  model: DemandModel;
  seasons: readonly OwnSeason[];
  nights: readonly SmartNight[];
  /** Every place of the host in the same market, night by night. */
  market: ReadonlyMap<string, { available: number; sold: number }>;
}

/**
 * - `sold`: nothing left to sell, so nothing to price
 * - `closed`: blocked or stop-sold by the host
 * - `hand`: priced by a person, and left alone (YR-5)
 * - `steady`: the price now is right, or close enough not to bother the channels
 * - `move`: the engine would change it
 */
export type NightState = "sold" | "closed" | "hand" | "steady" | "move";

export interface PlannedNight {
  date: string;
  state: NightState;
  currentMinor: number | null;
  priceMinor: number;
  /** The minimum stay to set, when the engine would change it. */
  minStay: number | null;
  rail: "floor" | "ceiling" | "step" | null;
  steps: PriceStep[];
}

export interface SmartPlan {
  baseMinor: number;
  /** Where the base came from: the host, what guests paid, or the prices on the calendar. */
  baseFrom: "host" | "paid" | "calendar";
  nights: PlannedNight[];
  changes: RateCell[];
  inverse: RateCell[];
  summary: {
    move: number;
    up: number;
    down: number;
    hand: number;
    sold: number;
    atFloor: number;
    atCeiling: number;
    gaps: number;
    /** What the free nights would bring at the new prices, less what they bring at today's. */
    openValueMinor: number;
  };
}

/** A smaller move than this is noise: it costs a push to every channel and changes nothing. */
const STEADY_BPS = 200;

const median = (xs: readonly number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)]!;
};

/** The base price a run starts from when the host has not set one: what guests paid, else the calendar. */
export function startingBase(
  model: Pick<DemandModel, "averagePaidMinor">,
  rates: ReadonlyArray<number | null>,
  currency: string,
): { minor: number; from: "paid" | "calendar" } | null {
  const unit = priceUnit(currency, "unit");
  if (model.averagePaidMinor !== null && model.averagePaidMinor > 0)
    return {
      minor: Math.max(unit, Math.round(model.averagePaidMinor / unit) * unit),
      from: "paid",
    };
  const m = median(rates.filter((r): r is number => r !== null && r > 0));
  return m === null
    ? null
    : { minor: Math.max(unit, Math.round(m / unit) * unit), from: "calendar" };
}

/** Free nights between two stays, up to `MAX_GAP` long, by date. Only where there is one unit. */
export function gapLengths(nights: readonly SmartNight[]): Map<string, number> {
  const out = new Map<string, number>();
  let run: string[] = [];
  // a night cannot be sold before today, so the start of the calendar closes a gap like a stay does
  let closedBefore = true;
  for (const n of nights) {
    const taken = n.units !== 1 || n.sold + n.blocked >= n.units || n.closed === true;
    if (!taken) {
      run.push(n.date);
      continue;
    }
    if (closedBefore && run.length > 0 && run.length <= MAX_GAP)
      for (const d of run) out.set(d, run.length);
    run = [];
    closedBefore = true;
  }
  return out;
}

export function planSmartPricing(i: SmartPlanInput): SmartPlan | null {
  const nights = i.nights.filter((n) => n.date >= i.today);
  const start =
    i.settings.baseMinor !== null
      ? { minor: i.settings.baseMinor, from: "host" as const }
      : startingBase(
          i.model,
          nights.map((n) => n.rateMinor),
          i.currency,
        );
  if (!start) return null;
  const today = LocalDate.parse(i.today);
  const last = nights.at(-1)?.date ?? i.today;
  const holidays = i.settings.factors.holidays
    ? holidayNights(i.country, i.today, last)
    : new Map<string, never>();
  const gaps = gapLengths(nights);
  const now = Date.parse(i.nowIso);
  const plan: SmartPlan = {
    baseMinor: start.minor,
    baseFrom: start.from,
    nights: [],
    changes: [],
    inverse: [],
    summary: {
      move: 0,
      up: 0,
      down: 0,
      hand: 0,
      sold: 0,
      atFloor: 0,
      atCeiling: 0,
      gaps: 0,
      openValueMinor: 0,
    },
  };

  for (const n of nights) {
    const date = LocalDate.parse(n.date);
    const gap = gaps.get(n.date) ?? null;
    const p = priceNight({
      date,
      today,
      baseMinor: start.minor,
      currency: i.currency,
      model: i.model,
      settings: i.settings,
      rounding: i.rounding,
      units: n.units,
      sold: n.sold,
      holiday: holidays.get(n.date) ?? null,
      ownSeason: seasonOn(i.seasons, n.date),
      pace: paceAround(date, today, i.model, i.market),
      gap,
      currentMinor: n.rateMinor,
      limitStep: i.settings.mode === "autopilot",
    });
    const minStay = i.settings.factors.gaps ? gapMinStay(n, gap) : null;
    const state = stateOf(n, p.priceMinor, minStay, i.settings.holdHours, now);
    plan.nights.push({
      date: n.date,
      state,
      currentMinor: n.rateMinor,
      priceMinor: p.priceMinor,
      minStay: state === "move" ? minStay : null,
      rail: p.rail,
      steps: p.steps,
    });

    const s = plan.summary;
    if (state === "sold") s.sold += 1;
    if (state === "hand") s.hand += 1;
    if (state === "move" || state === "steady") {
      if (p.rail === "floor") s.atFloor += 1;
      if (p.rail === "ceiling") s.atCeiling += 1;
      if (gap !== null) s.gaps += 1;
    }
    if (state !== "move") continue;
    s.move += 1;
    const values: RestrictionValues = {};
    const before: RestrictionValues = {};
    if (n.rateMinor === null || farEnough(n.rateMinor, p.priceMinor)) {
      values.rate = p.priceMinor;
      if (n.rateMinor !== null) {
        before.rate = n.rateMinor;
        s.openValueMinor += (p.priceMinor - n.rateMinor) * (n.units - n.sold - n.blocked);
        if (p.priceMinor > n.rateMinor) s.up += 1;
        else s.down += 1;
      }
    }
    if (minStay !== null) {
      values.minStay = minStay;
      before.minStay = n.minStay ?? NO_RESTRICTION.minStay;
    }
    plan.changes.push({ ratePlanId: i.ratePlanId, date: n.date, values });
    plan.inverse.push({ ratePlanId: i.ratePlanId, date: n.date, values: before });
  }
  return plan;
}

const farEnough = (from: number, to: number): boolean =>
  from !== to && Math.abs(to - from) * 10_000 >= from * STEADY_BPS;

/** Whether the price a person set on a night still stands, or its hold is over (YR-5). */
export function heldByHand(
  editedAt: string | null | undefined,
  holdHours: number | null,
  nowMs: number,
): boolean {
  if (!editedAt) return false;
  // a clock ahead of ours still counts as a fresh edit: when unsure, the person wins
  return holdHours === null || nowMs - Date.parse(editedAt) < holdHours * 3_600_000;
}

/** Up to how many nights a gap may have for smart pricing to open it to a shorter stay. */
export const opensGapsUpTo = (
  s: Pick<SmartPricingSettings, "mode" | "factors">,
  units: number,
): number => (s.mode !== "off" && s.factors.gaps && units === 1 ? MAX_GAP : 0);

function stateOf(
  n: SmartNight,
  priceMinor: number,
  minStay: number | null,
  holdHours: number | null,
  now: number,
): NightState {
  if (n.sold >= n.units) return "sold";
  if (n.closed || n.sold + n.blocked >= n.units) return "closed";
  if (heldByHand(n.handEditedAt, holdHours, now)) return "hand";
  if (minStay !== null) return "move";
  return n.rateMinor === null || farEnough(n.rateMinor, priceMinor) ? "move" : "steady";
}

/** Open a gap to stays that fit it; put the old minimum back once the gap is gone. */
function gapMinStay(n: SmartNight, gap: number | null): number | null {
  const min = n.minStay ?? 1;
  if (gap !== null) return min > gap ? gap : null;
  return n.minStayBefore != null && n.minStayBefore !== min ? n.minStayBefore : null;
}

function seasonOn(seasons: readonly OwnSeason[], date: string): OwnSeason | null {
  // the shortest season wins: "Web Summit" inside "Autumn" is the one that matters that night
  let best: { s: OwnSeason; days: number } | null = null;
  for (const s of seasons)
    for (const r of s.ranges) {
      if (date < r.from || date > r.to) continue;
      const days = LocalDate.parse(r.from).daysUntil(LocalDate.parse(r.to));
      if (!best || days < best.days) best = { s, days };
    }
  return best?.s ?? null;
}
