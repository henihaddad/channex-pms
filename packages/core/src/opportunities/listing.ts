import { channelKey, OTA_CHANNELS, type ChannelKey } from "../pricing/defaults.js";
import type { PricingRule } from "../pricing/rules.js";
import { byText } from "../shared/sort.js";
import type { Opportunity, OpportunityKind, RoomNights, RuleCover } from "./types.js";

const mul = (minor: number, bps: number): number => Math.floor((minor * bps + 5_000) / 10_000);

// ---- what the price rules already look after ---------------------------------------------------

/**
 * A listing whose price rules handle something gets no second opinion about it: a last minute rule
 * lowers this week's prices, a gap rule accepts the stay that fits (spec 06 §6.5).
 */
export function coveredByRules(rules: readonly PricingRule[], propertyId: string): RuleCover {
  const handled = new Set<OpportunityKind>();
  let gapsUpTo = 0;
  for (const r of rules) {
    if (!r.enabled || (r.propertyIds && !r.propertyIds.includes(propertyId))) continue;
    const c = r.condition;
    const { adjustBps, minStay } = r.action;
    if (c.kind === "gap") gapsUpTo = Math.max(gapsUpTo, c.maxNights);
    if (c.kind === "weekday") handled.add("weekend");
    if (c.kind === "lead_time" && c.maxDays !== null) {
      if (adjustBps < 0) handled.add("soon");
      if (minStay?.op === "downTo") handled.add("late_stay");
    }
    if (c.kind === "occupancy" && c.minPct !== null && adjustBps > 0) handled.add("busy");
  }
  return { handled, gapsUpTo };
}

// ---- weekends ------------------------------------------------------------------------------------

const WEEKEND_AHEAD_POINTS = 15;
const WEEKEND_RAISE_BPS = 1_200;
/** Nights of each kind before a share means anything. */
const WEEKEND_SAMPLE = 20;
const WEEKEND_WITHIN = 90;

/**
 * Weekends that sell well ahead of weekdays at the same price. `sold` is the listing's last half
 * year; the prices are the ones on sale now, over all its room types.
 */
export function weekendOpportunity(
  rooms: readonly RoomNights[],
  sold: { weekend: NightShare; weekday: NightShare },
  isWeekend: (index: number) => boolean,
): Opportunity | null {
  const first = rooms[0];
  const share = (s: NightShare) =>
    s.available < WEEKEND_SAMPLE
      ? null
      : Math.floor((Math.min(s.sold, s.available) * 100) / s.available);
  const weekend = share(sold.weekend);
  const weekday = share(sold.weekday);
  if (!first || weekend === null || weekday === null) return null;
  if (weekend - weekday < WEEKEND_AHEAD_POINTS) return null;
  const price = { weekend: { n: 0, sum: 0 }, weekday: { n: 0, sum: 0 } };
  const nights = new Set<string>();
  let amountMinor = 0;
  for (const room of rooms)
    for (let i = 0; i < room.dates.length && i <= WEEKEND_WITHIN; i++) {
      const v = room.plans[0]?.nights[i]?.values;
      if (v?.rate === undefined) continue;
      const p = price[isWeekend(i) ? "weekend" : "weekday"];
      p.n++;
      p.sum += v.rate;
      const left = room.available[i] ?? 0;
      if (!isWeekend(i) || v.stopSell || left <= 0) continue;
      nights.add(room.dates[i]!);
      amountMinor += mul(v.rate, WEEKEND_RAISE_BPS) * left;
    }
  if (price.weekend.n === 0 || price.weekday.n === 0 || amountMinor === 0) return null;
  // dearer by a twentieth or more is a weekend price already
  if (price.weekend.sum * price.weekday.n * 100 >= price.weekday.sum * price.weekend.n * 105)
    return null;
  return {
    kind: "weekend",
    key: `weekend:${first.propertyId}`,
    propertyId: first.propertyId,
    roomTypeId: null,
    currency: first.currency,
    nights: [...nights].sort(byText),
    amountMinor,
    chancePct: weekend,
    facts: {
      kind: "weekend",
      weekendPct: weekend,
      weekdayPct: weekday,
      raiseBps: WEEKEND_RAISE_BPS,
    },
    changes: [],
  };
}
export interface NightShare {
  sold: number;
  available: number;
}

// ---- a guest who could stay longer ----------------------------------------------------------------

/** One more night, or two, or three: more than that is a new holiday. */
const EXTEND_MAX = 3;
/** Free nights that go on for longer are only worth a message when they are this close. */
const EXTEND_SOON = 4;
const EXTEND_WITHIN = 7;

