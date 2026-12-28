import {
  channelKey,
  dayNumber,
  Id,
  LocalDate,
  rankOtherListings,
  type CalendarSite,
  type Claim,
  type DoubleBooking,
  type OtherListing,
} from "@pms/core";
import {
  combinedParts,
  DrizzleAnalyticsRepository,
  DrizzleCalendarLinkRepository,
  DrizzleDoubleBookingRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  listingRooms,
  rawRows,
  sql,
  type FreeListing,
  type KeptPlace,
} from "@pms/db";
import {
  applyCalendar,
  findDoubleBookings,
  listingNames,
  rebookingText,
  recomputeAvailability,
  watchDoubleBookingsIn,
  type RebookingFacts,
} from "@pms/jobs";
import { container } from "./container";
import { HttpProblem, notFound } from "./errors";
import { cancelDirectBooking } from "./reservations";
import type { ActorCtx } from "./with-permission";

/**
 * Double bookings for the console and the API (spec 08 §8.11a; persona: the owner-operator, on
 * the worst morning of their year): who wants the same bed, who booked last, and where else
 * they could sleep. Finding them is the watch's work; this is about getting out of one.
 */

export interface DoubleParty {
  /** The claim. */
  id: string;
  kind: Claim["kind"];
  from: string;
  to: string;
  nights: number;
  /** When they booked, or when we first saw them. */
  at: string;
  /** Came last: with them somewhere else, everybody has a bed. */
  last: boolean;
  /** The listing they are in; it can be another one where listings are combined. */
  listing: string;
  roomTypeId: string;
  booking: {
    id: string;
    propertyId: string;
    reference: string | null;
    guest: string;
    otaName: string | null;
    /** Typed in here or booked on the own site: it can be moved without asking a channel. */
    ours: boolean;
    adults: number;
    children: number;
    paidMinor: number | null;
    currency: string;
  } | null;
  calendar: {
    linkId: string;
    propertyId: string;
    site: CalendarSite;
    name: string;
    summary: string;
  } | null;
  closed: { reason: string } | null;
  /** The booking this calendar entry may be a copy of: somebody has to say so. */
  maybeSame: { bookingId: string; guest: string } | null;
}

/** Another home that is free for all their nights. */
export interface Place {
  roomTypeId: string;
  propertyId: string;
  title: string;
  near: OtherListing["near"];
  city: string | null;
  sleeps: number;
  /** How many their own home sleeps, when this one is smaller and nobody said how many they are. */
  booked: number | null;
  priceMinor: number | null;
  currency: string;
}

export interface Kept {
  blockId: string;
  roomTypeId: string;
  propertyId: string;
  title: string;
  from: string;
  to: string;
  guest: string | null;
}

/** How one guest gets a bed again. */
export interface WayOut {
  partyId: string;
  /** Homes that are free on all their nights, best first. */
  places: Place[];
  kept: Kept[];
  /** They already have a stay somewhere else on these nights: only the one here is left to end. */
  moved: { bookingId: string; title: string } | null;
  /** For a guest only another site can reach: what to write to them there. */
  letter: string | null;
}

export interface DoubleCase {
  key: string;
  title: string;
  propertyId: string;
  from: string;
  to: string;
  nights: number;
  missing: number;
  parties: DoubleParty[];
  /** Somebody looked and decided to leave it as it is. */
  left: boolean;
  /** For whoever came last, or for the guest somebody picked or has begun to move. */
  ways: WayOut[];
  /** Homes kept free for the others in this case: closed nights nobody should lose sight of. */
  keptToo: Array<{ partyId: string; kept: Kept }>;
}

export interface DoubleBookingsView {
  cases: DoubleCase[];
  /** Kept free for somebody who does not need it any more. */
  stillKept: Kept[];
}

const PLACES = 5;

const repo = async (ctx: ActorCtx) =>
  new DrizzleDoubleBookingRepository(ctx.tx, ctx.orgId, (await container()).crypto);

