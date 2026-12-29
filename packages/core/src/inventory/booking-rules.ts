import { Temporal } from "temporal-polyfill";
import { LocalDate } from "../shared/local-date.js";
import { computeAvailable } from "./ari.js";

/**
 * What a host allows at one place (spec 06 §6.4): how late and how far ahead a guest may book,
 * the nights that stay free between two stays, and the rooms kept for the host's own guests.
 * They limit what guests are offered; the host can still book any free room.
 */
export interface BookingRules {
  /** Whole days between booking and arrival; 0 is the same day. */
  noticeDays: number;
  /** The hour at the place from which today no longer counts (18 = until 18:00); null is midnight. */
  noticeUntil: number | null;
  /** How many months ahead a night can be booked; null is as far as the calendar goes. */
  windowMonths: number | null;
  /** Nights that stay free between two stays, for cleaning or a day of rest. */
  gapNights: number;
  /** Rooms of each type that no channel gets; a type always leaves at least one to them. */
  keepRooms: number;
  /** This many days before the night the channels get those rooms too, 0 on the day itself; null is never. */
  releaseDays: number | null;
}

export const NO_BOOKING_RULES: BookingRules = {
  noticeDays: 0,
  noticeUntil: null,
  windowMonths: null,
  gapNights: 0,
  keepRooms: 0,
  releaseDays: null,
};

/** The most a rule may ask for, here, in the forms and in the database. */
export const BOOKING_RULE_LIMITS = {
  noticeDays: 90,
  windowMonths: 24,
  gapNights: 7,
  keepRooms: 50,
  releaseDays: 365,
} as const;

export const hasBookingRules = (r: BookingRules): boolean =>
  r.noticeDays > 0 ||
  r.noticeUntil !== null ||
  r.windowMonths !== null ||
  r.gapNights > 0 ||
  r.keepRooms > 0;

/** The days the rules draw their lines on, as they are today. */
export interface OpenNights {
  today: string;
  /** The first night a guest may still book. */
  first: string;
  /** The last one, when there is a limit. */
  last: string | null;
  /** From this night on the kept rooms are kept from the channels; null when none are. */
  keepFrom: string | null;
}

/** The day and the hour on the clock at the place. */
export function hourAt(nowMs: number, timeZone: string): { today: string; hour: number } {
  const at = Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(timeZone);
  return { today: at.toPlainDate().toString(), hour: at.hour };
}

/** `now` is the day and the hour at the place, never on the server. */
export function openNights(rules: BookingRules, now: { today: string; hour: number }): OpenNights {
  const today = LocalDate.parse(now.today);
  const over = rules.noticeUntil !== null && now.hour >= rules.noticeUntil ? 1 : 0;
  return {
    today: now.today,
    first: today.plusDays(rules.noticeDays + over).toString(),
    last: rules.windowMonths === null ? null : today.plusMonths(rules.windowMonths).toString(),
    keepFrom:
      rules.keepRooms === 0
        ? null
        : today.plusDays(rules.releaseDays === null ? 0 : rules.releaseDays + 1).toString(),
  };
}

/** The first day on which a night `months` ahead can be booked. */
export function opensOn(night: string, months: number): string {
  let day = LocalDate.parse(night).plusMonths(-months);
  // 28 February + 1 month is 28 March: the 31st opens on the 1st of March
  while (day.plusMonths(months).toString() < night) day = day.plusDays(1);
  return day.toString();
}

export type RulesRefusal = { why: "too_late" } | { why: "too_far"; opensOn: string };

/** Whether a stay is asked for too late or too far ahead, whatever else is free (spec 10 BE-17). */
export function refusedByRules(
  rules: BookingRules,
  open: OpenNights,
  stay: { arrivalDate: string; departureDate: string },
): RulesRefusal | null {
  if (stay.arrivalDate < open.first) return { why: "too_late" };
  const lastNight = LocalDate.parse(stay.departureDate).minusDays(1).toString();
  return rules.windowMonths !== null && open.last !== null && lastNight > open.last
    ? { why: "too_far", opensOn: opensOn(lastNight, rules.windowMonths) }
    : null;
}

/** The nights whose answer changed because time went by, as inclusive ranges. */
export function nightsMoved(
  before: OpenNights | null,
  now: OpenNights,
  end: string,
): Array<{ from: string; to: string }> {
  if (before === null) return now.today <= end ? [{ from: now.today, to: end }] : [];
  const between = (a: string | null, b: string | null, inclusive: "start" | "end") => {
    if (a === b) return [];
    // a limit that was not there before, or is gone: everything from the other one on
    const low = a === null ? b! : b === null ? a : a < b ? a : b;
    const high = a === null || b === null ? null : a < b ? b : a;
    const from = inclusive === "start" ? low : LocalDate.parse(low).plusDays(1).toString();
    const to =
      high === null
        ? end
        : inclusive === "start"
          ? LocalDate.parse(high).minusDays(1).toString()
          : high;
    return [{ from: from < now.today ? now.today : from, to: to > end ? end : to }];
  };
  return [
    ...between(before.first, now.first, "start"),
    ...between(before.last, now.last, "end"),
    ...between(before.keepFrom, now.keepFrom, "start"),
  ].filter((r) => r.from <= r.to);
}

/** Who and what uses the rooms of one type. Half-open dates, as everywhere. */
export interface RoomUse {
  rooms: number;
  /** One entry per booked room, or per hold (which may be for several). */
  stays: ReadonlyArray<{
    nights: readonly string[];
    unitId: string | null;
    rooms?: number;
    soft?: boolean;
  }>;
  /** Closed by the host: repairs, the owner's own stay. Without the rooms counted below. */
  blocks: ReadonlyArray<{ from: string; to: string; unitId: string | null; soft?: boolean }>;
  /** Rooms out of order until further notice. */
  outOfOrder: number;
}
// `soft`: another site keeps these nights closed and does not say why (spec 06 §6.7a). It may well
// be because of what is counted here already, so it takes a room as long as one is left and is
// never one too many.

