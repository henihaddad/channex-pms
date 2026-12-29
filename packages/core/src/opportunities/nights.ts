import type { RestrictionValues } from "../inventory/ari.js";
import type {
  NightChange,
  NightEvidence,
  NightKind,
  Opportunity,
  OpportunityFacts,
  RoomNights,
} from "./types.js";

/** Runs longer than this always have a stay that fits; looking would only cost time. */
const GAP_MAX = 14;
/** How far ahead a late booker looks. */
const LATE_DAYS = 10;
/** Closed by hand for longer than this is a decision, not something forgotten. */
const CLOSED_MAX = 21;
const CLOSED_WITHIN = 90;

/** What a night asks of a guest, by position; null when nobody can have a room on it. */
type Asked = (i: number) => RestrictionValues | null;

/**
 * Could a stay of `length` nights arriving on `from` be booked? The same answer as
 * `checkSellable`, for nights known to be free and without reading a date (tested against it).
 */
export function stayFits(night: Asked, from: number, length: number): boolean {
  const first = night(from);
  const last = night(from + length - 1);
  if (!first || !last || length < 1) return false;
  if (first.closedToArrival || last.closedToDeparture) return false;
  if (Math.max(first.minStayArrival ?? 0, first.minStay ?? 0) > length) return false;
  for (let i = from; i < from + length; i++) {
    const v = night(i);
    if (!v || v.rate === undefined || v.stopSell) return false;
    if (v.minStayThrough && v.minStayThrough > length) return false;
    if (v.maxStay && v.maxStay < length) return false;
  }
  return true;
}

/** The three ways a minimum stay is written, brought down to `to` where they ask for more. */
function shorterStay(v: RestrictionValues, to: number): RestrictionValues {
  return {
    ...((v.minStay ?? 0) > to ? { minStay: to } : {}),
    ...((v.minStayArrival ?? 0) > to ? { minStayArrival: to } : {}),
    ...((v.minStayThrough ?? 0) > to ? { minStayThrough: to } : {}),
  };
}
const longestAsked = (v: RestrictionValues): number =>
  Math.max(v.minStay ?? 1, v.minStayArrival ?? 1, v.minStayThrough ?? 1);

/** What a night costs on the first plan that sells it, or null when none does. */
export const priceOn = (room: RoomNights, i: number): number | null =>
  room.plans.map((p) => p.nights[i]?.values).find((v) => v?.rate !== undefined && !v.stopSell)
    ?.rate ?? null;

interface Run {
  from: number;
  /** The first position after it. */
  end: number;
  /** Nothing can be sold right before and right after it. */
  shut: boolean;
}

/** Stretches of nights that pass `open`, in order. */
function runsOf(count: number, open: (i: number) => boolean): Run[] {
  const out: Run[] = [];
  let from = -1;
  for (let i = 0; i <= count; i++) {
    if (i < count && open(i)) {
      if (from < 0) from = i;
      continue;
    }
    // yesterday is over, so a run that starts today is shut before it; the end of the calendar is not
    if (from >= 0) out.push({ from, end: i, shut: i < count });
    from = -1;
  }
  return out;
}
const nightsIn = (r: Run): number[] => Array.from({ length: r.end - r.from }, (_, k) => r.from + k);

/**
 * What the free nights of one room type have to offer. Each night is looked at once, in this
 * order: nobody can book it, late guests cannot book it, somebody closed it.
 */