const titleOf = (l: { propertyTitle: string; roomTitle: string; kinds: number }): string =>
  l.kinds > 1 ? `${l.propertyTitle}, ${l.roomTitle}` : l.propertyTitle;

const keptOf = (k: KeptPlace): Kept => ({
  blockId: k.blockId,
  roomTypeId: k.roomTypeId,
  propertyId: k.propertyId,
  title: titleOf(k),
  from: k.from,
  to: k.to,
  guest: k.guest,
});

const nightsBetween = (from: string, to: string): number => dayNumber(to) - dayNumber(from);

async function found(ctx: ActorCtx): Promise<{ all: DoubleBooking[]; today: string }> {
  const c = await container();
  const today = c.clock.today("UTC").toString();
  return { all: await findDoubleBookings(ctx.tx, ctx.orgId, c.crypto, today), today };
}

export async function doubleBookingsView(
  ctx: ActorCtx,
  /** The claim somebody would rather move than whoever came last. */
  q: { move?: string | null } = {},
): Promise<DoubleBookingsView> {
  const { all, today } = await found(ctx);
  const r = await repo(ctx);
  const claims = [...new Map(all.flatMap((d) => d.claims).map((c) => [c.id, c])).values()];
  const ids = (kind: Claim["kind"]) => claims.filter((c) => c.kind === kind).map((c) => c.id);
  const bookings = new Map((await r.bookings(ids("booking"))).map((b) => [b.id, b]));
  const calendars = new Map((await r.calendarGuests(ids("calendar"))).map((e) => [e.id, e]));
  const closed = new Map((await r.closedNights(ids("block"))).map((b) => [b.id, b]));
  const listings = [
    ...new Set([...all.map((d) => d.listingId), ...claims.map((c) => c.listingId)]),
  ];
  const names = await listingNames(ctx.tx, listings);
  const rooms = await listingRooms(ctx.tx, listings);
  const kept = await r.kept(today);
  const alerts = await new DrizzleAnalyticsRepository(ctx.tx, ctx.orgId).alerts("acknowledged");
  const left = new Set(alerts.filter((a) => a.type === "double_booking").map((a) => a.key));

  const party = (c: Claim, d: DoubleBooking): DoubleParty => {
    const b = bookings.get(c.id);
    const e = calendars.get(c.id);
    // one room, one guest here, one there: the only case in which they can be the same person
    const twin =
      e && rooms.get(c.listingId)?.rooms === 1
        ? d.claims.find((x) => x.kind === "booking" && x.listingId === c.listingId)
        : undefined;
    const same = twin ? bookings.get(twin.id) : undefined;
    return {
      id: c.id,
      kind: c.kind,
      from: c.from,
      to: c.to,
      nights: nightsBetween(c.from, c.to),
      at: c.at,
      last: d.tooMany.includes(c.id),
      listing: names.get(c.listingId)?.title ?? "",
      roomTypeId: c.listingId,
      booking: b
        ? {
            id: b.bookingId,
            propertyId: b.propertyId,
            reference: b.reference,
            guest: b.guest,
            otaName: b.otaName,
            ours: channelKey(b.otaName) === "direct",
            adults: b.adults,
            children: b.children,
            paidMinor: b.paidMinor,
            currency: b.currency,
          }
        : null,
      calendar: e
        ? {
            linkId: e.linkId,
            propertyId: e.propertyId,
            site: e.site,
            name: e.name,
            summary: e.summary,
          }
        : null,
      closed: c.kind === "block" ? { reason: closed.get(c.id)?.reason ?? "maintenance" } : null,
      maybeSame: same ? { bookingId: same.bookingId, guest: same.guest } : null,
    };
  };

  const cases: DoubleCase[] = [];
  for (const d of all) {
    const parties = d.claims.map((c) => party(c, d));
    const guests = parties.filter((p) => p.kind !== "block");
    const moved = new Map<string, WayOut["moved"]>();
    for (const p of guests) if (p.booking) moved.set(p.id, await movedTo(ctx, p, today));
    // whoever somebody has begun to move stays the one to move, until they pick another
    const begun = (p: DoubleParty) => !!moved.get(p.id) || kept.some((k) => k.keptFor === p.id);
    const last = guests.filter((p) => p.last);
    const started = guests.filter(begun);
    const picked = guests.filter((p) => p.id === q.move);
    const ways: WayOut[] = [];
    for (const p of picked.length > 0
      ? picked
      : [...started, ...last.filter((x) => !begun(x))].slice(
          0,
          Math.max(started.length, last.length),
        ))
      ways.push(await wayFor(ctx, p, d, today, kept, moved.get(p.id) ?? null));
    const at = names.get(d.listingId);
    cases.push({
      key: d.key,
      title: at?.title ?? "",
      propertyId: at?.propertyId ?? "",
      from: d.from,
      to: d.to,
      nights: nightsBetween(d.from, d.to),
      missing: d.missing,
      parties,
      left: left.has(d.key),
      ways,
      keptToo: kept
        .filter(
          (k) =>
            parties.some((p) => p.id === k.keptFor) && !ways.some((w) => w.partyId === k.keptFor),
        )
        .map((k) => ({ partyId: k.keptFor, kept: keptOf(k) })),
    });
  }
  const needed = new Set(all.flatMap((d) => d.claims.map((c) => c.id)));
  return {
    // what somebody decided to leave comes after what nobody has looked at
    cases: [...cases].sort((a, b) => Number(a.left) - Number(b.left)),
    stillKept: kept.filter((k) => !needed.has(k.keptFor)).map(keptOf),
  };
}

