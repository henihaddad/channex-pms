import {
  byText,
  hourAt,
  LocalDate,
  nightsMoved,
  NO_BOOKING_RULES,
  openDirect,
  openNights,
  openOnChannels,
  sharedNights,
  takenBy,
  type BookingRules,
  type Clock,
  type Id,
  type KeptWhy,
  type NightOnOffer,
  type OpenNights,
  type SharedNight,
} from "@pms/core";
import {
  asSystem,
  DrizzleAriStore,
  DrizzleBookingRulesRepository,
  enqueueOutbox,
  lastNightOf,
  loadFamily,
  loadSharing,
  lockInventory,
  lockPlaces,
  placesWithRules,
  roomUse,
  stoppedNights,
  withoutTenant,
  type Db,
  type InventoryFamily,
  type StayBy,
  type Tx,
  type UseOfType,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { queueAriPush } from "./ari-events.js";
import { judgeCalendars } from "./calendar-judge.js";
import { watchDoubleBookings } from "./double-bookings.js";

const plus = (iso: string, days: number): string => LocalDate.parse(iso).plusDays(days).toString();
const latest = (a: string, b: string): string => (a > b ? a : b);

/** Nights from the first to the last, both included. */
interface Range {
  from: string;
  to: string;
}
interface Count extends Range {
  roomTypeId: string;
  nowMs: number;
}

/** What is not counted: a stay asks whether a place is free without itself, or without a block. */
export interface Without {
  bookingRoomIds?: Iterable<string>;
  blockId?: string | null;
  /** What a linked calendar brought (spec 06 §6.7a). */
  linkId?: string | null;
  /** Rooms kept for guests who are still at the checkout. */
  holds?: boolean;
}

export interface AvailabilityResult {
  /** Nights written. */
  cells: number;
  overbooked: number;
  /** The nights sold beyond what exists, for the log and the alert. */
  overbookings: Array<{ roomTypeId: string; date: string; by: number }>;
}
const nothing = (): AvailabilityResult => ({ cells: 0, overbooked: 0, overbookings: [] });

/** What uses the rooms of a family on these nights and on the `gap` nights around them. */
async function useOf(
  tx: Tx,
  family: InventoryFamily,
  nights: Range,
  gap: number,
  nowMs: number,
  without: Without = {},
): Promise<ReadonlyMap<string, UseOfType>> {
  const use = await roomUse(tx, {
    roomTypeIds: family.members.map((m) => m.id),
    // a stay ends in the preparation of the night before it, and starts in the one after
    from: plus(nights.from, -gap),
    to: plus(nights.to, gap),
    nowIso: new Date(nowMs).toISOString(),
  });
  const left = new Set(without.bookingRoomIds);
  const counts = (by: StayBy): boolean =>
    by.kind === "room"
      ? !left.has(by.bookingRoomId)
      : by.kind === "hold"
        ? !without.holds
        : by.linkId !== without.linkId;
  for (const u of use.values()) {
    u.stays = u.stays.filter((s) => counts(s.by));
    u.blocks = u.blocks.filter(
      (b) => b.id !== without.blockId && (b.linkId === null || b.linkId !== without.linkId),
    );
  }
  return use;
}

/** The nights of a room type as they stand, under the given rules; nothing is written. */
async function count(
  tx: Tx,
  q: Count,
  rules: BookingRules,
  open: OpenNights,
  without?: Without,
): Promise<SharedNight[]> {
  const family = await loadFamily(tx, q.roomTypeId);
  if (family.members.find((m) => m.id === q.roomTypeId)?.archived ?? true) return [];
  const use = await useOf(tx, family, q, rules.gapNights, q.nowMs, without);
  return sharedNights({
    id: q.roomTypeId,
    use,
    parts: family.parts,
    rules,
    open,
    from: q.from,
    to: q.to,
  });
}

/** The rules of a place and the lines they draw today, read once however often they are asked for. */
function rulesAt(tx: Tx, orgId: string, nowMs: number) {
  const repo = new DrizzleBookingRulesRepository(tx, orgId);
  const known = new Map<string, { rules: BookingRules; open: OpenNights } | null>();
  return async (propertyId: string) => {
    if (!known.has(propertyId)) {
      const place = await repo.forPlace(propertyId);
      known.set(
        propertyId,
        place && {
          rules: place.rules,
          open: openNights(place.rules, hourAt(nowMs, place.timezone)),
        },
      );
    }
    return known.get(propertyId) ?? null;
  };
}

/** Counts families and writes what came out. The places are locked by whoever starts it. */
class Counting {
  readonly result = nothing();
  /** Places with something to send to their channels. */
  readonly push = new Set<string>();
  private readonly rules: ReturnType<typeof rulesAt>;
  private readonly store: DrizzleAriStore;

  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly nowMs: number,
    private readonly source: string,
  ) {
    this.rules = rulesAt(tx, orgId, nowMs);
    this.store = new DrizzleAriStore(tx);
  }

  /**
   * The nights of everything that shares rooms. First what the calendars of other sites say about
   * them is held against what is here now (spec 06 §6.7a): that can close or open nights as well.
   */
  async family(
    family: InventoryFamily,
    range: Range,
    asked?: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<void> {
    const moved = await judgeCalendars(
      this.tx,
      this.orgId,
      { roomTypeIds: family.members.map((m) => m.id), ...range, nowMs: this.nowMs },
      (link, nights) =>
        closedForSite(this.tx, this.orgId, {
          ...link,
          linkId: link.id,
          ...nights,
          nowMs: this.nowMs,
        }),
    );
    for (const run of moved.length > 0 ? dateRuns([...nightsBetween(range), ...moved]) : [range])
      await this.count(family, run, asked);
  }

  /**
   * INV-2 for everything that shares rooms, each type under the rules of its own place. The nights
   * in `asked`, by type, are written and sent in any case. The nights around them, which are only
   * prepared differently, and the other types of the family are written where they come out
   * differently.
   */
  private async count(
    family: InventoryFamily,
    range: Range,
    asked: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  ): Promise<void> {
    const places = new Map<string, NonNullable<Awaited<ReturnType<typeof this.rules>>>>();
    for (const { propertyId } of family.members) {
      const place = await this.rules(propertyId);
      if (place) places.set(propertyId, place);
    }
    // the nights around the range are counted too, and look at the nights around themselves
    const gap = Math.max(0, ...[...places.values()].map((p) => p.rules.gapNights));
    const use = await useOf(this.tx, family, range, 2 * gap, this.nowMs);
    for (const type of family.members) {
      const place = places.get(type.propertyId);
      if (!place) continue;
      const nights = sharedNights({
        id: type.id,
        use,
        parts: family.parts,
        ...place,
        from: plus(range.from, -place.rules.gapNights),
        to: plus(range.to, place.rules.gapNights),
      });
      for (const n of nights)
        if (n.overbookedBy > 0 && n.date >= range.from && n.date <= range.to)
          this.result.overbookings.push({ roomTypeId: type.id, date: n.date, by: n.overbookedBy });
      if (type.archived) continue;
      const mine = asked.get(type.id);
      const written =
        (await this.write(
          type,
          nights.filter((n) => mine?.has(n.date)),
          false,
        )) +
        (await this.write(
          type,
          nights.filter((n) => !mine?.has(n.date)),
          true,
        ));
      if (written > 0) this.push.add(type.propertyId);
      this.result.cells += written;
    }
  }

  private async write(
    type: { id: string; propertyId: string },
    nights: readonly SharedNight[],
    onlyChanged: boolean,
  ): Promise<number> {
    if (nights.length === 0) return 0;
    return this.store.setNights(type.propertyId, this.orgId, type.id, nights, this.source, {
      onlyChanged,
    });
  }

  /** What changed goes to the channels, and a night sold twice to the host (spec 06 §6.2b). */
  async done(): Promise<AvailabilityResult> {
    this.result.overbooked = this.result.overbookings.length;
    for (const propertyId of this.push)
      await queueAriPush(this.tx, this.orgId, propertyId, this.nowMs, this.source);
    await watchDoubleBookings(this.tx, this.orgId, this.nowMs, this.result.overbooked > 0);
    return this.result;
  }
}

/**
 * INV-2 in one place: available = count − booked − out of order − blocks − holds, and beside it
 * what the booking rules keep from guests (spec 06 §6.4). Used by everything that changes a room's
 * use: bookings, holds, blocks, rooms out of order, a changed number of rooms. Whatever shares
 * rooms with the type is counted with it (§6.2a), and a night sold twice is raised here too,
 * whoever caused it (§6.2b).
 *
 * The nights asked for are written and sent in any case, everything else only when it comes out
 * differently. Two transactions that change the same rooms wait for each other here, so neither
 * writes a count without the other's.
 */
export async function recomputeAvailability(
  tx: Tx,
  orgId: string,
  roomTypeId: string,
  dateFrom: string,
  dateTo: string,
  nowMs: number,
  source: string,
): Promise<AvailabilityResult> {
  const touched = nightsBetween({ from: dateFrom, to: dateTo }).map((date) => ({
    roomTypeId,
    date,
  }));
  return recomputeNights(tx, orgId, touched, nowMs, source);
}

/**
 * The same for nights of several types, as a booking that changed leaves them. All their places are
 * taken at once, so two changes that touch the same types never wait for each other both ways.
 */
export async function recomputeNights(
  tx: Tx,
  orgId: string,
  touched: ReadonlyArray<{ roomTypeId: string | null; date: string }>,
  nowMs: number,
  source: string,
): Promise<AvailabilityResult> {
  const asked = new Map<string, Set<string>>();
  // nights without a room type have nothing to count until someone maps them
  for (const n of touched)
    if (n.roomTypeId !== null)
      asked.set(n.roomTypeId, (asked.get(n.roomTypeId) ?? new Set()).add(n.date));
  if (asked.size === 0) return nothing();
  await lockInventory(tx, [...asked.keys()]);
  const counting = new Counting(tx, orgId, nowMs, source);
  const seen = new Set<string>();
  for (const id of asked.keys()) {
    if (seen.has(id)) continue;
    const family = await loadFamily(tx, id);
    for (const m of family.members) seen.add(m.id);
    const dates = family.members.flatMap((m) => [...(asked.get(m.id) ?? [])]);
    for (const run of dateRuns(dates)) await counting.family(family, run, asked);
  }
  return counting.done();
}

/** Count a place's nights again under its rules, from today to the end of its calendar. */
export async function recountNights(
  tx: Tx,
  orgId: string,
  propertyId: string,
  nowMs: number,
  source: string,
  range?: { from: string; to?: string },
): Promise<AvailabilityResult> {
  await lockPlaces(tx, [propertyId]);
  const repo = new DrizzleBookingRulesRepository(tx, orgId);
  const place = await repo.forPlace(propertyId);
  if (!place) return nothing();
  const now = hourAt(nowMs, place.timezone);
  const from = latest(now.today, range?.from ?? now.today);
  const counting = new Counting(tx, orgId, nowMs, source);
  // the rules reach the channels with it, whether or not a night came out differently
  counting.push.add(propertyId);
  const seen = new Set<string>();
  for (const type of await repo.roomTypes(propertyId)) {
    if (seen.has(type.id)) continue;
    const family = await loadFamily(tx, type.id);
    for (const m of family.members) seen.add(m.id);
    const to = range?.to ?? (await lastOf(tx, family));
    if (to && to >= from) await counting.family(family, { from, to });
  }
  if (!range) await repo.markApplied(propertyId, openNights(place.rules, now));
  return counting.done();
}

/**
 * Every night still to come of a type and of what it shares rooms with, writing only what turns out
 * different: a calendar that should have been right already is not sent again.
 */
export async function recountAhead(
  tx: Tx,
  orgId: string,
  roomTypeId: string,
  today: string,
  nowMs: number,
  source: string,
): Promise<AvailabilityResult & { counted: string[] }> {
  await lockInventory(tx, [roomTypeId]);
  const family = await loadFamily(tx, roomTypeId);
  const counting = new Counting(tx, orgId, nowMs, source);
  const last = await lastOf(tx, family);
  if (last && last >= today) await counting.family(family, { from: today, to: last });
  return { ...(await counting.done()), counted: family.members.map((m) => m.id) };
}

const lastOf = (tx: Tx, family: InventoryFamily): Promise<string | null> =>
  lastNightOf(
    tx,
    family.members.map((m) => m.id),
  );

/**
 * What a guest can book on the host's own site on these nights, counted now rather than read from
 * the calendar, which may be a few seconds behind.
 */
export async function offerNow(
  tx: Tx,
  orgId: string,
  q: Count & { propertyId: string },
): Promise<NightOnOffer[]> {
  const place = await rulesAt(tx, orgId, q.nowMs)(q.propertyId);
  return place ? count(tx, q, place.rules, place.open) : [];
}

/**
 * The night (or nights) after a stay, for the people already in it: whether the room is still
 * free when their own stay is left out. How late and how far ahead strangers may book is not
 * their question; the nights kept free before the next guest are.
 */
export async function freeForGuest(
  tx: Tx,
  orgId: string,
  q: Count & { propertyId: string },
  bookingRoomIds: ReadonlySet<string>,
): Promise<NightOnOffer[]> {
  const place = await new DrizzleBookingRulesRepository(tx, orgId).forPlace(q.propertyId);
  if (!place) return [];
  const rules = { ...NO_BOOKING_RULES, gapNights: place.rules.gapNights };
  return count(tx, q, rules, openNights(rules, hourAt(q.nowMs, place.timezone)), {
    bookingRoomIds,
  });
}

/**
 * The nights a linked site sees as closed in our calendar (spec 06 §6.7a): nothing is offered to
 * channels, or every plan is stopped. Its own guests are left out, with the nights kept free around
 * them: what we say must not come back to us as something it says. So is a guest who is still
 * typing a card number, because nobody has booked anything yet.
 */
export async function closedForSite(
  tx: Tx,
  orgId: string,
  q: Count & { propertyId: string; linkId?: string | null },
): Promise<Set<string>> {
  const place = await rulesAt(tx, orgId, q.nowMs)(q.propertyId);
  const nights = place
    ? await count(tx, q, place.rules, place.open, { linkId: q.linkId ?? null, holds: true })
    : [];
  const closed = await stoppedNights(tx, q.roomTypeId, q);
  for (const n of nights) if (openOnChannels(n) === 0) closed.add(n.date);
  return closed;
}

/**
 * How many of a room type nobody is in on each night of a stay (half-open), counted now rather than
 * read from the calendar, which may be a few seconds behind. This is the host's question: the
 * booking rules do not come into it. Before you sell on the answer, take the rooms with
 * `lockInventory`.
 */
export async function freeNights(
  tx: Tx,
  roomTypeId: string,
  arrivalDate: string,
  departureDate: string,
  nowIso: string,
  without?: Without,
): Promise<Map<string, number>> {
  if (departureDate <= arrivalDate) return new Map();
  const nights = { from: arrivalDate, to: plus(departureDate, -1) };
  const counted = await count(
    tx,
    { roomTypeId, ...nights, nowMs: Date.parse(nowIso) },
    NO_BOOKING_RULES,
    openNights(NO_BOOKING_RULES, { today: arrivalDate, hour: 0 }),
    without,
  );
  const left = new Map(counted.map((n) => [n.date, n.available]));
  // a type that is out of use is sold no more
  return new Map(nightsBetween(nights).map((date) => [date, left.get(date) ?? 0]));
}

function nightsBetween({ from, to }: Range): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = plus(d, 1)) out.push(d);
  return out;
}