export interface LeavingStay {
  bookingId: string;
  threadId: string | null;
  roomTypeId: string;
  arrival: string;
  departure: string;
}

/** The nights right after a stay, when they are free and hard to sell to anybody else. */
export function extendOpportunities(
  room: RoomNights,
  leaving: readonly LeavingStay[],
  decided: (bookingId: string) => boolean,
): Opportunity[] {
  const out: Opportunity[] = [];
  const asked = new Set<number>();
  const plan = room.plans[0];
  for (const s of leaving) {
    if (s.roomTypeId !== room.roomTypeId || decided(s.bookingId)) continue;
    const from = room.dates.indexOf(s.departure);
    // one question per free night, however many guests leave that morning
    if (from < 0 || from > EXTEND_WITHIN || asked.has(from)) continue;
    const open = (i: number) => {
      const v = plan?.nights[i]?.values;
      return (room.available[i] ?? 0) > 0 && v?.rate !== undefined && !v.stopSell;
    };
    let length = 0;
    while (length <= EXTEND_MAX && open(from + length)) length++;
    if (length === 0 || (length > EXTEND_MAX && from > EXTEND_SOON)) continue;
    const nights = Array.from({ length: Math.min(length, EXTEND_MAX) }, (_, k) => from + k);
    asked.add(from);
    out.push({
      kind: "extend",
      key: `extend:${s.bookingId}`,
      propertyId: room.propertyId,
      roomTypeId: room.roomTypeId,
      currency: room.currency,
      nights: nights.map((i) => room.dates[i]!),
      amountMinor: nights.reduce((n, i) => n + plan!.nights[i]!.values.rate!, 0),
      chancePct: null,
      facts: {
        kind: "extend",
        bookingId: s.bookingId,
        threadId: s.threadId,
        arrival: s.arrival,
        departure: s.departure,
      },
      changes: [],
    });
  }
  return out;
}

// ---- channels ---------------------------------------------------------------------------------------

export interface ChannelListing {
  propertyId: string;
  currency: string;
  /** Live connections by channel; `works` is false for one that is off or broken. */
  connections: ReadonlyArray<{ id: string; channel: string; works: boolean }>;
  /** Room revenue per channel over `months`, minor units. */
  revenue: ReadonlyArray<{ channel: string; minor: number }>;
}

const otas = (raw: string): ChannelKey | null => {
  const k = channelKey(raw);
  return (OTA_CHANNELS as readonly ChannelKey[]).includes(k) ? k : null;
};

/**
 * Channels that earned money and stopped, and channels most of the other listings earn on. The
 * amount is per month: this listing's own past, or the middle of what the others make there.
 */
export function channelOpportunities(
  listings: readonly ChannelListing[],
  months: number,
): Opportunity[] {
  const out: Opportunity[] = [];
  const monthly = (l: ChannelListing, k: ChannelKey) =>
    Math.floor(
      l.revenue.filter((r) => otas(r.channel) === k).reduce((n, r) => n + r.minor, 0) /
        Math.max(months, 1),
    );
  const connected = (l: ChannelListing, k: ChannelKey) =>
    l.connections.filter((c) => otas(c.channel) === k);
  const base = (l: ChannelListing) => ({
    propertyId: l.propertyId,
    roomTypeId: null,
    currency: l.currency,
    nights: [],
    chancePct: null,
    changes: [],
  });
  for (const channel of OTA_CHANNELS) {
    const working = listings.filter((l) => connected(l, channel).some((c) => c.works));
    for (const l of listings) {
      const mine = connected(l, channel);
      const own = monthly(l, channel);
      if (mine.length > 0) {
        if (!mine.some((c) => c.works) && own > 0)
          out.push({
            ...base(l),
            kind: "channel_off",
            key: `channel_off:${l.propertyId}:${channel}`,
            amountMinor: own,
            facts: { kind: "channel_off", channel, connectionId: mine[0]!.id },
          });
        continue;
      }
      // two listings or more earn there, and at least half of the others do
      const others = working.filter((o) => o.currency === l.currency && monthly(o, channel) > 0);
      if (others.length < 2 || others.length * 2 < listings.length - 1) continue;
      const each = others.map((o) => monthly(o, channel)).sort((a, b) => a - b);
      out.push({
        ...base(l),
        kind: "channel_missing",
        key: `channel_missing:${l.propertyId}:${channel}`,
        amountMinor: each[Math.floor((each.length - 1) / 2)]!,
        facts: { kind: "channel_missing", channel },
      });
    }
  }
  return out;
}
