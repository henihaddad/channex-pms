import { dayNumber } from "../shared/local-date.js";
import type { DemandSignal, NightState, PaceHistory, PacePoint, PricingContext } from "./types.js";

/** Days before the night at which the booked share is measured. */
export const PACE_LEADS: readonly number[] = [0, 3, 7, 14, 21, 30, 45, 60, 90, 120, 180, 270, 365];

/** Below this many past room nights, "usual" is a guess and the engine does not use it. */
export const MIN_PACE_NIGHTS = 60;

/** Nights either side of the one being priced that say how the period is selling. */
export const AROUND_NIGHTS = 7;

/** Fewer rooms than this around a night prove nothing. */
const MIN_AROUND = 7;

/** Points ahead of (or behind) the usual pace at which the full adjustment applies. */
export const FULL_DEMAND_BPS = 4_000;

/** A gap smaller than this is ordinary luck, not demand. */
const NOISE_BPS = 500;

/**
 * How early this account's nights sell: for each lead time, the share of past room nights
 * that already had a booking. `leads` holds one entry per booked room: the days between the
 * booking being made and the night itself.
 */
export function paceHistory(
  past: ReadonlyArray<{ sellable: number; leads: readonly number[] }>,
): PaceHistory {
  const all = past.flatMap((p) => p.leads);
  return paceFromCounts(
    past.reduce((n, p) => n + Math.max(0, p.sellable), 0),
    PACE_LEADS.map((lead) => all.filter((l) => Math.max(0, l) >= lead).length),
  );
}

/** The same curve from totals a database has already added up, one count per `PACE_LEADS`. */
export function paceFromCounts(nights: number, bookedByLead: readonly number[]): PaceHistory {
  const points: PacePoint[] = PACE_LEADS.map((lead, i) => ({
    lead,
    bookedBps:
      nights <= 0 ? 0 : Math.min(10_000, Math.round(((bookedByLead[i] ?? 0) * 10_000) / nights)),
  }));
  return { nights: Math.max(0, nights), points };
}

/** The booked share that is usual this many days ahead, straight lines between the points. */
export function expectedBps(pace: PaceHistory, lead: number): number {
  const at = Math.max(0, lead);
  const next = pace.points.find((p) => p.lead >= at);
  if (!next) return pace.points.at(-1)?.bookedBps ?? 0;
  const before = pace.points.filter((p) => p.lead <= at).at(-1) ?? next;
  if (before.lead === next.lead) return next.bookedBps;
  return Math.round(
    before.bookedBps +
      ((next.bookedBps - before.bookedBps) * (at - before.lead)) / (next.lead - before.lead),
  );
}

/**
 * Is this period selling faster or slower than usual? Counts the booked rooms on the nights
 * around this one, plus the account's other listings in the same city on the night itself,
 * and compares the share with what is usual that far ahead. The night's own booking is left
 * out: a night is priced while it is still free.
 *
 * Returns a reader so a whole calendar shares one index; it answers null when there is too
 * little history, or too few rooms around the night, to say anything.
 */
export function demandReader(
  nights: readonly NightState[],
  ctx: PricingContext,
): (date: string) => DemandSignal | null {
  const { pace } = ctx;
  if (pace === null || pace.nights < MIN_PACE_NIGHTS) return () => null;
  const today = dayNumber(ctx.today);
  const leadOf = (date: string): number => dayNumber(date) - today;
  const byLead = new Map(nights.map((n) => [leadOf(n.date), n]));
  const usual = new Map<number, number>();
  const expectedAt = (lead: number): number => {
    const known = usual.get(lead);
    if (known !== undefined) return known;
    const bps = expectedBps(pace, lead);
    usual.set(lead, bps);
    return bps;
  };

  return (date) => {
    const lead = leadOf(date);
    let sellable = 0;
    let booked = 0;
    let expected = 0;
    const count = (rooms: number, taken: number, at: number): void => {
      if (rooms <= 0 || at < 0) return;
      sellable += rooms;
      booked += Math.min(rooms, taken);
      expected += rooms * expectedAt(at);
    };
    for (let at = lead - AROUND_NIGHTS; at <= lead + AROUND_NIGHTS; at++) {
      const state = byLead.get(at);
      if (!state) continue;
      if (at !== lead) count(state.sellable, state.booked, at);
      // a room type with several rooms still says something about its own night
      else if (state.sellable > 1) count(state.sellable - 1, state.booked, at);
    }
    const near = ctx.nearby?.get(date);
    if (near) count(near.sellable, near.booked, lead);
    if (sellable < MIN_AROUND) return null;
    return {
      sellable,
      booked,
      actualBps: Math.round((booked * 10_000) / sellable),
      expectedBps: Math.round(expected / sellable),
    };
  };
}

/** The adjustment a demand signal earns, in whole percents. */
export function demandBps(
  signal: DemandSignal,
  limits: { upBps: number; downBps: number },
): number {
  const diff = signal.actualBps - signal.expectedBps;
  if (Math.abs(diff) < NOISE_BPS) return 0;
  const most = diff > 0 ? limits.upBps : limits.downBps;
  const share = Math.min(FULL_DEMAND_BPS, Math.abs(diff));
  const bps = Math.round((most * share) / FULL_DEMAND_BPS / 100) * 100;
  return diff > 0 ? bps : -bps;
}