/** For the first lines of the Today page: what the watch and the calendar readings found. */
export interface NightsAtRisk {
  doubles: Array<{ property: string; from: string }>;
  unreadable: Array<{ linkId: string; property: string; name: string }>;
}
export async function nightsAtRisk(ctx: ActorCtx): Promise<NightsAtRisk> {
  const rows = await rawRows<{
    type: string;
    key: string;
    property: string;
    name: string | null;
  }>(
    ctx.tx,
    sql`select a.type, a.key, p.title as property, l.name from alert a join property p on p.id = a.property_id
          left join calendar_link l on a.type = 'calendar_unreadable' and l.id::text = a.key
          where a.org_id = ${ctx.orgId} and a.state = 'open' and a.type in ('double_booking', 'calendar_unreadable')
          order by a.key, a.id limit 100`,
  );
  return {
    // the key starts with the first night both of them want (core `doubleBookings`)
    doubles: rows
      .filter((r) => r.type === "double_booking")
      .map((r) => ({ property: r.property, from: r.key.slice(0, 10) })),
    unreadable: rows.flatMap((r) =>
      r.name === null ? [] : [{ linkId: r.key, property: r.property, name: r.name }],
    ),
  };
}

async function wayFor(
  ctx: ActorCtx,
  p: DoubleParty,
  d: DoubleBooking,
  today: string,
  allKept: readonly KeptPlace[],
  moved: WayOut["moved"],
): Promise<WayOut> {
  const places = (await placesFor(ctx, p, d, today)).slice(0, PLACES);
  const kept = allKept.filter((k) => k.keptFor === p.id).map(keptOf);
  return {
    partyId: p.id,
    places,
    kept,
    moved,
    letter: p.calendar
      ? rebookingText({
          // nobody told us their language: the reader's is one they can check
          language: ctx.locale,
          guest: "",
          property: p.listing,
          from: p.from,
          to: p.to,
          // "I am keeping it free for you" is only written once somebody does
          other: kept[0] ? await offerFacts(ctx, kept[0].roomTypeId, p.roomTypeId) : null,
        })
      : null,
  };
}

