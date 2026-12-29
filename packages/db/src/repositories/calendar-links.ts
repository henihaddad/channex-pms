import {
  channelKey,
  DIRECT_SOURCES,
  Id,
  type CalendarProblem,
  type CalendarRead,
  type CalendarSite,
  type Crypto,
  type EntryKind,
  type EntryOutcome,
  type JudgedEntry,
  type StayHere,
  type StoredEntry,
} from "@pms/core";
import { eq, sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import { todayThere } from "../moments.js";
import { ACTING_USER, isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { BOOKED_AT_ISO } from "./booked-at.js";

/** `countsAs` of core in SQL: whether an entry `e` stands for a guest there; false without one. */
export const GUEST_ELSEWHERE = sql`coalesce(e.outcome = 'clash' or (e.kind = 'stay' and e.outcome = 'adds'), false)`;

/** Why nights of a `unit_block` b are taken, with its entry `e`: a guest over there is no closure. */
export const WHY_BLOCKED = sql`case when ${GUEST_ELSEWHERE} then 'linked_guest' else b.reason end`;

/** Bookings the team typed in, as opposed to guests who booked on the own site. */
const TYPED_IN = DIRECT_SOURCES.filter((x) => x !== "direct");

export interface CalendarLinkRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  roomTypeId: string;
  roomTypeTitle: string;
  rooms: number;
  name: string;
  site: CalendarSite;
  takeClosed: boolean;
  state: "active" | "paused";
  /** The last reading that worked. */
  readAt: string | null;
  failingSince: string | null;
  problem: CalendarProblem | null;
  emptySince: string | null;
  leftOut: CalendarRead["left"] | null;
  /** When the site last read our calendar through this link. */
  fetchedAt: string | null;
  /** What is in it from today on. */
  ahead: { stays: number; closed: number };
}

/** What a reading needs to know of a link. */
export interface LinkToRead {
  id: string;
  propertyId: string;
  roomTypeId: string;
  rooms: number;
  timezone: string;
  name: string;
  site: CalendarSite;
  state: "active" | "paused";
  url: string;
  takeClosed: boolean;
  etag: string | null;
  lastModified: string | null;
  triedAt: string | null;
  fetchedAt: string | null;
  emptySince: string | null;
  failingSince: string | null;
}

export interface CalendarEntryRow extends StoredEntry {
  linkId: string;
  /** The closed nights that stand for it on the calendar here. */
  blockId: string | null;
  /** Somebody here said that it is the same guest, and can take it back. */
  said: boolean;
}

/** A linked calendar, as far as judging what is in it goes. */
export type LinkToJudge = Pick<
  LinkToRead,
  "id" | "propertyId" | "roomTypeId" | "rooms" | "timezone" | "site" | "takeClosed" | "fetchedAt"
>;

/** Calendars shared with sites that have no connection (spec 06 §6.7a). */
export class DrizzleCalendarLinkRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  async list(q: { nowIso: string; propertyId?: string; id?: string }): Promise<CalendarLinkRow[]> {
    const rows = await rawRows<Omit<CalendarLinkRow, "ahead"> & CalendarLinkRow["ahead"]>(
      this.tx,
      sql`select l.id, l.property_id as "propertyId", p.title as "propertyTitle", p.timezone,
          l.room_type_id as "roomTypeId", rt.title as "roomTypeTitle", rt.count_of_rooms as rooms, l.name, l.site,
          l.take_closed as "takeClosed", l.state, ${isoAt(sql`l.read_at`)} as "readAt",
          ${isoAt(sql`l.failing_since`)} as "failingSince", l.problem, ${isoAt(sql`l.empty_since`)} as "emptySince",
          l.left_out as "leftOut", ${isoAt(sql`l.fetched_at`)} as "fetchedAt", e.stays, e.closed
        from calendar_link l
        join property p on p.id = l.property_id
        join room_type rt on rt.id = l.room_type_id
        cross join lateral (
          select count(*) filter (where kind = 'stay')::int as stays,
            count(*) filter (where kind <> 'stay' and outcome in ('adds', 'clash'))::int as closed
          from calendar_link_entry e where e.link_id = l.id and e.gone_at is null and e.date_to > ${todayThere(q.nowIso)}
        ) e
        where l.org_id = ${this.orgId} and l.state <> 'removed' and p.archived_at is null
          ${q.propertyId ? sql`and l.property_id = ${q.propertyId}` : sql``}
          ${q.id ? sql`and l.id = ${q.id}` : sql``}
        order by p.title, rt.title, l.name, l.id`,
    );
    return rows.map(({ stays, closed, ...r }) => ({ ...r, ahead: { stays, closed } }));
  }

  /** The link with its address, or null when it was removed. */
  async get(id: string, o: { lock?: boolean } = {}): Promise<LinkToRead | null> {
    const [r] = await rawRows<Omit<LinkToRead, "url"> & { url_enc: string }>(
      this.tx,
      sql`select l.id, l.property_id as "propertyId", l.room_type_id as "roomTypeId", rt.count_of_rooms as rooms,
          p.timezone, l.name, l.site, l.state, l.url_enc, l.take_closed as "takeClosed", l.etag,
          l.last_modified as "lastModified", ${isoAt(sql`l.tried_at`)} as "triedAt",
          ${isoAt(sql`l.fetched_at`)} as "fetchedAt", ${isoAt(sql`l.empty_since`)} as "emptySince",
          ${isoAt(sql`l.failing_since`)} as "failingSince"
        from calendar_link l join property p on p.id = l.property_id join room_type rt on rt.id = l.room_type_id
        where l.id = ${id} and l.org_id = ${this.orgId} and l.state <> 'removed' ${o.lock ? sql`for no key update of l` : sql``}`,
    );
    if (!r) return null;
    const { url_enc, ...rest } = r;
    return { ...rest, url: await this.crypto.open(url_enc) };
  }

  async insert(l: {
    id: string;
    propertyId: string;
    roomTypeId: string;
    name: string;
    site: CalendarSite;
    url: string;
    host: string;
    takeClosed: boolean;
    nextReadAt: string;
    now: string;
  }): Promise<void> {
    await this.tx.insert(s.calendarLink).values({
      id: l.id,
      orgId: this.orgId,
      propertyId: l.propertyId,
      roomTypeId: l.roomTypeId,
      name: l.name,
      site: l.site,
      urlEnc: await this.crypto.seal(l.url),
      urlHost: l.host,
      urlHash: this.hash(l.url),
      takeClosed: l.takeClosed,
      nextReadAt: l.nextReadAt,
      createdBy: ACTING_USER,
      createdAt: l.now,
      updatedAt: l.now,
    });
  }

  /** The site gave out a new address for the same calendar: what we know of it stays. */
  async setAddress(
    id: string,
    a: { url: string; host: string; site: CalendarSite; name: string },
    now: string,
  ): Promise<void> {
    await this.tx
      .update(s.calendarLink)
      .set({
        urlEnc: await this.crypto.seal(a.url),
        urlHost: a.host,
        urlHash: this.hash(a.url),
        site: a.site,
        name: a.name,
        etag: null,
        lastModified: null,
        updatedAt: now,
      })
      .where(eq(s.calendarLink.id, id));
  }

  /** The link that already reads this address for a listing, if there is one. */
  async withAddress(roomTypeId: string, url: string): Promise<string | null> {
    const [r] = await rawRows<{ id: string }>(
      this.tx,
      sql`select id from calendar_link where room_type_id = ${roomTypeId} and url_hash = ${this.hash(url)} and state <> 'removed'`,
    );
    return r?.id ?? null;
  }

  async update(
    id: string,
    patch: Partial<{
      name: string;
      takeClosed: boolean;
      state: "active" | "paused" | "removed";
      nextReadAt: string;
      readAt: string;
      triedAt: string;
      failingSince: string | null;
      problem: CalendarProblem | null;
      emptySince: string | null;
      leftOut: CalendarRead["left"];
      etag: string | null;
      lastModified: string | null;
      removedAt: string;
    }>,
    now: string,
  ): Promise<void> {
    await this.tx
      .update(s.calendarLink)
      .set({ ...patch, updatedAt: now })
      .where(eq(s.calendarLink.id, id));
  }

  /** The site came for our calendar. Waits for nobody: a reading may hold the link this moment. */
  async fetched(id: string, now: string): Promise<void> {
    await this.tx.execute(
      sql`update calendar_link set fetched_at = ${now} where id = (select id from calendar_link where id = ${id} for no key update skip locked)`,
    );
  }

  /** Links whose turn it is, the longest waiting first. */
  async due(now: string, most: number): Promise<string[]> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select l.id from calendar_link l join property p on p.id = l.property_id
        where l.org_id = ${this.orgId} and l.state = 'active' and l.next_read_at <= ${now} and p.archived_at is null
        order by l.next_read_at, l.id limit ${most}`,
    );
    return rows.map((r) => r.id);
  }

  /** Takes the turn, so that nobody else reads the same calendar in the same minute. */
  async claim(id: string, now: string, next: string): Promise<boolean> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update calendar_link set tried_at = ${now}, next_read_at = ${next}
        where id = ${id} and state = 'active' and next_read_at <= ${now} returning id`,
    );
    return rows.length === 1;
  }

  // ---- entries ---------------------------------------------------------------------------

  /** What is in the calendar as far as we know, with what the site wrote. */
  async entries(linkId: string): Promise<CalendarEntryRow[]> {
    const rows = await rawRows<CalendarEntryRow & { summary_enc: string | null }>(
      this.tx,
      sql`select ${ENTRY}, e.summary_enc from calendar_link_entry e
        where e.link_id = ${linkId} and e.gone_at is null order by e.date_from, e.id`,
    );
    return Promise.all(
      rows.map(async ({ summary_enc, ...r }) => ({
        ...r,
        summary: summary_enc === null ? "" : await this.crypto.open(summary_enc),
      })),
    );
  }

  async addEntry(linkId: string, e: JudgedEntry, blockId: string | null, now: string) {
    await this.tx.insert(s.calendarLinkEntry).values({
      id: Id.next(),
      orgId: this.orgId,
      linkId,
      dateFrom: e.from,
      dateTo: e.to,
      kind: e.kind satisfies EntryKind,
      summaryEnc: await this.sealed(e.summary),
      outcome: e.outcome satisfies EntryOutcome,
      bookingId: e.stayId,
      blockId,
      firstSeenAt: now,
      aloneSince: e.aloneSince,
      settledAt: e.settled ? now : null,
    });
  }

  /** What the calendar says of these nights now; what it means is `judged`. */
  async rewriteEntry(id: string, e: { kind: EntryKind; summary: string }): Promise<void> {
    await this.tx
      .update(s.calendarLinkEntry)
      .set({ kind: e.kind, summaryEnc: await this.sealed(e.summary) })
      .where(eq(s.calendarLinkEntry.id, id));
  }

  /**
   * No longer in the calendar. Its nights were opened before; when a guest had begun to stay, those
   * behind them stay closed, and the entry goes on saying whose they were.
   */
  async dropEntries(ids: readonly string[], now: string): Promise<void> {
    if (ids.length === 0) return;
    await this.tx.execute(
      sql`update calendar_link_entry e set gone_at = ${now},
          block_id = (select b.id from unit_block b where b.id = e.block_id and b.cancelled_at is null)
        where e.id = any(${uuids(ids)})`,
    );
  }

  /** One range that is still in a linked calendar, and the listing it is about. */
  async entry(
    id: string,
  ): Promise<(CalendarEntryRow & { propertyId: string; roomTypeId: string }) | null> {
    const [e] = await rawRows<CalendarEntryRow & { propertyId: string; roomTypeId: string }>(
      this.tx,
      sql`select ${ENTRY}, l.property_id as "propertyId", l.room_type_id as "roomTypeId"
        from calendar_link_entry e join calendar_link l on l.id = e.link_id
        where e.id = ${id} and e.org_id = ${this.orgId} and e.gone_at is null and l.state <> 'removed'`,
    );
    return e ?? null;
  }

  /**
   * "It is the same guest", or taking that back; it is judged again afterwards. `bookingId` is the
   * stay here it is said about, null when it is the guest of another linked calendar. Taken back, it
   * is what it was: two guests who want the same nights.
   */
  async settle(
    entryId: string,
    said: { same: true; bookingId: string | null } | { same: false },
    now: string,
  ): Promise<void> {
    await this.tx.execute(
      said.same
        ? sql`update calendar_link_entry set settled_at = ${now}::timestamptz, settled_by = ${ACTING_USER}, booking_id = ${said.bookingId}::uuid where id = ${entryId}`
        : sql`update calendar_link_entry set settled_at = null, settled_by = null, outcome = case when booking_id is null then 'adds' else 'clash' end
            where id = ${entryId} and settled_by is not null`,
    );
  }

  private hash(url: string): string {
    return this.crypto.sha256Hex(`calendar-link:${url}`);
  }

  private async sealed(summary: string): Promise<string | null> {
    return summary === "" ? null : this.crypto.seal(summary);
  }
}

