import type { RateCell, RestrictionValues } from "../inventory/index.js";
import { dayNumber, LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import {
  GROUP_OF,
  OPPORTUNITY_KINDS,
  type OpenRun,
  type Opportunity,
  type OpportunityCard,
  type OpportunityFacts,
  type OpportunityKind,
  type OpportunityLine,
  type PlanNight,
} from "./types.js";
import { byCharacter } from "../shared/text.js";

/** How far ahead blocked and closed nights are looked for. */
export const LOOK_AHEAD_DAYS = 120;
/** A longer run of open nights is not a gap: the minimum stay is a choice there. */
export const MAX_GAP_NIGHTS = 13;
/** Closed for longer than this is a season off, not a slip. */
export const MAX_CLOSED_NIGHTS = 30;
/** The window two listings are compared over. */
export const PACE_DAYS = 30;
/** What the one-click discount for a slow listing takes off. */
export const SLOW_DISCOUNT_BPS = 1_000;

const BEHIND_POINTS_BPS = 2_500;
const MIN_OTHERS = 3;
const MIN_OPEN_TO_ACT = 5;
const CHANNEL_SHARE_BPS = 1_500;
const MIN_CHANNEL_BOOKINGS = 10;

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

const forSale = (n: PlanNight): boolean => n.values.rate !== undefined && !n.values.stopSell;

/**
 * The nights of a run somebody could book under one plan: a night counts when at least one
 * stay that fits inside the run covers it and every rule on the way allows that stay. The
 * rules are those of `checkSellable`, which the tests hold this against.
 */
export function bookableNights(nights: readonly PlanNight[]): Set<string> {
  const out = new Set<string>();
  for (const [a, arrival] of nights.entries()) {
    if (arrival.values.closedToArrival) continue;
    let shortest = Math.max(1, arrival.values.minStay ?? 1, arrival.values.minStayArrival ?? 1);
    let longest = Number.POSITIVE_INFINITY;
    for (let end = a; end < nights.length && forSale(nights[end]!); end++) {
      const { minStayThrough, maxStay, closedToDeparture } = nights[end]!.values;
      const length = end - a + 1;
      shortest = Math.max(shortest, minStayThrough ?? 1);
      longest = Math.min(longest, maxStay || Number.POSITIVE_INFINITY);
      if (length > longest) break;
      if (length >= shortest && !closedToDeparture)
        for (const n of nights.slice(a, end + 1)) out.add(n.date);
    }
  }
  return out;
}

/** Change only what stops a stay of exactly these nights, and leave every other rule alone. */
function letIn(ratePlanId: string, nights: readonly PlanNight[]): RateCell[] {
  const stay = nights.length;
  return nights.flatMap(({ date, values: v }, i) => {
    const values: RestrictionValues = {
      ...((v.minStay ?? 1) > stay ? { minStay: stay } : {}),
      ...((v.minStayArrival ?? 1) > stay ? { minStayArrival: stay } : {}),
      ...((v.minStayThrough ?? 1) > stay ? { minStayThrough: stay } : {}),
      ...(v.maxStay && v.maxStay < stay ? { maxStay: stay } : {}),
      ...(i === 0 && v.closedToArrival ? { closedToArrival: false } : {}),
      ...(i === stay - 1 && v.closedToDeparture ? { closedToDeparture: false } : {}),
    };
    return Object.keys(values).length === 0 ? [] : [{ ratePlanId, date, values }];
  });
}

/** Consecutive numbers together: 3, 4, 7 becomes [3, 4], [7]. */
function stretches(indexes: readonly number[]): number[][] {
  const out: number[][] = [];
  for (const i of indexes) {
    const last = out.at(-1);
    if (last && last.at(-1)! + 1 === i) last.push(i);
    else out.push([i]);
  }
  return out;
}

/** Open nights with a price that no stay can reach, and the change that lets one in. */
function blockedNights(run: OpenRun): Opportunity | null {
  const bookable = run.plans.map((p) => bookableNights(p.nights));
  const asking = (i: number): number[] =>
    run.plans.flatMap((p) => {
      const n = p.nights[i];
      return n && forSale(n) ? [n.values.rate!] : [];
    });
  const calendar = run.plans[0]?.nights ?? [];
  const stuck = calendar.flatMap((n, i) =>
    asking(i).length > 0 && !bookable.some((b) => b.has(n.date)) ? [i] : [],
  );
  if (stuck.length === 0) return null;
  const cells = run.plans.flatMap((p) =>
    // neighbours that are stuck together open together: one stay can take them all
    stretches(stuck.filter((i) => p.nights[i] && forSale(p.nights[i]))).flatMap((part) =>
      letIn(
        p.ratePlanId,
        part.map((i) => p.nights[i]!),
      ),
    ),
  );
  const tooLong = cells.flatMap((c) => {
    if (c.values.minStay === undefined && !c.values.minStayArrival && !c.values.minStayThrough)
      return [];
    const plan = run.plans.find((p) => p.ratePlanId === c.ratePlanId);
    const v = plan?.nights.find((n) => n.date === c.date)?.values;
    return [Math.max(v?.minStay ?? 1, v?.minStayArrival ?? 1, v?.minStayThrough ?? 1)];
  });
  const dates = stuck.map((i) => calendar[i]!.date);
  const from = dates[0]!;
  const to = dates.at(-1)!;
  return make("blocked_nights", run, {
    key: `${run.roomTypeId}:${from}:${to}`,
    valueMinor: sum(stuck.map((i) => Math.min(...asking(i)))),
    value: "asking",
    by: from,
    detail: {
      nights: dates.length,
      from,
      to,
      // 0: the minimum stay is fine, arrivals or departures are closed on the day that counts
      minStay: tooLong.length > 0 ? Math.max(...tooLong) : 0,
    },
    fix: { type: "cells", cells },
    frees: { roomTypeId: run.roomTypeId, dates },
  });
}

function make(
  kind: OpportunityKind,
  at: { propertyId: string; listing: string; currency: string },
  o: Pick<Opportunity, "key" | "valueMinor" | "value" | "detail" | "by" | "fix"> &
    Partial<Pick<Opportunity, "frees">>,
): Opportunity {
  return {
    kind,
    group: GROUP_OF[kind],
    propertyId: at.propertyId,
    listing: at.listing,
    currency: at.currency,
    frees: null,
    ...o,
    key: `${kind}:${o.key}`,
  };
}

const nightsFrom = (from: string, nights: number): string[] => {
  const start = LocalDate.parse(from);
  return Array.from({ length: nights }, (_, i) => start.plusDays(i).toString());
};

/** Listings that sell far fewer of the same nights than the account's others do. */
function behindOthers(f: OpportunityFacts): Opportunity[] {
  const share = (o: { booked: number; open: number }) =>
    (o.booked * 10_000) / Math.max(1, o.booked + o.open);
  const all = f.occupancy.filter((o) => o.booked + o.open >= PACE_DAYS / 2);
  if (all.length <= MIN_OTHERS) return [];
  return all.flatMap((o) => {
    if (o.smartPricing || o.open < MIN_OPEN_TO_ACT || o.openAverageMinor === null) return [];
    const others = all
      .filter((x) => x !== o)
      .map(share)
      .sort((a, b) => a - b);
    const usual = others[Math.floor(others.length / 2)]!;
    const behind = usual - share(o);
    if (behind < BEHIND_POINTS_BPS) return [];
    const total = o.booked + o.open;
    const missing = Math.round((behind * total) / 10_000);
    const until = LocalDate.parse(f.today)
      .plusDays(PACE_DAYS - 1)
      .toString();
    return [
      make("behind_others", o, {
        key: `${o.propertyId}:${f.today.slice(0, 7)}`,
        valueMinor: missing * o.openAverageMinor,
        value: "behind",
        by: f.today,
        detail: {
          booked: o.booked,
          nights: total,
          usual: Math.round((usual * total) / 10_000),
          open: o.open,
          off: SLOW_DISCOUNT_BPS / 100,
        },
        fix: {
          type: "discount",
          ratePlanIds: o.ratePlanIds,
          from: f.today,
          to: until,
          offBps: SLOW_DISCOUNT_BPS,
        },
      }),
    ];
  });
}

/** A channel that brings the account's other listings bookings, and is not on this one. */
function missingChannels(f: OpportunityFacts): Opportunity[] {
  const codes = new Set(
    f.channels
      .flatMap((c) => c.connected)
      .filter((c) => c !== "direct" && c !== "other" && c !== "ical"),
  );
  return f.channels.flatMap((c) => {
    if (c.connected.length === 0) return [];
    const best = [...codes]
      .filter((code) => !c.connected.includes(code))
      .map((code) => {
        const others = f.channels.filter((x) => x !== c && x.connected.includes(code));
        const via = sum(others.map((x) => x.bookings[code] ?? 0));
        const total = sum(others.flatMap((x) => Object.values(x.bookings)));
        return {
          code,
          listings: others.length,
          via,
          share: total === 0 ? 0 : (via * 10_000) / total,
        };
      })
      .filter(
        (x) => x.listings >= 2 && x.via >= MIN_CHANNEL_BOOKINGS && x.share >= CHANNEL_SHARE_BPS,
      )
      .sort((a, b) => b.share - a.share)[0];
    if (!best) return [];
    return [
      make("missing_channel", c, {
        key: `${c.propertyId}:${best.code}`,
        valueMinor: null,
        value: null,
        by: null,
        detail: {
          channel: best.code,
          listings: best.listings,
          share: Math.round(best.share / 100),
        },
        fix: { type: "link", href: `/channels/new?propertyId=${c.propertyId}` },
      }),
    ];
  });
}

/** Every opportunity in the account, the ones worth most and soonest first. */
export function findOpportunities(f: OpportunityFacts): Opportunity[] {
  const out: Opportunity[] = [];
  for (const run of f.runs) {
    const o = blockedNights(run);
    if (o) out.push(o);
  }
  for (const c of f.closed) {
    if (c.nights > MAX_CLOSED_NIGHTS) continue;
    const dates = nightsFrom(c.from, c.nights);
    out.push(
      make("closed_nights", c, {
        key: `${c.roomTypeId}:${c.to}`,
        valueMinor: c.askingMinor,
        value: c.askingMinor === null ? null : "asking",
        by: c.from,
        detail: { nights: c.nights, from: c.from, to: c.to },
        fix: {
          type: "cells",
          cells: c.ratePlanIds.flatMap((ratePlanId) =>
            dates.map((date) => ({ ratePlanId, date, values: { stopSell: false } })),
          ),
        },
        frees: { roomTypeId: c.roomTypeId, dates },
      }),
    );
  }
  for (const s of f.smart) {
    const change =
      s.nowAverageMinor === null || s.rulesAverageMinor === null
        ? null
        : (s.rulesAverageMinor - s.nowAverageMinor) * s.openNights;
    out.push(
      make("smart_prices", s, {
        key: s.ratePlanId,
        valueMinor: change !== null && change > 0 ? change : null,
        value: change !== null && change > 0 ? "increase" : null,
        by: f.today,
        detail: {
          nights: s.nights,
          openNights: s.openNights,
          ...(s.nowAverageMinor === null ? {} : { now: s.nowAverageMinor }),
          ...(s.rulesAverageMinor === null ? {} : { smart: s.rulesAverageMinor }),
        },
        fix: { type: "smart_prices", ratePlanId: s.ratePlanId },
      }),
    );
  }
  out.push(...behindOthers(f));
  // one line per listing: a hotel with nine unpaid arrivals is one job, not nine
  const dues = grouped(f.due, (d) => `${d.propertyId}:${d.currency}`);
  for (const due of dues.values()) {
    const [first] = [...due].sort((a, b) => byCharacter(a.arrival, b.arrival));
    out.push(
      make("balance_due", first!, {
        key: `${first!.bookingId}:${String(due.length)}`,
        valueMinor: sum(due.map((d) => d.dueMinor)),
        value: "due",
        by: first!.arrival,
        detail: { bookings: due.length, arrival: first!.arrival },
        fix: {
          type: "link",
          href:
            due.length === 1
              ? `/reservations/${first!.bookingId}`
              : `/reservations?view=balance_due&propertyId=${first!.propertyId}`,
        },
      }),
    );
  }
  for (const u of f.unpriced)
    out.push(
      make("no_price", u, {
        key: u.roomTypeId,
        valueMinor: null,
        value: null,
        by: u.from,
        detail: { nights: u.nights, from: u.from },
        fix: { type: "link", href: `/properties/${u.propertyId}/pricing` },
      }),
    );
  for (const r of f.reviews)
    out.push(
      make("reviews", r, {
        key: `${r.propertyId}:${String(r.waiting)}:${r.closesOn ?? ""}`,
        valueMinor: null,
        value: null,
        by: r.closesOn,
        detail: {
          waiting: r.waiting,
          lowest: r.lowest,
          ...(r.closesOn ? { closes: r.closesOn } : {}),
        },
        fix: { type: "link", href: `/reviews?property=${r.propertyId}` },
      }),
    );
  out.push(...missingChannels(f));
  for (const g of f.noGuide)
    out.push(
      make("no_guide", g, {
        key: g.propertyId,
        valueMinor: null,
        value: null,
        by: null,
        detail: {},
        fix: { type: "link", href: `/properties/${g.propertyId}/guide` },
      }),
    );
  return rank(out, f.today);
}

/** Money that can still be earned tomorrow night is worth more attention than money in March. */
function urgency(by: string | null, today: number): number {
  if (by === null) return 1;
  const days = dayNumber(by) - today;
  return days <= 7 ? 3 : days <= 14 ? 2 : days <= 45 ? 1.5 : 1;
}

/** What one opportunity weighs in the order: its money in whole units, times how soon it is gone. */
function weight(o: Opportunity, today: number): number {
  if (o.valueMinor === null) return 0;
  return (o.valueMinor / 10 ** Money.exponent(o.currency)) * urgency(o.by, today);
}

/**
 * Money first, larger and sooner on top; then what has no figure, in the order of
 * `OPPORTUNITY_KINDS`. Amounts in different currencies are compared by their figure: the
 * list must have some order, and an exchange rate is not ours to invent.
 */
export function rank(list: readonly Opportunity[], todayIso: string): Opportunity[] {
  const today = dayNumber(todayIso);
  const order = new Map(OPPORTUNITY_KINDS.map((k, i) => [k, i]));
  return [...list].sort(
    (a, b) =>
      weight(b, today) - weight(a, today) ||
      order.get(a.kind)! - order.get(b.kind)! ||
      (a.by ?? "9999").localeCompare(b.by ?? "9999") ||
      a.key.localeCompare(b.key),
  );
}

const soonest = (dates: ReadonlyArray<string | null>): string | null =>
  dates.reduce((a, b) => (a === null || (b !== null && b < a) ? b : a), null);

function grouped<T, K>(list: readonly T[], keyOf: (t: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const t of list) out.set(keyOf(t), [...(out.get(keyOf(t)) ?? []), t]);
  return out;
}

/** The ranked list as cards by kind, each with one line for each listing. */
export function opportunityCards(
  list: readonly Opportunity[],
  todayIso: string,
): OpportunityCard[] {
  const today = dayNumber(todayIso);
  const total = (items: readonly Opportunity[]) => sum(items.map((o) => weight(o, today)));
  const kinds = [...grouped(rank(list, todayIso), (o) => o.kind).entries()];
  return [...kinds]
    .sort(([, a], [, b]) => total(b) - total(a)) // stable: equal ones keep the ranked order
    .map(([kind, items]) => {
      const lines = [
        ...grouped(items, (o) => `${o.propertyId}|${o.listing}|${o.currency}`).values(),
      ]
        .sort((a, b) => total(b) - total(a))
        .map((own): OpportunityLine => {
          const { propertyId, listing, currency } = own[0]!;
          const valued = own.flatMap((o) => o.valueMinor ?? []);
          return {
            propertyId,
            listing,
            currency,
            valueMinor: valued.length > 0 ? sum(valued) : null,
            by: soonest(own.map((o) => o.by)),
            items: [...own].sort((a, b) => (a.by ?? "9999").localeCompare(b.by ?? "9999")),
          };
        });
      const valued = lines.filter((l) => l.valueMinor !== null);
      return {
        kind,
        group: GROUP_OF[kind],
        value: items.find((o) => o.value !== null)?.value ?? null,
        totals: [...grouped(valued, (l) => l.currency)].map(([currency, own]) => ({
          currency,
          valueMinor: sum(own.map((l) => l.valueMinor ?? 0)),
        })),
        by: soonest(lines.map((l) => l.by)),
        fixable: items.every((o) => o.fix.type !== "link"),
        lines,
      };
    });
}

/**
 * A discount on the nights that are still open, in whole units of the currency. A night that
 * would fall below the property's floor keeps its price: the floor is there for slow weeks.
 */
export function discountCells(
  cells: readonly RateCell[],
  offBps: number,
  currency: string,
  floorMinor: number | null = null,
): { cells: RateCell[]; kept: number } {
  const unit = 10 ** Money.exponent(currency);
  const cut = (minor: number): number =>
    Money.of(minor, currency).multiply(10_000 - offBps, 10_000 * unit, "half-up").minor * unit;
  const out = cells.flatMap(({ ratePlanId, date, values }) => {
    if (values.rate === undefined) return [];
    const rate = cut(values.rate);
    if (rate <= 0 || rate >= values.rate || (floorMinor !== null && rate < floorMinor)) return [];
    const rates = values.rates
      ? Object.fromEntries(Object.entries(values.rates).map(([n, minor]) => [n, cut(minor)]))
      : undefined;
    return [{ ratePlanId, date, values: { rate, ...(rates ? { rates } : {}) } }];
  });
  return { cells: out, kept: cells.length - out.length };
}