/** Why a free room is not offered to guests. */
export type KeptWhy = "notice" | "window" | "preparation";

export interface NightOnOffer {
  date: string;
  /** Rooms nobody is in and nothing closes: what the host can still sell by hand. */
  available: number;
  /** Stays more than there are rooms; the caller raises the alarm. */
  overbookedBy: number;
  /** Rooms the rules take off sale everywhere, for guests; `available − kept` is what is offered. */
  kept: number;
  why: KeptWhy | null;
  /** Rooms offered on the host's own site only, on top of `kept`. */
  keptDirect: number;
}

/**
 * The nights of one room type: free, and offered (INV-2, spec 06 §6.4).
 *
 * Preparation is exact for a type with several rooms, too. A stay takes its room for its nights
 * and the `gap` nights after them; one more stay of night t would take t to t + gap. It fits when
 * on none of those nights every room is taken, because stays that are never more than the rooms
 * can always be spread over them. The host's own blocks keep their own nights only: a flat can be
 * cleaned while it is closed for a repair. What is soft takes what the others leave.
 */
export function nightsOnOffer(
  use: RoomUse,
  rules: BookingRules,
  open: OpenNights,
  from: string,
  to: string,
): NightOnOffer[] {
  const gap = rules.gapNights;
  const start = LocalDate.parse(from).minusDays(gap);
  const count = start.daysUntil(LocalDate.parse(to)) + 1 + gap;
  if (count <= 2 * gap) return [];
  const dates = Array.from({ length: count }, (_, i) => start.plusDays(i).toString());
  const index = new Map(dates.map((d, i) => [d, i]));

  const shut = new Array<number>(count).fill(use.outOfOrder);
  const shutSoftly = new Array<number>(count).fill(0);
  const shutRooms = new Map<string, Set<number>>();
  for (const b of use.blocks) {
    const into = b.soft ? shutSoftly : shut;
    const nights = b.unitId === null ? new Set<number>() : setIn(shutRooms, b.unitId);
    // a room closed for two reasons is still one room
    for (let i = 0; i < count; i++)
      if (dates[i]! >= b.from && dates[i]! < b.to && !nights.has(i)) {
        into[i]! += 1;
        nights.add(i);
      }
  }

  /** Rooms slept in, and rooms slept in or being prepared: the second never counts a room twice. */
  const asleep = new Array<number>(count).fill(0);
  const perhapsAsleep = new Array<number>(count).fill(0);
  const tied = new Array<number>(count).fill(0);
  const tiedRooms = new Map<string, Set<number>>();
  for (const s of use.stays) {
    const rooms = s.rooms ?? 1;
    const closed = s.unitId === null ? undefined : shutRooms.get(s.unitId);
    const mine = s.unitId === null ? new Set<number>() : setIn(tiedRooms, s.unitId);
    const had = new Set(mine);
    for (const night of s.nights) {
      const i = index.get(night);
      if (i === undefined) continue;
      (s.soft ? perhapsAsleep : asleep)[i]! += rooms;
      for (let k = i; k <= i + gap && k < count; k++) if (k === i || !closed?.has(k)) mine.add(k);
    }
    for (const i of mine) if (!had.has(i)) tied[i]! += rooms;
  }

  // what is soft closes rooms as far as they are there
  for (let i = 0; i < count; i++) {
    const left = Math.max(0, use.rooms - asleep[i]! - shut[i]!);
    const closed = Math.min(shutSoftly[i]!, left);
    shut[i]! += closed;
    asleep[i]! += Math.min(perhapsAsleep[i]!, left - closed);
  }

  const out: NightOnOffer[] = [];
  for (let i = gap; i < count - gap; i++) {
    const date = dates[i]!;
    const night: NightOnOffer = {
      date,
      ...computeAvailable({
        countOfRooms: use.rooms,
        booked: asleep[i]!,
        outOfOrder: 0,
        blocks: shut[i]!,
        keepBack: 0,
      }),
      kept: 0,
      why: null,
      keptDirect: 0,
    };
    out.push(night);
    if (date < open.today) continue;
    if (date < open.first || (open.last !== null && date > open.last)) {
      // every room, not only the free ones: a cancellation tonight must not open the night
      night.kept = use.rooms;
      night.why = date < open.first ? "notice" : "window";
      continue;
    }
    if (gap > 0 && night.available > 0) {
      let fits = night.available;
      for (let u = i; u <= i + gap; u++)
        fits = Math.min(fits, use.rooms - Math.min(shut[i]!, shut[u]!) - tied[u]!);
      night.kept = night.available - Math.max(0, fits);
      if (night.kept > 0) night.why = "preparation";
    }
    if (open.keepFrom !== null && date >= open.keepFrom)
      night.keptDirect = Math.max(0, Math.min(rules.keepRooms, use.rooms - 1));
  }
  return out;
}

function setIn(map: Map<string, Set<number>>, key: string): Set<number> {
  const set = map.get(key) ?? new Set<number>();
  map.set(key, set);
  return set;
}

/** What a guest can book on the host's own site. */
export const openDirect = (n: Pick<NightOnOffer, "available" | "kept">): number =>
  Math.max(0, n.available - n.kept);
/** What the channels are told. */
export const openOnChannels = (
  n: Pick<NightOnOffer, "available" | "kept" | "keptDirect">,
): number => Math.max(0, n.available - n.kept - n.keptDirect);
