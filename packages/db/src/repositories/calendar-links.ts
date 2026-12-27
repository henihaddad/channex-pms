import {
  channelKey,
  DIRECT_SOURCES,
  Id,
  type CalendarProblem,
  type CalendarRead,
  type CalendarSite,
  type Claim,
  type Crypto,
  type EntryKind,
  type EntryOutcome,
  type JudgedEntry,
  type StayHere,
  type StoredEntry,
} from "@pms/core";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";

const ISO = (column: SQL) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/**
 * When a stay was made: what the channel says, and for the ones typed in here the moment they
 * were saved. A channel that is connected later brings its old bookings along, and those did
 * not happen today.
 */
const MADE_AT = sql`coalesce((select min(r.inserted_at)::timestamptz from booking_revision r where r.booking_id = b.id), b.created_at)`;

/** Bookings the team typed in, as opposed to guests who booked on the own site. */
const TYPED_IN = DIRECT_SOURCES.filter((x) => x !== "direct");

export interface CalendarLinkRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  propertyKind: string;
  timezone: string;
  roomTypeId: string;
  roomTitle: string;
  rooms: number;
  name: string;
  site: CalendarSite;
  host: string;
  takeClosed: boolean;
  state: "active" | "paused" | "removed";
  nextReadAt: string;
  /** The last reading that worked. */
  readAt: string | null;
  triedAt: string | null;
  failingSince: string | null;
  problem: CalendarProblem | null;
  emptySince: string | null;
  leftOut: CalendarRead["left"] | null;
  /** When the site last read our calendar through this link. */
  fetchedAt: string | null;
  createdAt: string;
  /** What is in it from today on. */
  ahead: { stays: number; closed: number; same: number; clashes: number };
}

export interface CalendarEntryRow extends StoredEntry {
  linkId: string;
  blockId: string | null;
}

