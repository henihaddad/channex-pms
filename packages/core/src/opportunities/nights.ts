import type { RateCell, RestrictionValues } from "../inventory/ari.js";
import { scaleRates } from "../pricing/rules.js";
import type {
  NightEvidence,
  NightKind,
  Opportunity,
  OpportunityFacts,
  PlanNight,
  RoomNights,
} from "./types.js";

/** Runs longer than this always have a stay that fits; looking would only cost time. */
const GAP_MAX = 14;
/** How far ahead a late booker looks. */
const LATE_DAYS = 10;
/** "This week": the nights a lower price can still sell. */
const SOON_DAYS = 6;
const SOON_CUT_BPS = 1_500;
/** Six in ten nights still free this late sell here: no need to give anything away. */
const SELLS_ANYWAY_PCT = 60;
/** Closed by hand for longer than this is a decision, not something forgotten. */
const CLOSED_MAX = 21;
const CLOSED_WITHIN = 90;
/** Last year's price counts from here on; nearer nights are priced to sell. */
const LAST_YEAR_FROM = 14;
/** Under four fifths of last year. */
const LOW_BPS = 8_000;
const LOW_MIN_NIGHTS = 3;
/** Nearly sold out around it. */
const BUSY_PCT = 80;
const BUSY_WITHIN = 90;
const BUSY_RAISE_BPS = 1_000;
/** Dearer than its neighbours by this much: the price already knows. */
const ALREADY_RAISED_BPS = 10_500;

const mul = (minor: number, bps: number): number => Math.floor((minor * bps + 5_000) / 10_000);
const step = (minor: number, to: number): number =>
  to <= 1 ? minor : Math.floor((minor * 2 + to) / (to * 2)) * to;

/**
 * Could a stay of `length` nights arriving on `from` be booked? The same answer as
 * `checkSellable`, for nights known to be free and without reading a date (tested against it).
 */