/** Another stay of the same guest on the same nights, made to get them out of this. */
async function movedTo(ctx: ActorCtx, p: DoubleParty, today: string): Promise<WayOut["moved"]> {
  const [r] = await rawRows<{ id: string; listing: string }>(
    ctx.tx,
    sql`select b.id, br.room_type_id as listing from booking_room mine
          join booking mb on mb.id = mine.booking_id
          join booking_room br on br.checkin_date <= greatest(mine.checkin_date, ${today}::date) and br.checkout_date >= mine.checkout_date
            and br.id <> mine.id and br.room_type_id <> mine.room_type_id
          join booking b on b.id = br.booking_id and b.status <> 'cancelled' and b.id <> mb.id
            and (b.guest_id = mb.guest_id or lower(br.guest_names->0->>'name' || ' ' || (br.guest_names->0->>'surname'))
              = lower(mine.guest_names->0->>'name' || ' ' || (mine.guest_names->0->>'surname')))
          where mine.id = ${p.id} and b.created_at > mb.created_at order by b.created_at desc limit 1`,
  );
  if (!r) return null;
  const names = await listingNames(ctx.tx, [r.listing]);
  return { bookingId: r.id, title: names.get(r.listing)?.title ?? "" };
}

/** What the letter says about the home that is offered. */
async function offerFacts(
  ctx: ActorCtx,
  listingId: string,
  homeId: string,
): Promise<RebookingFacts["other"]> {
  const title = (await listingNames(ctx.tx, [listingId])).get(listingId)?.title;
  const [o] = await rawRows<{
    city: string | null;
    home: string | null;
    sleeps: number;
    same: boolean;
  }>(
    ctx.tx,
    sql`select nullif(p.address->>'city', '') as city, nullif(hp.address->>'city', '') as home, rt.max_occupancy as sleeps, hp.id = p.id as same
          from room_type rt join property p on p.id = rt.property_id, room_type h join property hp on hp.id = h.property_id
          where rt.id = ${listingId} and h.id = ${homeId}`,
  );
  if (!o || !title) return null;
  return {
    title,
    near: o.same
      ? "same_house"
      : o.city && o.city.toLowerCase() === o.home?.toLowerCase()
        ? "same_town"
        : "elsewhere",
    city: o.city,
    sleeps: o.sleeps,
  };
}

const asPlace = (f: FreeListing, booked: number | null): Place => ({
  roomTypeId: f.listingId,
  propertyId: f.propertyId,
  title: titleOf(f),
  near: f.near,
  city: f.city,
  sleeps: f.sleeps,
  booked: booked !== null && f.sleeps < booked ? booked : null,
  priceMinor: f.priceMinor,
  currency: f.currency,
});

/** Where a guest could go instead: free on all their nights, big enough, as near as possible. */
async function placesFor(
  ctx: ActorCtx,
  p: DoubleParty,
  d: DoubleBooking,
  today: string,
): Promise<Place[]> {
  const parts = await combinedParts(ctx.tx);
  // a home that is part of the problem is no way out of it
  const except = [
    d.listingId,
    ...parts.flatMap((x) =>
      x.wholeId === d.listingId || x.partId === d.listingId ? [x.wholeId, x.partId] : [],
    ),
  ];
  const free = await (
    await repo(ctx)
  ).freeListings({
    listingId: p.roomTypeId,
    from: p.from > today ? p.from : today,
    to: p.to,
    except: [...new Set(except)],
  });
  const byId = new Map(free.map((f) => [f.listingId, f]));
  const [home] = await rawRows<{ sleeps: number }>(
    ctx.tx,
    sql`select max_occupancy as sleeps from room_type where id = ${p.roomTypeId}`,
  );
  const booked = home?.sleeps ?? 1;
  // a calendar says when they come, never how many they are
  const guests = p.booking ? p.booking.adults + p.booking.children : 0;
  return rankOtherListings(free, {
    guests: guests > 0 ? guests : null,
    booked,
    paidMinor: p.booking?.paidMinor ?? null,
    currency: p.booking?.currency ?? "",
  }).map((o) => asPlace(byId.get(o.listingId)!, guests > 0 ? null : booked));
}