const ENTRY = sql`e.id, e.link_id as "linkId", e.date_from::text as "from", e.date_to::text as "to", e.kind, '' as summary, e.outcome,
  e.booking_id as "stayId", e.block_id as "blockId", ${isoAt(sql`e.first_seen_at`)} as "firstSeenAt",
  ${isoAt(sql`e.alone_since`)} as "aloneSince", e.settled_at is not null as settled, e.settled_by is not null as said`;

// ---- judging, without opening what the sites wrote ----------------------------------------------

/** The calendars these listings are linked with, one that is paused among them: its nights stay closed. */
export const linksInto = (tx: Tx, roomTypeIds: readonly string[]): Promise<LinkToJudge[]> =>
  rawRows<LinkToJudge>(
    tx,
    sql`select l.id, l.property_id as "propertyId", l.room_type_id as "roomTypeId", rt.count_of_rooms as rooms, p.timezone,
        l.site, l.take_closed as "takeClosed", ${isoAt(sql`l.fetched_at`)} as "fetchedAt"
      from calendar_link l join property p on p.id = l.property_id join room_type rt on rt.id = l.room_type_id
      where l.room_type_id = any(${uuids(roomTypeIds)}) and l.state <> 'removed' order by l.id`,
  );

/** What is in these calendars on some nights (`to` exclusive), without the words. */
export const entriesOn = (
  tx: Tx,
  linkIds: readonly string[],
  nights: { from: string; to: string },
): Promise<CalendarEntryRow[]> =>
  rawRows<CalendarEntryRow>(
    tx,
    sql`select ${ENTRY} from calendar_link_entry e
      where e.link_id = any(${uuids(linkIds)}) and e.gone_at is null and e.date_to > ${nights.from} and e.date_from < ${nights.to}
      order by e.id`,
  );

