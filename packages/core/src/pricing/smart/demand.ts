import { LocalDate } from "../../shared/local-date.js";

/**
 * What a host's own bookings say about demand (spec 06 §6.5c): how prices and occupancy move
 * by month and by weekday, and how far ahead guests book. Everything is counted from stays
 * that happened; where there are too few of them, the other places of the same host speak,
 * and only then a modest typical pattern. Nothing is fetched from a market data vendor.
 *
 * Indices are basis points around 10,000 (11,800 = 18 % above this place's average night).
 */

/** One past night of one place (or one room type): what could be sold, what was, and for how much. */
export interface DemandNight {
  date: string;
  available: number;
  sold: number;
  /** Room revenue of the night, minor units, all sold units together. */
  revenueMinor: number;
}

/** How many nights were booked how many days before arrival. */
export interface LeadRow {
  leadDays: number;
  nights: number;
}

export type DemandBasis = "own" | "portfolio" | "typical";

export interface DemandModel {
  /** Whose history mostly speaks: this place's, the host's other places', or neither yet. */
  basis: DemandBasis;
  /** Past nights sold at this place that the model learned from. */
  ownNights: number;
  portfolioNights: number;
  /** Price index per calendar month, January first. */
  month: readonly number[];
  /** Price index per weekday, Monday first. */
  weekday: readonly number[];
  /** Usual final occupancy, basis points: the average, and per month and weekday. */
  occupancyBps: number;
  monthOccupancy: readonly number[];
  weekdayOccupancy: readonly number[];
  /** Share of a night's bookings already in, this many days before (basis points), descending days. */
  curve: ReadonlyArray<{ days: number; bps: number }>;
  /** Average price paid per night over the last 365 nights sold, or null without enough of them. */
  averagePaidMinor: number | null;
}

const BPS = 10_000;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Fridays and Saturdays sell for a little more almost everywhere; months say nothing until we know. */
const TYPICAL_WEEKDAY = [9_800, 9_800, 9_800, 9_900, 10_400, 10_500, 9_800] as const;
const TYPICAL_OCCUPANCY = 6_000;
/** How far ahead stays are typically booked: half of them about four weeks before. */
const TYPICAL_CURVE: ReadonlyArray<{ days: number; bps: number }> = [
  { days: 365, bps: 50 },
  { days: 270, bps: 200 },
  { days: 180, bps: 600 },
  { days: 120, bps: 1_200 },
  { days: 90, bps: 1_800 },
  { days: 60, bps: 2_800 },
  { days: 45, bps: 3_600 },
  { days: 30, bps: 4_700 },
  { days: 21, bps: 5_600 },
  { days: 14, bps: 6_600 },
  { days: 10, bps: 7_300 },
  { days: 7, bps: 7_900 },
  { days: 5, bps: 8_400 },
  { days: 3, bps: 9_000 },
  { days: 2, bps: 9_300 },
  { days: 1, bps: 9_650 },
  { days: 0, bps: 10_000 },
];

/** Sold nights at which a bucket's own history counts half. */
const OWN_HALF = 14;
const PORTFOLIO_HALF = 45;
const LEAD_HALF = 60;
/** Below this many sold nights we say so instead of claiming to know. */
export const OWN_BASIS_NIGHTS = 60;
export const PORTFOLIO_BASIS_NIGHTS = 90;

interface Bucket {
  available: number;
  sold: number;
  revenue: number;
}
const empty = (): Bucket => ({ available: 0, sold: 0, revenue: 0 });
interface Stats {
  all: Bucket;
  month: Bucket[];
  weekday: Bucket[];
}

function tally(nights: readonly DemandNight[]): Stats {
  const s: Stats = {
    all: empty(),
    month: Array.from({ length: 12 }, empty),
    weekday: Array.from({ length: 7 }, empty),
  };
  for (const n of nights) {
    if (n.available <= 0 && n.sold <= 0) continue;
    const d = LocalDate.parse(n.date);
    for (const b of [s.all, s.month[d.month - 1]!, s.weekday[d.dayOfWeek - 1]!]) {
      b.available += Math.max(n.available, n.sold);
      b.sold += n.sold;
      b.revenue += n.revenueMinor;
    }
  }
  return s;
}

const occupancy = (b: Bucket): number =>
  b.available === 0 ? 0 : Math.round((b.sold * BPS) / b.available);

/**
 * A bucket's price index: what its nights sold for against this place's average night, moved
 * by half of how much fuller or emptier they were. A place priced flat all year still shows
 * its season this way, because its August is full.
 */
function priceIndex(b: Bucket, all: Bucket): number {
  if (b.sold === 0 || all.sold === 0 || all.revenue === 0) return BPS;
  const paid = (b.revenue / b.sold / (all.revenue / all.sold)) * BPS;
  const usual = Math.max(occupancy(all), 2_000);
  const fuller = clamp(((occupancy(b) - occupancy(all)) / usual) * 0.5, -0.2, 0.2);
  return Math.round(clamp(paid * (1 + fuller), 5_000, 20_000));
}

/** Weighted mean of several places' indices, each by the nights it sold in the bucket. */
function pooled(
  places: readonly Stats[],
  pick: (s: Stats) => Bucket,
): { index: number; sold: number } {
  let sold = 0;
  let sum = 0;
  for (const s of places) {
    const b = pick(s);
    if (b.sold === 0 || s.all.sold < 20) continue;
    sum += priceIndex(b, s.all) * b.sold;
    sold += b.sold;
  }
  return { index: sold === 0 ? BPS : Math.round(sum / sold), sold };
}