/** Calendars shared with sites that have no connection (spec 06 §6.7a). */
export class DrizzleCalendarLinkRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  async list(q: { today: string; propertyId?: string; id?: string }): Promise<CalendarLinkRow[]> {
    const rows = await rawRows<
      Omit<CalendarLinkRow, "ahead"> & {
        stays: number;
        closed: number;
        same: number;
        clashes: number;
      }
    >(
      this.tx,
      sql`select l.id, l.property_id as "propertyId", p.title as "propertyTitle", p.kind as "propertyKind", p.timezone,
          l.room_type_id as "roomTypeId", rt.title as "roomTitle", rt.count_of_rooms as rooms, l.name, l.site,
          l.url_host as host, l.take_closed as "takeClosed", l.state, ${ISO(sql`l.next_read_at`)} as "nextReadAt",
          ${ISO(sql`l.read_at`)} as "readAt", ${ISO(sql`l.tried_at`)} as "triedAt",
          ${ISO(sql`l.failing_since`)} as "failingSince", l.problem, ${ISO(sql`l.empty_since`)} as "emptySince",
          l.left_out as "leftOut", ${ISO(sql`l.fetched_at`)} as "fetchedAt", ${ISO(sql`l.created_at`)} as "createdAt",
          coalesce(e.stays, 0)::int as stays, coalesce(e.closed, 0)::int as closed,
          coalesce(e.same, 0)::int as same, coalesce(e.clashes, 0)::int as clashes
        from calendar_link l
        join property p on p.id = l.property_id
        join room_type rt on rt.id = l.room_type_id
        left join lateral (
          select count(*) filter (where kind = 'stay') as stays,
            count(*) filter (where kind <> 'stay' and outcome in ('adds', 'clash')) as closed,
            count(*) filter (where outcome = 'same') as same,
            count(*) filter (where outcome = 'clash') as clashes
          from calendar_link_entry e where e.link_id = l.id and e.gone_at is null and e.date_to > ${q.today}
        ) e on true
        where l.state <> 'removed' and p.archived_at is null
          ${q.propertyId ? sql`and l.property_id = ${q.propertyId}` : sql``}
          ${q.id ? sql`and l.id = ${q.id}` : sql``}
        order by p.title, rt.title, l.name, l.id`,
    );
    return rows.map(({ stays, closed, same, clashes, ...r }) => ({
      ...r,
      ahead: { stays, closed, same, clashes },
    }));
  }

  /** What a reading needs. Locks the link, so that two readings never apply at once. */
  async forReading(id: string): Promise<{
    id: string;
    propertyId: string;
    roomTypeId: string;
    rooms: number;
    timezone: string;
    name: string;
    site: CalendarSite;
    state: string;
    url: string;
    takeClosed: boolean;
    etag: string | null;
    lastModified: string | null;
    emptySince: string | null;
    failingSince: string | null;
  } | null> {
    const [r] = await rawRows<{
      id: string;
      propertyId: string;
      roomTypeId: string;
      rooms: number;
      timezone: string;
      name: string;
      site: CalendarSite;
      state: string;
      url_enc: string;
      takeClosed: boolean;
      etag: string | null;
      lastModified: string | null;
      emptySince: string | null;
      failingSince: string | null;
    }>(
      this.tx,
      sql`select l.id, l.property_id as "propertyId", l.room_type_id as "roomTypeId", rt.count_of_rooms as rooms,
          p.timezone, l.name, l.site, l.state, l.url_enc, l.take_closed as "takeClosed", l.etag,
          l.last_modified as "lastModified", ${ISO(sql`l.empty_since`)} as "emptySince",
          ${ISO(sql`l.failing_since`)} as "failingSince"
        from calendar_link l join property p on p.id = l.property_id join room_type rt on rt.id = l.room_type_id
        where l.id = ${id} and l.state <> 'removed' for update of l`,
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
    now: string;
    userId?: string;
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
      nextReadAt: l.now,
      createdBy: l.userId ?? null,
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
      failingSince: string | null;
      problem: CalendarProblem | null;
      emptySince: string | null;
      leftOut: CalendarRead["left"];
      etag: string | null;
      lastModified: string | null;
      fetchedAt: string;
      removedAt: string;
    }>,
    now: string,
  ): Promise<void> {
    await this.tx
      .update(s.calendarLink)
      .set({ ...patch, updatedAt: now })
      .where(eq(s.calendarLink.id, id));
  }

  /** Links whose turn it is. */
  async due(now: string): Promise<string[]> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select l.id from calendar_link l join property p on p.id = l.property_id
        where l.org_id = ${this.orgId} and l.state = 'active' and l.next_read_at <= ${now} and p.archived_at is null
        order by l.next_read_at`,
    );
    return rows.map((r) => r.id);
  }

  /** Takes the turn, so that nobody else reads the same calendar in the same minute. */
  async claim(id: string, now: string, next: string, anyTime: boolean): Promise<boolean> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update calendar_link set tried_at = ${now}, next_read_at = ${next}
        where id = ${id} and state <> 'removed' ${anyTime ? sql`` : sql`and state = 'active' and next_read_at <= ${now}`}
        returning id`,
    );
    return rows.length === 1;
  }

  // ---- entries ---------------------------------------------------------------------------

  /** What is in the calendar as far as we know. */
  async entries(linkId: string): Promise<CalendarEntryRow[]> {
    const rows = await rawRows<Omit<CalendarEntryRow, "summary"> & { summary_enc: string | null }>(
      this.tx,
      sql`select id, link_id as "linkId", date_from::text as "from", date_to::text as "to", kind, summary_enc, outcome,
          booking_id as "stayId", block_id as "blockId", ${ISO(sql`first_seen_at`)} as "firstSeenAt",
          ${ISO(sql`alone_since`)} as "aloneSince", settled_at is not null as settled
        from calendar_link_entry where link_id = ${linkId} and gone_at is null order by date_from, id`,
    );
    return Promise.all(
      rows.map(async ({ summary_enc, ...r }) => ({
        ...r,
        summary: summary_enc === null ? "" : await this.crypto.open(summary_enc),
      })),
    );
  }

  async addEntry(linkId: string, e: JudgedEntry, blockId: string | null, now: string) {
    const id = Id.next();
    await this.tx.insert(s.calendarLinkEntry).values({
      id,
      orgId: this.orgId,
      linkId,
      dateFrom: e.from,
      dateTo: e.to,
      ...(await this.entryValues(e)),
      blockId,
      firstSeenAt: now,
    });
    return id;
  }

  async updateEntry(id: string, e: JudgedEntry, blockId: string | null): Promise<void> {
    await this.tx
      .update(s.calendarLinkEntry)
      .set({ ...(await this.entryValues(e)), blockId })
      .where(eq(s.calendarLinkEntry.id, id));
  }

  async dropEntries(ids: readonly string[], now: string): Promise<void> {
    if (ids.length > 0)
      await this.tx
        .update(s.calendarLinkEntry)
        .set({ goneAt: now, blockId: null })
        .where(inArray(s.calendarLinkEntry.id, [...ids]));
  }

  /** "It is the same guest", or taking that back. */
  async settle(entryId: string, bookingId: string | null, now: string, userId?: string) {
    const rows = await this.tx
      .update(s.calendarLinkEntry)
      .set(
        bookingId === null
          ? { settledAt: null, settledBy: null }
          : { settledAt: now, settledBy: userId ?? null, bookingId },
      )
      .where(and(eq(s.calendarLinkEntry.id, entryId), sql`${s.calendarLinkEntry.goneAt} is null`))
      .returning({ linkId: s.calendarLinkEntry.linkId });
    return rows[0]?.linkId ?? null;
  }

  /** Entries that went from the calendar long ago, and what the sites had written. */
  async forgetGone(before: string): Promise<number> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`delete from calendar_link_entry where org_id = ${this.orgId}
        and (gone_at < ${before} or (gone_at is null and date_to < ${before}::date)) returning id`,
    );
    return rows.length;
  }

  // ---- the calendar here --------------------------------------------------------------------

  /** The stays on a listing from today on. */
  async staysHere(roomTypeId: string, today: string): Promise<StayHere[]> {
    const rows = await rawRows<{
      id: string;
      from: string;
      to: string;
      ota_name: string | null;
      madeAt: string;
    }>(
      this.tx,
      sql`select b.id, br.checkin_date::text as "from", br.checkout_date::text as "to", b.ota_name, ${ISO(MADE_AT)} as "madeAt"
        from booking_room br join booking b on b.id = br.booking_id
        where b.property_id = (select property_id from room_type where id = ${roomTypeId})
          and br.room_type_id = ${roomTypeId} and b.status <> 'cancelled' and br.checkout_date > ${today}
        order by br.checkin_date, b.id`,
    );
    return rows.map(({ ota_name, ...r }) => {
      const direct = DIRECT_SOURCES.includes(ota_name ?? "");
      return {
        ...r,
        channel: direct ? null : channelKey(ota_name),
        typedIn: TYPED_IN.includes(ota_name ?? ""),
      };
    });
  }

  /** Everybody who wants a bed from today on, for `doubleBookings`. */
  async claims(today: string): Promise<Claim[]> {
    return rawRows<{
      id: string;
      kind: Claim["kind"];
      listingId: string;
      from: string;
      to: string;
      at: string;
    }>(
      this.tx,
      sql`select br.id::text as id, 'booking' as kind, br.room_type_id as "listingId", br.checkin_date::text as "from",
          br.checkout_date::text as "to", ${ISO(MADE_AT)} as at
        from booking_room br join booking b on b.id = br.booking_id
        where b.org_id = ${this.orgId} and b.status <> 'cancelled' and br.checkout_date > ${today} and br.room_type_id is not null
      union all
      select e.id::text, 'calendar', l.room_type_id, e.date_from::text, e.date_to::text, ${ISO(sql`e.first_seen_at`)}
        from calendar_link_entry e join calendar_link l on l.id = e.link_id
        where e.org_id = ${this.orgId} and l.state <> 'removed' and e.gone_at is null and e.date_to > ${today}
          and (e.outcome = 'clash' or (e.kind = 'stay' and e.outcome = 'adds'))
      union all
      select u.id::text, 'block', u.room_type_id, u.date_from::text, u.date_to::text, ${ISO(sql`u.created_at`)}
        from unit_block u
        where u.org_id = ${this.orgId} and u.cancelled_at is null and u.reduces_availability
          and u.calendar_link_id is null and u.date_to > ${today}`,
    );
  }

  private hash(url: string): string {
    return this.crypto.sha256Hex(`calendar-link:${url}`);
  }

  private async entryValues(e: JudgedEntry) {
    return {
      kind: e.kind satisfies EntryKind,
      summaryEnc: e.summary === "" ? null : await this.crypto.seal(e.summary),
      outcome: e.outcome satisfies EntryOutcome,
      bookingId: e.stayId,
      aloneSince: e.aloneSince,
    };
  }
}