/** Guests in the other linked calendars of a listing who stay on some of these nights (`to` exclusive). */
export const guestsElsewhere = (
  tx: Tx,
  link: Pick<LinkToJudge, "id" | "roomTypeId">,
  nights: { from: string; to: string },
): Promise<Array<{ from: string; to: string }>> =>
  rawRows(
    tx,
    sql`select e.date_from::text as "from", e.date_to::text as "to" from calendar_link l join calendar_link_entry e on e.link_id = l.id
      where l.room_type_id = ${link.roomTypeId} and l.id <> ${link.id} and l.state <> 'removed' and e.gone_at is null
        and e.date_to > ${nights.from} and e.date_from < ${nights.to} and ${GUEST_ELSEWHERE}`,
  );

/**
 * The guest in a linked calendar who has a listing on exactly these nights, for typing them in by
 * hand: whoever types them in means that guest (spec 06 §6.7a, LINK-4). With several rooms of a
 * kind nobody can tell, and nights the site only keeps closed are nobody's.
 */
export async function guestToTypeIn(
  tx: Tx,
  q: { roomTypeId: string; from: string; to: string },
): Promise<{ linkId: string; site: string } | null> {
  const [e] = await rawRows<{ linkId: string; site: string }>(
    tx,
    sql`select l.id as "linkId", l.name as site from calendar_link l join room_type rt on rt.id = l.room_type_id
        join calendar_link_entry e on e.link_id = l.id
      where l.room_type_id = ${q.roomTypeId} and rt.count_of_rooms = 1 and l.state <> 'removed' and e.gone_at is null
        and e.date_from = ${q.from} and e.date_to = ${q.to} and e.kind <> 'closed' and e.outcome = 'adds'
      order by e.kind, l.id limit 1`,
  );
  return e ?? null;
}