export function stayFits(
  nights: ReadonlyArray<RestrictionValues | null>,
  from: number,
  length: number,
): boolean {
  const first = nights[from];
  const last = nights[from + length - 1];
  if (!first || !last || length < 1) return false;
  if (first.closedToArrival || last.closedToDeparture) return false;
  if (Math.max(first.minStayArrival ?? 0, first.minStay ?? 0) > length) return false;
  for (let i = from; i < from + length; i++) {
    const v = nights[i];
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

/** A new price; the prices per number of guests move along. */
const repriced = (v: RestrictionValues, rate: number): RestrictionValues => ({
  rate,
  ...(v.rates && v.rate ? { rates: scaleRates(v.rates, v.rate, rate) } : {}),
});

const longest = (v: RestrictionValues): number =>
  Math.max(v.minStay ?? 1, v.minStayArrival ?? 1, v.minStayThrough ?? 1);

interface Run {
  from: number;
  length: number;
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
    if (from >= 0) out.push({ from, length: i - from, shut: i < count });
    from = -1;
  }
  return out;
}

/**
 * What the free nights of one room type have to offer. Each night is looked at once, in this
 * order: nobody can book it, late guests cannot book it, it is closed, it is about to go unsold,
 * it is cheaper than last year, everything around it is gone.
 */
export function nightOpportunities(room: RoomNights, e: NightEvidence): Opportunity[] {
  const main = room.plans[0];
  if (!main) return [];
  const out: Opportunity[] = [];
  const count = room.dates.length;
  const taken = new Array<boolean>(count).fill(false);
  const free = (kind: NightKind, i: number) => !taken[i] && !e.decided(kind, i);
  const left = (i: number) => Math.max(room.available[i] ?? 0, 0);
  const sells = (n: PlanNight | null | undefined) =>
    n !== null && n !== undefined && n.values.rate !== undefined && !n.values.stopSell;
  /** On sale: a room is left and a base plan sells it. */
  const onSale = (i: number) => left(i) > 0 && room.plans.some((p) => sells(p.nights[i]));
  /** What the night costs on the first plan that has a price for it. */
  const price = (i: number): number =>
    (room.plans.find((p) => sells(p.nights[i])) ?? main).nights[i]?.values.rate ?? 0;
  /** The main plan's night, when a price change on it is still nobody's decision. */
  const movable = (kind: NightKind, i: number): PlanNight | null => {
    const n = left(i) > 0 ? main.nights[i] : null;
    return n && sells(n) && !n.settled && free(kind, i) ? n : null;
  };

  const add = (
    facts: OpportunityFacts & { kind: NightKind },
    nights: readonly number[],
    each: (i: number) => number,
    changes: RateCell[],
  ) => {
    for (const i of nights) taken[i] = true;
    out.push({
      kind: facts.kind,
      key: `${facts.kind}:${room.roomTypeId}:${room.dates[nights[0]!]!}`,
      propertyId: room.propertyId,
      roomTypeId: room.roomTypeId,
      currency: room.currency,
      nights: nights.map((i) => room.dates[i]!),
      amountMinor: nights.reduce((n, i) => n + each(i) * left(i), 0),
      chancePct: e.chance(nights[Math.floor(nights.length / 2)]!),
      facts,
      changes,
    });
  };
  /** The same change on every base plan that has the night. */
  const onPlans = (
    nights: readonly number[],
    change: (
      v: RestrictionValues,
      plan: RoomNights["plans"][number],
      i: number,
    ) => RestrictionValues,
  ): RateCell[] =>
    room.plans.flatMap((plan) =>
      nights.flatMap((i) => {
        const n = plan.nights[i];
        if (!n) return [];
        const values = change(n.values, plan, i);
        return Object.keys(values).length === 0
          ? []
          : [{ ratePlanId: plan.ratePlanId, date: room.dates[i]!, values }];
      }),
    );

  const runs = runsOf(count, onSale);
  const sold = room.plans.map((p) => p.nights.map((n, i) => (left(i) > 0 && n ? n.values : null)));
  /** Some base plan takes a stay of `n` nights inside the run that arrives before `until`. */
  const accepts = (
    r: Run,
    n: number,
    until = r.from + r.length,
    seen: (v: RestrictionValues, i: number) => RestrictionValues = (v) => v,
  ) =>
    sold.some((plan) => {
      const nights = plan.map((v, i) =>
        v && i >= r.from && i < r.from + r.length ? seen(v, i) : v,
      );
      for (let i = r.from; i < until && i + n <= r.from + r.length; i++)
        if (stayFits(nights, i, n)) return true;
      return false;
    });
  const minStay = (nights: readonly number[]) =>
    Math.min(
      ...nights.map((i) =>
        Math.min(
          ...room.plans.flatMap((p) => (sells(p.nights[i]) ? [longest(p.nights[i]!.values)] : [])),
        ),
      ),
    );

  // nobody can book it: no arrival and no length fit into the stretch
  for (const r of runs) {
    if (!r.shut || r.length > GAP_MAX || r.length <= e.rules.gapsUpTo) continue;
    const nights = at(r);
    if (!nights.every((i) => free("gap", i))) continue;
    if (nights.some((_, k) => accepts(r, k + 1))) continue;
    // arrivals or departures are closed on the day: a shorter stay would not help
    const shorter = (v: RestrictionValues) => ({ ...v, ...shorterStay(v, r.length) });
    if (!accepts(r, r.length, undefined, shorter)) continue;
    add(
      { kind: "gap", length: r.length, minStay: minStay(nights) },
      nights,
      price,
      onPlans(nights, (v) => shorterStay(v, r.length)),
    );
  }

  // late guests stay shorter than these nights allow
  const usual = e.lateStay;
  if (usual !== null && !e.rules.handled.has("late_stay"))
    for (const r of runs) {
      if (r.from > LATE_DAYS || r.length < usual) continue;
      const nights = at(r).filter((i) => i <= LATE_DAYS && free("late_stay", i));
      if (nights.length === 0) continue;
      const takes = (seen?: (v: RestrictionValues, i: number) => RestrictionValues) => {
        for (let n = 1; n <= usual; n++) if (accepts(r, n, LATE_DAYS + 1, seen)) return true;
        return false;
      };
      // it has to help with the nights that change, not with one further ahead that does not
      const changed = (v: RestrictionValues, i: number) =>
        nights.includes(i) ? { ...v, ...shorterStay(v, usual) } : v;
      if (takes() || !takes(changed)) continue;
      add(
        { kind: "late_stay", usual, minStay: minStay(nights) },
        nights,
        price,
        onPlans(nights, (v) => shorterStay(v, usual)),
      );
    }

  // closed by hand on every plan, and nobody wrote why
  const closed = (i: number) => {
    const plans = room.plans.flatMap((p) => p.nights[i] ?? []);
    return (
      left(i) > 0 &&
      plans.some((n) => n.values.rate !== undefined) &&
      plans.every((n) => (n.values.stopSell ?? false) && !n.noted) &&
      free("closed", i)
    );
  };
  for (const r of runsOf(count, closed)) {
    // tonight is too late to change, and the end of the calendar is not somebody's decision
    if (r.from === 0 || !r.shut || r.length > CLOSED_MAX || r.from + r.length > CLOSED_WITHIN)
      continue;
    const nights = at(r);
    add(
      { kind: "closed" },
      nights,
      price,
      onPlans(nights, (v) => (v.stopSell ? { stopSell: false } : {})),
    );
  }

  // this week, still free, at the full price
  if (!e.rules.handled.has("soon")) {
    const to = (minor: number, floor: number | null) => {
      const cut = step(mul(minor, 10_000 - SOON_CUT_BPS), room.roundTo);
      return floor !== null && cut < floor ? Math.min(floor, minor) : cut;
    };
    const nights = upTo(Math.min(SOON_DAYS + 1, count)).filter((i) => {
      const n = movable("soon", i);
      if (!n || (e.chance(i) ?? 0) >= SELLS_ANYWAY_PCT) return false;
      return to(n.values.rate!, main.floorMinor) < n.values.rate!;
    });
    if (nights.length > 0)
      add(
        {
          kind: "soon",
          cutBps: SOON_CUT_BPS,
          averageMinor: mean(nights, price),
          newMinor: mean(nights, (i) => to(price(i), main.floorMinor)),
        },
        nights,
        (i) => to(price(i), main.floorMinor),
        onPlans(nights, (v, plan) => {
          const rate = v.rate === undefined ? undefined : to(v.rate, plan.floorMinor);
          return rate === undefined || rate >= v.rate! ? {} : repriced(v, rate);
        }),
      );
  }

  // cheaper than the same nights sold for a year ago
  const capped = (minor: number, ceiling: number | null) =>
    ceiling !== null && minor > ceiling ? ceiling : minor;
  const lastYear = (i: number) => step(e.lastYear(i) ?? 0, room.roundTo);
  let low: number[] = [];
  const endOfLow = () => {
    const nights = low;
    low = [];
    if (nights.length < LOW_MIN_NIGHTS) return;
    add(
      {
        kind: "low_price",
        averageMinor: mean(nights, price),
        newMinor: mean(nights, (i) => capped(lastYear(i), main.ceilingMinor)),
        lastYearMinor: mean(nights, (i) => e.lastYear(i)!),
      },
      nights,
      (i) => capped(lastYear(i), main.ceilingMinor) - price(i),
      onPlans(nights, (v, plan, i) => {
        if (v.rate === undefined) return {};
        // another plan keeps its distance from the main one
        const to =
          plan === main
            ? lastYear(i)
            : step(Math.floor((v.rate * lastYear(i)) / price(i)), room.roundTo);
        const rate = capped(to, plan.ceilingMinor);
        return rate > v.rate ? repriced(v, rate) : {};
      }),
    );
  };
  for (let i = LAST_YEAR_FROM; i < count; i++) {
    const n = movable("low_price", i);
    const last = e.lastYear(i);
    if (!n || last === null || n.values.rate! * 10_000 > last * LOW_BPS) continue;
    if (capped(lastYear(i), main.ceilingMinor) <= n.values.rate!) continue;
    // a week without one ends the stretch: June and August are two decisions
    if (low.length > 0 && i - low.at(-1)! > 7) endOfLow();
    low.push(i);
  }
  endOfLow();

  // the last ones left when nearly everything around them is sold
  if (!e.rules.handled.has("busy")) {
    const to = (minor: number, ceiling: number | null) => {
      const up = step(mul(minor, 10_000 + BUSY_RAISE_BPS), room.roundTo);
      return ceiling !== null && up > ceiling ? Math.max(ceiling, minor) : up;
    };
    for (const around of ["city", "property"] as const) {
      const nights = upTo(Math.min(BUSY_WITHIN + 1, count)).filter((i) => {
        const n = i > 0 ? movable("busy", i) : null;
        const crowd = n && e.crowd(i);
        if (!n || crowd?.around !== around || crowd.bookedPct < BUSY_PCT) return false;
        const usually = usualRate(main.nights, i);
        if (usually !== null && n.values.rate! * 10_000 > usually * ALREADY_RAISED_BPS)
          return false;
        return to(n.values.rate!, main.ceilingMinor) > n.values.rate!;
      });
      if (nights.length === 0) continue;
      add(
        {
          kind: "busy",
          bookedPct: Math.min(...nights.map((i) => e.crowd(i)!.bookedPct)),
          around,
          raiseBps: BUSY_RAISE_BPS,
          averageMinor: mean(nights, price),
          newMinor: mean(nights, (i) => to(price(i), main.ceilingMinor)),
        },
        nights,
        (i) => to(price(i), main.ceilingMinor) - price(i),
        onPlans(nights, (v, plan) => {
          const rate = v.rate === undefined ? undefined : to(v.rate, plan.ceilingMinor);
          return rate === undefined || rate <= v.rate! ? {} : repriced(v, rate);
        }),
      );
    }
  }
  return out;
}

const mean = (nights: readonly number[], of: (i: number) => number): number =>
  Math.floor(nights.reduce((n, i) => n + of(i), 0) / nights.length);
const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
const at = (r: Run): number[] => Array.from({ length: r.length }, (_, k) => r.from + k);

/** The middle price of the same weekday in the three weeks before and after. */
function usualRate(nights: ReadonlyArray<PlanNight | null>, i: number): number | null {
  const same = [-3, -2, -1, 1, 2, 3].flatMap((k) => nights[i + k * 7]?.values.rate ?? []);
  if (same.length < 2) return null;
  same.sort((a, b) => a - b);
  return same[Math.floor((same.length - 1) / 2)]!;
}
