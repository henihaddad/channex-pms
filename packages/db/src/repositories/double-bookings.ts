import type { CalendarSite, Crypto, OtherListing } from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import { todayThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";

const ISO = (column: SQL) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const inList = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** A guest who booked, as the page about a double booking needs them. */
export interface BookingParty {
  /** The claim: the room of a booking. */
  id: string;
  bookingId: string;
  propertyId: string;
  channexBookingId: string;
  reference: string | null;
  otaName: string | null;
  guest: string;
  language: string | null;
  adults: number;
  children: number;
  /** For this room; the booking's total when the channel does not split it. */
  paidMinor: number | null;
  currency: string;
  threadId: string | null;
}

/** A guest another site's calendar told us about. */
export interface CalendarParty {
  /** The claim: the entry of the calendar. */
  id: string;
  linkId: string;
  propertyId: string;
  site: CalendarSite;
  name: string;
  summary: string;
}

/** Nights closed here. */
export interface BlockParty {
  id: string;
  reason: string;
  note: string | null;
}

/** A listing that is free for a whole stay, with what people call it. */
export interface FreeListing extends OtherListing {
  propertyTitle: string;
  roomTitle: string;
  /** How many kinds of room its property has: one kind goes by the property's name. */
  kinds: number;
  city: string | null;
}

/** Nights kept free for a guest without a bed. */
export interface KeptPlace {
  blockId: string;
  /** The claim it is kept for. */
  keptFor: string;
  propertyId: string;
  roomTypeId: string;
  propertyTitle: string;
  roomTitle: string;
  kinds: number;
  from: string;
  to: string;
  since: string;
  /** Who it is for, while their booking still exists. */
  bookingId: string | null;
  guest: string | null;
}

const KINDS = sql`(select count(*)::int from room_type x where x.property_id = p.id and x.archived_at is null)`;
const GUEST = sql`trim(coalesce(br.guest_names->0->>'name', '') || ' ' || coalesce(br.guest_names->0->>'surname', ''))`;

/** Who wants the same bed, and where else they could sleep (spec 08 §8.11a). */
export class DrizzleDoubleBookingRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  async bookings(ids: readonly string[]): Promise<BookingParty[]> {
    if (ids.length === 0) return [];
    const rows = await rawRows<Omit<BookingParty, "paidMinor"> & { paid: string | number | null }>(
      this.tx,
      sql`select br.id, b.id as "bookingId", b.property_id as "propertyId", b.channex_booking_id as "channexBookingId",
          b.ota_reservation_code as reference, b.ota_name as "otaName", ${GUEST} as guest, g.language,
          coalesce((br.occupancy->>'adults')::int, 0) as adults, coalesce((br.occupancy->>'children')::int, 0) as children,
          coalesce(nullif(br.amount_minor, 0), b.total_amount_minor) as paid, b.currency,
          (select t.id from message_thread t where t.booking_id = b.id order by t.last_message_at desc nulls last, t.id limit 1) as "threadId"
        from booking_room br join booking b on b.id = br.booking_id left join guest g on g.id = b.guest_id
        where b.org_id = ${this.orgId} and br.id in (${inList(ids)})`,
    );
    return rows.map(({ paid, ...r }) => ({ ...r, paidMinor: paid === null ? null : Number(paid) }));
  }

  /** Who a booking is for, by the booking's own id. */
  async guestsOf(
    bookingIds: readonly string[],
  ): Promise<Array<{ id: string; guest: string; otaName: string | null }>> {
    if (bookingIds.length === 0) return [];
    return rawRows<{ id: string; guest: string; otaName: string | null }>(
      this.tx,
      sql`select b.id, b.ota_name as "otaName", coalesce((select ${GUEST} from booking_room br where br.booking_id = b.id order by br.id limit 1), '') as guest
        from booking b where b.org_id = ${this.orgId} and b.id in (${inList(bookingIds)})`,
    );
  }

  async calendarGuests(ids: readonly string[]): Promise<CalendarParty[]> {
    if (ids.length === 0) return [];
    const rows = await rawRows<Omit<CalendarParty, "summary"> & { summary_enc: string | null }>(
      this.tx,
      sql`select e.id, e.link_id as "linkId", l.property_id as "propertyId", l.site, l.name, e.summary_enc
        from calendar_link_entry e join calendar_link l on l.id = e.link_id
        where e.org_id = ${this.orgId} and e.id in (${inList(ids)})`,
    );
    return Promise.all(
      rows.map(async ({ summary_enc, ...r }) => ({
        ...r,
        summary: summary_enc === null ? "" : await this.crypto.open(summary_enc),
      })),
    );
  }

  async closedNights(ids: readonly string[]): Promise<BlockParty[]> {
    if (ids.length === 0) return [];
    return rawRows<{ id: string; reason: string; note: string | null }>(
      this.tx,
      sql`select id, reason, note from unit_block where org_id = ${this.orgId} and id in (${inList(ids)})`,
    );
  }

  /**
   * Listings with a room left on every night of a stay and not closed for sale, measured from
   * the listing the guest booked: the same house, the same town, or somewhere else.
   */
  async freeListings(q: {
    /** Where they booked. */
    listingId: string;
    from: string;
    /** Half-open. */
    to: string;
    /** Listings that are not an answer: the ones the double booking is about. */
    except: readonly string[];
  }): Promise<FreeListing[]> {
    const rows = await rawRows<
      Omit<FreeListing, "near" | "priceMinor"> & {
        same_house: boolean;
        same_town: boolean;
        price: string | null;
      }
    >(
      this.tx,
      sql`select rt.id as "listingId", p.id as "propertyId", p.title as "propertyTitle", rt.title as "roomTitle",
          ${KINDS} as kinds, nullif(p.address->>'city', '') as city, p.currency, rt.max_occupancy as sleeps,
          p.id = home.id as same_house, coalesce(lower(p.address->>'city') = home.city, false) as same_town, plan.price
        from room_type rt
        join property p on p.id = rt.property_id
        join (select hp.id, lower(nullif(hp.address->>'city', '')) as city from room_type h join property hp on hp.id = h.property_id
          where h.id = ${q.listingId}) home on true
        left join lateral (
          select case when count(*) filter (where d.values ? 'rate') = ${q.to}::date - ${q.from}::date
              then sum((d.values->>'rate')::bigint)::text end as price,
            bool_or(coalesce((d.values->>'stopSell')::boolean, false)) as closed
          from rate_day d where d.date >= ${q.from}::date and d.date < ${q.to}::date
            and d.rate_plan_id = (select rp.id from rate_plan rp where rp.room_type_id = rt.id and rp.archived_at is null
              and rp.parent_rate_plan_id is null order by rp.title, rp.id limit 1)
        ) plan on true
        where p.org_id = ${this.orgId} and p.archived_at is null and p.state = 'live' and rt.archived_at is null
          and rt.id <> all(array[${sql.join(
            [q.listingId, ...q.except].map((id) => sql`${id}::uuid`),
            sql`, `,
          )}])
          and coalesce(plan.closed, false) = false
          and (select count(*) from availability_day a where a.room_type_id = rt.id and a.available > 0
            and a.date >= ${q.from}::date and a.date < ${q.to}::date) = ${q.to}::date - ${q.from}::date
        order by p.title, rt.title, rt.id`,
    );
    return rows.map(({ same_house, same_town, price, ...r }) => ({
      ...r,
      near: same_house ? "same_house" : same_town ? "same_town" : "elsewhere",
      priceMinor: price === null ? null : Number(price),
    }));
  }

  /** Nights kept free for guests who were booked twice, from today on where they are. */
  async kept(nowIso: string): Promise<KeptPlace[]> {
    return rawRows<{ [K in keyof KeptPlace]: KeptPlace[K] }>(
      this.tx,
      sql`select u.id as "blockId", u.kept_for as "keptFor", u.property_id as "propertyId", u.room_type_id as "roomTypeId",
          p.title as "propertyTitle", rt.title as "roomTitle", ${KINDS} as kinds, u.date_from::text as "from",
          u.date_to::text as "to", ${ISO(sql`u.created_at`)} as since, b.id as "bookingId",
          case when b.id is null then null else ${GUEST} end as guest
        from unit_block u join property p on p.id = u.property_id join room_type rt on rt.id = u.room_type_id
        left join booking_room br on br.id = u.kept_for
        left join booking b on b.id = br.booking_id and b.status <> 'cancelled'
        where u.org_id = ${this.orgId} and u.reason = 'rebooking' and u.kept_for is not null
          and u.cancelled_at is null and u.date_to > ${todayThere(nowIso)}
        order by u.date_from, u.id`,
    );
  }
}
