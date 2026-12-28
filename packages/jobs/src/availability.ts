import {
  hourAt,
  LocalDate,
  nightsMoved,
  nightsOnOffer,
  NO_BOOKING_RULES,
  openDirect,
  openNights,
  openOnChannels,
  type BookingRules,
  type Clock,
  type Id,
  type KeptWhy,
  type NightOnOffer,
  type OpenNights,
  byText,
} from "@pms/core";
import {
  asSystem,
  DrizzleAriStore,
  DrizzleBookingRulesRepository,
  DrizzleRoomsRepository,
  enqueueOutbox,
  placesWithRules,
  roomUse,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { queueAriPush } from "./ari-events.js";

const plus = (iso: string, days: number): string => LocalDate.parse(iso).plusDays(days).toString();
const latest = (a: string, b: string): string => (a > b ? a : b);

interface Count {
  propertyId: string;
  roomTypeId: string;
  from: string;
  to: string;
  nowMs: number;
}

/** The nights of a room type as they stand, under the given rules; nothing is written. */
async function count(
  tx: Tx,
  q: Count,
  rules: BookingRules,
  open: OpenNights,
  without: ReadonlySet<string> = new Set(),
): Promise<NightOnOffer[]> {
  const use = await roomUse(tx, {
    propertyId: q.propertyId,
    roomTypeId: q.roomTypeId,
    // a stay ends in the preparation of the night before it, and starts in the one after
    from: plus(q.from, -rules.gapNights),
    to: plus(q.to, rules.gapNights),
    nowIso: new Date(q.nowMs).toISOString(),
  });
  if (!use) return [];
  return nightsOnOffer(
    { ...use, stays: use.stays.filter((s) => !s.bookingRoomId || !without.has(s.bookingRoomId)) },
    rules,
    open,
    q.from,
    q.to,
  );
}

/**
 * INV-2 in one place: available = count − booked − out of order − blocks − holds, and beside it
 * what the booking rules keep from guests (spec 06 §6.4). Used by everything that changes a room's
 * use: bookings, holds, blocks, rooms out of order, a changed number of rooms.
 *
 * The nights asked for (`touched`, or all of `dateFrom`…`dateTo`) are written and sent in any case;
 * the preparation nights around them only when they come out differently. Two transactions that
 * change the same place wait for each other here, so neither writes a count without the other's.
 */
export async function recomputeAvailability(
  tx: Tx,
  orgId: string,
  propertyId: string,
  roomTypeId: string,
  dateFrom: string,
  dateTo: string,
  nowMs: number,
  source: string,
  touched?: ReadonlySet<string>,
): Promise<{ cells: number; overbooked: number; nights: NightOnOffer[] }> {
  await new DrizzleRoomsRepository(tx).lockProperty(propertyId);
  const place = await new DrizzleBookingRulesRepository(tx, orgId).forPlace(propertyId);
  const none = { cells: 0, overbooked: 0, nights: [] };
  if (!place) return none;
  const open = openNights(place.rules, hourAt(nowMs, place.timezone));
  const all = await count(
    tx,
    {
      propertyId,
      roomTypeId,
      from: plus(dateFrom, -place.rules.gapNights),
      to: plus(dateTo, place.rules.gapNights),
      nowMs,
    },
    place.rules,
    open,
  );
  if (all.length === 0) return none;
  const asked = (n: NightOnOffer) =>
    touched ? touched.has(n.date) : n.date >= dateFrom && n.date <= dateTo;
  const nights = all.filter(asked);
  const store = new DrizzleAriStore(tx);
  await store.setNights(propertyId, orgId, roomTypeId, nights, source);
  if (all.length > nights.length)
    await store.setNights(
      propertyId,
      orgId,
      roomTypeId,
      all.filter((n) => !asked(n)),
      source,
      {
        onlyChanged: true,
      },
    );
  if (nights.length > 0) await queueAriPush(tx, orgId, propertyId, nowMs, source);
  return {
    cells: nights.length,
    overbooked: nights.filter((n) => n.overbookedBy > 0).length,
    nights,
  };
}

/**
 * The night (or nights) after a stay, for the people already in it: whether the room is still
 * free when their own stay is left out. How late and how far ahead strangers may book is not
 * their question; the nights kept free before the next guest are.
 */
export async function freeForGuest(
  tx: Tx,
  orgId: string,
  q: Count,
  bookingRoomIds: ReadonlySet<string>,
): Promise<NightOnOffer[]> {
  const place = await new DrizzleBookingRulesRepository(tx, orgId).forPlace(q.propertyId);
  if (!place) return [];
  const rules = { ...NO_BOOKING_RULES, gapNights: place.rules.gapNights };
  return count(tx, q, rules, openNights(rules, hourAt(q.nowMs, place.timezone)), bookingRoomIds);
}

// ---- rules (spec 06 §6.4) -----------------------------------------------------------------------

/** One of the next nights under the new rules, all room types of the place together. */
export interface SoonNight {
  date: string;
  /** Rooms nobody is in. */
  free: number;
  /** Rooms a guest can book, on the host's own site or a channel; fewer on the channels alone. */
  open: number;
  channels: number;
  /** Why none is offered although one is free. */
  why: KeptWhy | null;
  /** Offered differently than under the rules in force. */
  moved: boolean;
}

/** What a set of rules does to the calendar as it is now, before it is saved. */
export interface RulesEffect {
  /** First and last night a guest can book right now; `last` is the end of the calendar without a limit. */
  first: string;
  last: string | null;
  /** Free room nights that would no longer be offered, by reason. */
  closes: { notice: number; window: number; preparation: number };
  /** What the nights kept for preparation are priced at together, in minor units. */
  preparationMinor: number;
  /** Room nights offered to guests again. */
  opens: number;
  /** Room nights that would leave the channels and stay on the host's own site. */
  direct: number;
  /** The coming nights, from today: the picture beside the figures. */
  soon: SoonNight[];
}
/** Six weeks, whichever day of the week it is today. */
const SOON_NIGHTS = 42;

export async function rulesEffect(
  tx: Tx,
  orgId: string,
  propertyId: string,
  next: BookingRules,
  nowMs: number,
): Promise<RulesEffect | null> {
  const repo = new DrizzleBookingRulesRepository(tx, orgId);
  const place = await repo.forPlace(propertyId);
  if (!place) return null;
  const now = hourAt(nowMs, place.timezone);
  const types = await repo.roomTypes(propertyId);
  const horizon = types.reduce<string | null>(
    (end, t) => (t.horizonEnd && (end === null || t.horizonEnd > end) ? t.horizonEnd : end),
    null,
  );
  const open = openNights(next, now);
  const before = openNights(place.rules, now);
  const effect: RulesEffect = {
    first: open.first,
    last:
      open.last !== null && horizon !== null && open.last > horizon
        ? horizon
        : (open.last ?? horizon),
    closes: { notice: 0, window: 0, preparation: 0 },
    preparationMinor: 0,
    opens: 0,
    direct: 0,
    soon: [],
  };
  if (horizon === null || horizon < now.today) return effect;
  const prices = await repo.prices(propertyId, now.today, horizon);
  const soon = new Map<string, SoonNight>();
  for (const type of types) {
    if (!type.horizonEnd || type.horizonEnd < now.today) continue;
    const q = { propertyId, roomTypeId: type.id, from: now.today, to: type.horizonEnd, nowMs };
    const was = await count(tx, q, place.rules, before);
    const will = await count(tx, q, next, open);
    for (const [i, night] of will.entries()) {
      const old = was[i]!;
      const less = openDirect(old) - openDirect(night);
      if (i < SOON_NIGHTS) {
        const at = soon.get(night.date) ?? {
          date: night.date,
          free: 0,
          open: 0,
          channels: 0,
          why: null,
          moved: false,
        };
        at.free += night.available;
        at.open += openDirect(night);
        at.channels += openOnChannels(night);
        if (night.available > 0 && openDirect(night) === 0) at.why ??= night.why;
        at.moved ||= less !== 0 || openOnChannels(old) !== openOnChannels(night);
        soon.set(night.date, at);
      }
      if (less > 0 && night.why) {
        effect.closes[night.why] += less;
        if (night.why === "preparation")
          effect.preparationMinor += less * (prices.get(`${type.id}|${night.date}`) ?? 0);
      } else if (less < 0) effect.opens -= less;
      const kept = (n: NightOnOffer) => openDirect(n) - openOnChannels(n);
      effect.direct += Math.max(0, kept(night) - kept(old));
    }
  }
  effect.soon = [...soon.values()]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((n) => (n.open > 0 ? { ...n, why: null } : n));
  return effect;
}

/** So many calendars are counted while the host waits; the worker does the rest at once. */
const COUNT_NOW = 12;

/** Rules for one or many places, in force right away; says what each had, so a save can be undone. */
export async function saveBookingRules(
  tx: Tx,
  orgId: string,
  changes: ReadonlyArray<{ propertyId: string; rules: BookingRules }>,
  nowMs: number,
  by: string,
): Promise<Array<{ propertyId: string; rules: BookingRules }>> {
  const repo = new DrizzleBookingRulesRepository(tx, orgId);
  const before: Array<{ propertyId: string; rules: BookingRules }> = [];
  // always in one order: two saves of the same places then wait for each other, never both ways
  const sorted = [...changes].sort((a, b) => (a.propertyId < b.propertyId ? -1 : 1));
  for (const [i, { propertyId, rules }] of sorted.entries()) {
    await new DrizzleRoomsRepository(tx).lockProperty(propertyId);
    const had = await repo.forPlace(propertyId);
    if (!had) continue;
    before.push({ propertyId, rules: had.rules });
    await repo.save(propertyId, rules, by);
    if (i < COUNT_NOW) await recountNights(tx, orgId, propertyId, nowMs, "booking_rules");
  }
  if (sorted.length > COUNT_NOW)
    await enqueueOutbox(tx, {
      type: "booking_rules.saved",
      orgId: orgId as Id,
      aggregate: { kind: "organization", id: orgId as Id },
      payload: {},
      occurredAt: new Date(nowMs).toISOString(),
      dedupeKey: `booking_rules.saved:${orgId}:${String(nowMs)}`,
    });
  return before;
}

/** Count a place's nights again under its rules, from today to the end of its calendar. */
export async function recountNights(
  tx: Tx,
  orgId: string,
  propertyId: string,
  nowMs: number,
  source: string,
  range?: { from: string; to?: string },
): Promise<void> {
  await new DrizzleRoomsRepository(tx).lockProperty(propertyId);
  const repo = new DrizzleBookingRulesRepository(tx, orgId);
  const place = await repo.forPlace(propertyId);
  if (!place) return;
  const now = hourAt(nowMs, place.timezone);
  const open = openNights(place.rules, now);
  const store = new DrizzleAriStore(tx);
  for (const type of await repo.roomTypes(propertyId)) {
    const from = latest(now.today, range?.from ?? now.today);
    const to = range?.to ?? type.horizonEnd;
    if (!to || to < from) continue;
    const q = { propertyId, roomTypeId: type.id, from, to, nowMs };
    await store.setNights(
      propertyId,
      orgId,
      type.id,
      await count(tx, q, place.rules, open),
      source,
      {
        onlyChanged: true,
      },
    );
  }
  if (!range) await repo.markApplied(propertyId, open);
  await queueAriPush(tx, orgId, propertyId, nowMs, source);
}

const moved = (a: OpenNights | null, b: OpenNights): boolean =>
  a === null || a.first !== b.first || a.last !== b.last || a.keepFrom !== b.keepFrom;

/**
 * The clock moves the rules: each day (or at the hour the host chose) one night closes at the
 * front, one opens at the far end, and kept rooms go to the channels. Every place's own hour
 * decides; most rounds find nothing to do.
 */
export async function moveBookingRules(deps: {
  db: Db;
  clock: Clock;
  log: Logger;
}): Promise<{ places: number }> {
  const nowMs = deps.clock.now().epochMilliseconds;
  let places = 0;
  for (const p of await withoutTenant(deps.db, placesWithRules)) {
    if (!moved(p.applied, openNights(p.rules, hourAt(nowMs, p.timezone)))) continue;
    try {
      await asSystem(deps.db, p.orgId, async (tx) => {
        await new DrizzleRoomsRepository(tx).lockProperty(p.propertyId);
        const repo = new DrizzleBookingRulesRepository(tx, p.orgId);
        // read again under the lock: somebody may have saved other rules meanwhile
        const place = await repo.forPlace(p.propertyId);
        if (!place) return;
        const open = openNights(place.rules, hourAt(nowMs, place.timezone));
        if (!moved(place.applied, open)) return;
        const ends = (await repo.roomTypes(p.propertyId))
          .flatMap((t) => t.horizonEnd ?? [])
          .sort(byText);
        for (const range of nightsMoved(place.applied, open, ends.at(-1) ?? open.today))
          await recountNights(tx, p.orgId, p.propertyId, nowMs, "booking_rules", range);
        await repo.markApplied(p.propertyId, open);
      });
      places++;
    } catch (e) {
      // one place's trouble must not keep the others from moving on
      deps.log.error(
        { propertyId: p.propertyId, err: e instanceof Error ? e.message : String(e) },
        "booking_rules.failed",
      );
    }
  }
  if (places > 0) deps.log.info({ places }, "booking_rules.moved");
  return { places };
}