/**
 * What the sites had written about stays that are long over: a guest's name can be in it. Whose
 * nights they were stays known, for the reports; what came to nothing goes altogether.
 */
export async function forgetCalendarEntries(
  tx: Tx,
  orgId: string,
  before: string,
): Promise<number> {
  const words = await rawRows<{ id: string }>(
    tx,
    sql`update calendar_link_entry set summary_enc = null
        where org_id = ${orgId} and date_to < ${before}::date and summary_enc is not null returning id`,
  );
  const gone = await rawRows<{ id: string }>(
    tx,
    sql`delete from calendar_link_entry where org_id = ${orgId} and gone_at < ${before}::date and block_id is null returning id`,
  );
  await tx.execute(
    sql`delete from unit_block where org_id = ${orgId} and calendar_link_id is not null and cancelled_at < ${before}::date`,
  );
  return words.length + gone.length;
}

/** What an entry means now, and the nights it closes. */
export async function writeJudged(
  tx: Tx,
  id: string,
  e: Pick<JudgedEntry, "outcome" | "stayId" | "settled" | "aloneSince">,
  blockId: string | null,
  now: string,
): Promise<void> {
  await tx
    .update(s.calendarLinkEntry)
    .set({
      outcome: e.outcome,
      bookingId: e.stayId,
      aloneSince: e.aloneSince,
      blockId,
      ...(e.settled
        ? { settledAt: sql`coalesce(${s.calendarLinkEntry.settledAt}, ${now}::timestamptz)` }
        : { settledAt: null, settledBy: null }),
    })
    .where(eq(s.calendarLinkEntry.id, id));
}