const blend = (value: number, weight: number, otherwise: number): number =>
  Math.round(value * weight + otherwise * (1 - weight));

/** Rescale so the plain average is 10,000: the base price then is the average night. */
function centred(xs: readonly number[]): number[] {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  return xs.map((x) => Math.round((x * BPS) / mean));
}

export interface LearnInput {
  /** This place's (or room type's) past nights. */
  own: readonly DemandNight[];
  /** The past nights of the host's other places, one list per place. */
  others: ReadonlyArray<readonly DemandNight[]>;
  /** How far ahead the host's guests booked. */
  leads: readonly LeadRow[];
}

/** Learn the model. Pure and deterministic: the same stays always give the same indices. */
export function learnDemand(i: LearnInput): DemandModel {
  const own = tally(i.own);
  const others = i.others.map(tally);
  const portfolioSold = others.reduce((a, s) => a + s.all.sold, 0);

  const index = (pick: (s: Stats) => Bucket, typical: number): number => {
    const mine = pick(own);
    const theirs = pooled(others, pick);
    const prior = blend(theirs.index, theirs.sold / (theirs.sold + PORTFOLIO_HALF), typical);
    return blend(priceIndex(mine, own.all), mine.sold / (mine.sold + OWN_HALF), prior);
  };
  const occ = (pick: (s: Stats) => Bucket, typical: number): number => {
    const mine = pick(own);
    const pool = others.reduce((b, s) => {
      const x = pick(s);
      b.available += x.available;
      b.sold += x.sold;
      return b;
    }, empty());
    const prior = blend(
      occupancy(pool),
      pool.available / (pool.available + PORTFOLIO_HALF * 2),
      typical,
    );
    return blend(occupancy(mine), mine.available / (mine.available + OWN_HALF * 2), prior);
  };

  const average = occ((s) => s.all, TYPICAL_OCCUPANCY);
  const recent = [...i.own]
    .filter((n) => n.sold > 0)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, 365);
  const recentSold = recent.reduce((a, n) => a + n.sold, 0);
  return {
    basis:
      own.all.sold >= OWN_BASIS_NIGHTS
        ? "own"
        : own.all.sold + portfolioSold >= PORTFOLIO_BASIS_NIGHTS
          ? "portfolio"
          : "typical",
    ownNights: own.all.sold,
    portfolioNights: portfolioSold,
    month: centred(Array.from({ length: 12 }, (_, m) => index((s) => s.month[m]!, BPS))),
    weekday: centred(
      Array.from({ length: 7 }, (_, d) => index((s) => s.weekday[d]!, TYPICAL_WEEKDAY[d]!)),
    ),
    occupancyBps: average,
    monthOccupancy: Array.from({ length: 12 }, (_, m) => occ((s) => s.month[m]!, average)),
    weekdayOccupancy: Array.from({ length: 7 }, (_, d) => occ((s) => s.weekday[d]!, average)),
    curve: bookingCurve(i.leads),
    averagePaidMinor:
      recentSold >= 20
        ? Math.round(recent.reduce((a, n) => a + n.revenueMinor, 0) / recentSold)
        : null,
  };
}

/** Share of nights already booked, so many days ahead; never rises as the night gets further away. */
function bookingCurve(leads: readonly LeadRow[]): Array<{ days: number; bps: number }> {
  const total = leads.reduce((a, l) => a + Math.max(0, l.nights), 0);
  const weight = total / (total + LEAD_HALF);
  return TYPICAL_CURVE.map(({ days, bps }) => {
    const booked = leads.reduce((a, l) => (l.leadDays >= days ? a + Math.max(0, l.nights) : a), 0);
    return {
      days,
      bps: days === 0 ? BPS : blend(total === 0 ? 0 : (booked * BPS) / total, weight, bps),
    };
  });
}

/** Share of a night's bookings usually in, `days` before it. */
export function bookedShareAt(model: Pick<DemandModel, "curve">, days: number): number {
  const c = model.curve;
  const first = c[0];
  if (!first || days >= first.days) return first?.bps ?? 0;
  for (let k = 1; k < c.length; k++) {
    const near = c[k]!;
    const far = c[k - 1]!;
    if (days >= near.days) {
      const span = far.days - near.days;
      return Math.round(near.bps + ((far.bps - near.bps) * (days - near.days)) / span);
    }
  }
  return BPS;
}

/**
 * A monthly value on one night, sliding from mid-month to mid-month, so the last night of
 * August and the first of September are neighbours and not a cliff.
 */
export function monthlyValue(values: readonly number[], date: LocalDate): number {
  const length = daysInMonth(date.year, date.month);
  // twelfths of the month measured from its middle, in half-days to stay with integers
  const fromMiddle = 2 * date.day - 1 - length;
  const here = values[date.month - 1]!;
  const next = values[fromMiddle < 0 ? (date.month + 10) % 12 : date.month % 12]!;
  return Math.round(here + ((next - here) * Math.abs(fromMiddle)) / (2 * length));
}

function daysInMonth(year: number, month: number): number {
  const first = LocalDate.of(year, month, 1);
  const next = month === 12 ? LocalDate.of(year + 1, 1, 1) : LocalDate.of(year, month + 1, 1);
  return first.daysUntil(next);
}

/** How full a night usually ends up, basis points. */
export function usualOccupancy(model: DemandModel, date: LocalDate): number {
  if (model.occupancyBps === 0) return 0;
  const month = monthlyValue(model.monthOccupancy, date);
  const weekday = model.weekdayOccupancy[date.dayOfWeek - 1]!;
  return clamp(Math.round((month * weekday) / model.occupancyBps), 0, 9_800);
}