export function nightOpportunities(room: RoomNights, e: NightEvidence): Opportunity[] {
  const out: Opportunity[] = [];
  const count = room.dates.length;
  const taken = new Array<boolean>(count).fill(false);
  const open = (kind: NightKind, i: number) => !taken[i] && !e.decided(kind, i);
  const left = (i: number) => Math.max(room.left[i] ?? 0, 0);

  /** Some plan takes a stay of `length` nights that arrives before `until` and leaves by the end of the run. */
  const takes = (
    r: Run,
    length: number,
    until = r.end,
    seen: (v: RestrictionValues, i: number) => RestrictionValues = (v) => v,
  ) =>
    room.plans.some((p) => {
      const night: Asked = (i) => {
        const v = left(i) > 0 ? p.nights[i]?.values : undefined;
        return v ? seen(v, i) : null;
      };
      for (let i = r.from; i < until && i + length <= r.end; i++)
        if (stayFits(night, i, length)) return true;
      return false;
    });
  /** The shortest stay any plan asks for on these nights. */
  const minStay = (nights: readonly number[]) =>
    Math.min(
      ...nights.flatMap((i) =>
        room.plans.flatMap((p) => {
          const v = p.nights[i]?.values;
          return v?.rate === undefined || v.stopSell ? [] : [longestAsked(v)];
        }),
      ),
    );
  /** The same change on every base plan that has the night. */
  const onPlans = (
    nights: readonly number[],
    change: (v: RestrictionValues) => RestrictionValues,
  ): NightChange[] =>
    room.plans.flatMap(({ ratePlanId, nights: of }) =>
      nights.flatMap((i) => {
        const night = of[i];
        const values = night ? change(night.values) : {};
        return !night || Object.keys(values).length === 0
          ? []
          : [{ ratePlanId, date: room.dates[i]!, values, expectedVersion: night.version }];
      }),
    );
  const add = (
    facts: OpportunityFacts & { kind: NightKind },
    nights: readonly number[],
    price: (i: number) => number | null,
    changes: NightChange[],
  ) => {
    for (const i of nights) taken[i] = true;
    out.push({
      kind: facts.kind,
      key: `${facts.kind}:${room.roomTypeId}:${room.dates[nights[0]!]!}`,
      propertyId: room.propertyId,
      roomTypeId: room.roomTypeId,
      currency: room.currency,
      nights: nights.map((i) => room.dates[i]!),
      amountMinor: nights.reduce((sum, i) => sum + (price(i) ?? 0) * left(i), 0),
      chancePct: e.chance(nights[Math.floor(nights.length / 2)]!),
      facts,
      changes,
    });
  };

  const sellable = (i: number) => priceOn(room, i);
  const runs = runsOf(count, (i) => left(i) > 0 && sellable(i) !== null);

  // nobody can book it: no arrival and no length fit into the stretch
  for (const r of runs) {
    const length = r.end - r.from;
    if (!r.shut || length > GAP_MAX) continue;
    const nights = nightsIn(r);
    if (!nights.every((i) => open("gap", i))) continue;
    // smart pricing opens it tonight, unless a person priced one of the nights
    if (room.plans.some((p) => length <= p.gapsUpTo && nights.every((i) => !p.nights[i]?.byHand)))
      continue;
    if (nights.some((_, k) => takes(r, k + 1))) continue;
    // arrivals or departures are closed on the day: a shorter stay would not help
    if (!takes(r, length, r.end, (v) => ({ ...v, ...shorterStay(v, length) }))) continue;
    add(
      { kind: "gap", length, minStay: minStay(nights) },
      nights,
      sellable,
      onPlans(nights, (v) => shorterStay(v, length)),
    );
  }

  // late guests stay shorter than these nights allow
  const usual = e.lateStay;
  if (usual !== null)
    for (const r of runs) {
      const nights = nightsIn(r).filter((i) => i <= LATE_DAYS && open("late_stay", i));
      if (r.end - r.from < usual || nights.length === 0) continue;
      const works = (seen?: (v: RestrictionValues, i: number) => RestrictionValues) => {
        for (let n = 1; n <= usual; n++) if (takes(r, n, LATE_DAYS + 1, seen)) return true;
        return false;
      };
      // it has to help with the nights that change, not with one further ahead that does not
      const change = new Set(nights);
      if (works() || !works((v, i) => (change.has(i) ? { ...v, ...shorterStay(v, usual) } : v)))
        continue;
      add(
        { kind: "late_stay", usual, minStay: minStay(nights) },
        nights,
        sellable,
        onPlans(nights, (v) => shorterStay(v, usual)),
      );
    }

  // closed by hand on every plan, and nobody wrote why
  const closed = (i: number) => {
    const plans = room.plans.flatMap((p) => p.nights[i] ?? []);
    return (
      left(i) > 0 &&
      i < room.opensLater &&
      plans.some((n) => n.values.rate !== undefined) &&
      plans.every((n) => n.values.stopSell === true && !n.explained) &&
      open("closed", i)
    );
  };
  for (const r of runsOf(count, closed)) {
    // one that has begun may have been going on for months, and one that reaches the end of the
    // calendar has no end to speak of: neither looks forgotten
    if (r.from === 0 || !r.shut || r.end - r.from > CLOSED_MAX || r.end > CLOSED_WITHIN) continue;
    const nights = nightsIn(r);
    add(
      { kind: "closed" },
      nights,
      (i) =>
        room.plans.find((p) => p.nights[i]?.values.rate !== undefined)!.nights[i]!.values.rate!,
      onPlans(nights, (v) => (v.stopSell ? { stopSell: false } : {})),
    );
  }
  return out;
}