async function caseOf(ctx: ActorCtx, claimId: string) {
  const { all, today } = await found(ctx);
  const d = all.find((x) => x.claims.some((c) => c.id === claimId));
  const claim = d?.claims.find((c) => c.id === claimId);
  if (!d || !claim) throw new HttpProblem(409, "solved", "This double booking is already solved");
  return { d, claim, today };
}

/** Closes the nights of another home for a guest, so that nobody books it while they think. */
export async function keepFree(
  ctx: ActorCtx,
  i: { claimId: string; propertyId: string; roomTypeId: string },
): Promise<{ blockId: string }> {
  const c = await container();
  const { d, claim, today } = await caseOf(ctx, i.claimId);
  const from = claim.from > today ? claim.from : today;
  const free = await (
    await repo(ctx)
  ).freeListings({ listingId: claim.listingId, from, to: claim.to, except: [d.listingId] });
  if (!free.some((f) => f.listingId === i.roomTypeId && f.propertyId === i.propertyId))
    throw new HttpProblem(409, "not_free", "This home is no longer free on all those nights");
  const blockId = Id.next();
  await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).insertBlock({
    id: blockId,
    propertyId: i.propertyId,
    roomTypeId: i.roomTypeId,
    unitId: null,
    dateFrom: from,
    dateTo: claim.to,
    reason: "rebooking",
    reducesAvailability: true,
    keptFor: claim.id,
    createdBy: ctx.userId,
  });
  await nightsChanged(ctx, { ...i, from, to: claim.to }, c.clock.now().epochMilliseconds);
  return { blockId };
}

/** Puts a home that was kept free back on sale. */
export async function letGo(
  ctx: ActorCtx,
  i: { blockId: string; propertyId: string },
): Promise<void> {
  const c = await container();
  const [b] = await rawRows<{ room_type_id: string; from: string; to: string }>(
    ctx.tx,
    sql`select room_type_id, date_from::text as "from", date_to::text as "to" from unit_block
          where id = ${i.blockId} and property_id = ${i.propertyId} and reason = 'rebooking' and cancelled_at is null for update`,
  );
  if (!b) throw notFound();
  await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).cancelBlock(i.blockId);
  await nightsChanged(
    ctx,
    { propertyId: i.propertyId, roomTypeId: b.room_type_id, from: b.from, to: b.to },
    c.clock.now().epochMilliseconds,
  );
}

const nightsChanged = (
  ctx: ActorCtx,
  n: { propertyId: string; roomTypeId: string; from: string; to: string },
  nowMs: number,
) =>
  recomputeAvailability(
    ctx.tx,
    ctx.orgId,
    n.propertyId,
    n.roomTypeId,
    n.from,
    LocalDate.parse(n.to).minusDays(1).toString(),
    nowMs,
    "rebooking",
  );

async function jobs() {
  const c = await container();
  return { db: c.db.db, clock: c.clock, crypto: c.crypto, lock: c.lock, log: c.log };
}

/** "It is the same guest": the site's calendar and our booking are one stay. */
export async function sameGuest(
  ctx: ActorCtx,
  i: { entryId: string; bookingId: string; propertyId: string },
): Promise<void> {
  const deps = await jobs();
  const [e] = await rawRows<{ link_id: string }>(
    ctx.tx,
    sql`select e.link_id from calendar_link_entry e join calendar_link l on l.id = e.link_id
          join booking b on b.id = ${i.bookingId} and b.property_id = l.property_id and b.status <> 'cancelled'
          where e.id = ${i.entryId} and l.property_id = ${i.propertyId} and e.gone_at is null`,
  );
  if (!e) throw notFound();
  await new DrizzleCalendarLinkRepository(ctx.tx, ctx.orgId, deps.crypto).settle(
    i.entryId,
    i.bookingId,
    deps.clock.now().toString(),
    ctx.userId,
  );
  await applyCalendar(deps, ctx.tx, ctx.orgId, e.link_id, null);
  await watchDoubleBookingsIn(deps, ctx.tx, ctx.orgId);
}