/**
 * The stays that have nights on a listing from today on, by the nights themselves, as the count of
 * free rooms sees them: a guest who was moved is where they sleep, and one who never came is gone.
 */
export async function staysHere(tx: Tx, roomTypeId: string, today: string): Promise<StayHere[]> {
  const rows = await rawRows<Omit<StayHere, "channel" | "typedIn"> & { ota: string | null }>(
    tx,
    sql`select b.id, d."from"::text as "from", d."to"::text as "to", b.ota_name as ota, ${BOOKED_AT_ISO} as "madeAt"
      from (select distinct n.booking_room_id as id from booking_room_day n
          where n.property_id = (select property_id from room_type where id = ${roomTypeId}) and n.date >= ${today}
            and n.room_type_id = ${roomTypeId} and n.status = 'confirmed'
            and not exists (select 1 from stay_state ss where ss.booking_room_id = n.booking_room_id and ss.state = 'no_show')) ahead
        cross join lateral (select min(n.date) as "from", max(n.date) + 1 as "to" from booking_room_day n
          where n.booking_room_id = ahead.id and n.room_type_id = ${roomTypeId} and n.status = 'confirmed') d
        join booking_room br on br.id = ahead.id join booking b on b.id = br.booking_id
      order by d."from", b.id, br.id`,
  );
  return rows.map(({ ota, ...r }) => {
    const channel = channelKey(ota);
    return {
      ...r,
      channel: channel === "direct" ? null : channel,
      typedIn: TYPED_IN.includes(ota ?? ""),
    };
  });
}