/** Dates as runs of consecutive nights, so a stay moved by months is not counted in between. */
export function dateRuns(dates: Iterable<string>): Range[] {
  const out: Range[] = [];
  for (const date of [...new Set(dates)].sort(byText)) {
    const run = out.at(-1);
    if (run && plus(run.to, 1) === date) run.to = date;
    else out.push({ from: date, to: date });
  }
  return out;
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
  const all = await repo.roomTypes(propertyId);
  const horizon = all.reduce<string | null>(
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
  // the whole house is another way to sell rooms that are counted already
  const parts = (await loadSharing(tx, propertyId))?.parts ?? [];
  const here = new Set(all.map((t) => t.id));
  const types = all.filter((t) => {
    const made = [...takenBy(parts, t.id).keys()];
    return made.length === 1 || !made.every((id) => here.has(id));
  });
  const prices = await repo.prices(propertyId, now.today, horizon);
  const soon = new Map<string, SoonNight>();
  const gap = Math.max(place.rules.gapNights, next.gapNights);
  for (const type of types) {
    if (!type.horizonEnd || type.horizonEnd < now.today) continue;
    const range = { from: now.today, to: type.horizonEnd };
    const family = await loadFamily(tx, type.id);
    const use = await useOf(tx, family, range, gap, nowMs);
    const under = (rules: BookingRules, lines: OpenNights) =>
      sharedNights({ id: type.id, use, parts: family.parts, rules, open: lines, ...range });
    const was = under(place.rules, before);
    for (const [i, night] of under(next, open).entries()) {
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
  const sorted = [...changes].sort((a, b) => (a.propertyId < b.propertyId ? -1 : 1));
  // all at once: two saves of the same places then wait for each other, never both ways
  await lockPlaces(
    tx,
    sorted.map((c) => c.propertyId),
  );
  for (const [i, { propertyId, rules }] of sorted.entries()) {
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
        await lockPlaces(tx, [p.propertyId]);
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