/** Somebody knows about it and has decided: no more reminders, and it stays on the page. */
export async function leaveAsIs(ctx: ActorCtx, i: { key: string }): Promise<void> {
  const alerts = new DrizzleAnalyticsRepository(ctx.tx, ctx.orgId);
  const find = async () =>
    (await alerts.alerts("open")).find((a) => a.type === "double_booking" && a.key === i.key);
  let open = await find();
  if (!open) {
    // the page can be a moment ahead of the watch
    await watchDoubleBookingsIn(await jobs(), ctx.tx, ctx.orgId);
    open = await find();
  }
  if (open) await alerts.setAlertState(open.id, "acknowledged", ctx.userId);
}

/** The conversation with a guest who has to hear about it, made if there is none yet. */
export async function conversationWith(
  ctx: ActorCtx,
  i: { bookingId: string; propertyId: string },
): Promise<string> {
  const c = await container();
  const [b] = await rawRows<{ id: string }>(
    ctx.tx,
    sql`select id from booking where id = ${i.bookingId} and property_id = ${i.propertyId}`,
  );
  const thread = b
    ? await new DrizzleMessagingRepository(ctx.tx, ctx.orgId, c.crypto).threadOf(b.id)
    : null;
  if (!thread) throw notFound();
  return thread;
}

/**
 * What to write to them, in their language: a draft for a person to read, change and send.
 * With `offer`, the home that is kept free for them; without, a question about other dates.
 */
export async function rebookingDraft(
  ctx: ActorCtx,
  i: { threadId: string; propertyId: string; offer: string | null },
): Promise<{ text: string; offers: string | null } | null> {
  const [t] = await rawRows<{
    language: string | null;
    room: string;
    listing: string | null;
    from: string;
    to: string;
    guest: string;
  }>(
    ctx.tx,
    sql`select coalesce(t.guest_language, g.language) as language, br.id as room, br.room_type_id as listing,
          br.checkin_date::text as "from", br.checkout_date::text as "to", coalesce(br.guest_names->0->>'name', '') as guest
        from message_thread t join booking b on b.id = t.booking_id join booking_room br on br.booking_id = b.id
        left join guest g on g.id = b.guest_id
        where t.id = ${i.threadId} and b.property_id = ${i.propertyId} order by br.id limit 1`,
  );
  if (!t?.listing) return null;
  const mine = (await listingNames(ctx.tx, [t.listing])).get(t.listing);
  if (!mine) return null;
  // a home that was let go since is not promised any more
  const [kept] = i.offer
    ? await rawRows<{ id: string }>(
        ctx.tx,
        sql`select id from unit_block where kept_for = ${t.room} and room_type_id = ${i.offer} and cancelled_at is null limit 1`,
      )
    : [];
  const other = kept && i.offer ? await offerFacts(ctx, i.offer, t.listing) : null;
  return {
    offers: other?.title ?? null,
    text: rebookingText({
      language: t.language,
      guest: t.guest,
      property: mine.title,
      from: t.from,
      to: t.to,
      other,
    }),
  };
}

/**
 * Ends the stay here once the guest has another one. The mistake was ours, so there is no fee.
 * A channel's booking can only be ended on the channel.
 */
export async function endHere(
  ctx: ActorCtx,
  i: { claimId: string; bookingId: string; propertyId: string },
): Promise<void> {
  await caseOf(ctx, i.claimId);
  await cancelDirectBooking(ctx, i.bookingId, i.propertyId, { fee: false });
  // the badge goes with it, instead of a few seconds later
  await watchDoubleBookingsIn(await jobs(), ctx.tx, ctx.orgId);
}
