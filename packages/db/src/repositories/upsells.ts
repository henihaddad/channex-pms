import {
  DIRECT_SOURCES,
  Id,
  parseStayOffers,
  type Crypto,
  type ExtraState,
  type FreeNight,
  type OfferStay,
  type StayExtraKind,
  type StayOfferSettings,
  type StaySide,
  type TaxRules,
} from "@pms/core";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { takenWithAnother } from "./availability.js";

export interface StayOfferScope {
  /** What applies to every listing without a row of its own. */
  portfolio: StayOfferSettings;
  own: ReadonlyMap<string, StayOfferSettings>;
}

/** A stay with everything the offers are worked out from. */
export interface OfferStayRow {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  guestId: string | null;
  /** The room, for the nights that come off sale; null when the booking has several. */
  roomTypeId: string | null;
  unitId: string | null;
  persons: number;
  nights: number;
  stay: OfferStay;
}

export interface StayExtraRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  bookingId: string;
  guestName: string;
  /** The channel the stay was booked on; null for a direct booking. */
  channel: string | null;
  arrivalDate: string;
  departureDate: string;
  bookingStatus: "new" | "modified" | "cancelled";
  kind: StayExtraKind;
  extraId: string | null;
  name: string | null;
  quantity: number;
  day: string | null;
  time: string | null;
  side: "before" | "after" | null;
  nightly: Record<string, number> | null;
  /** What the guest pays; the two taxes are part of it. */
  amountMinor: number;
  vatMinor: number;
  cityTaxMinor: number;
  currency: string;
  state: ExtraState;
  source: "guest" | "staff" | "api";
  closesNight: boolean;
  blockId: string | null;
  folioLineId: string | null;
  requestedAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
}

export interface NewStayExtra {
  id: string;
  propertyId: string;
  bookingId: string;
  kind: StayExtraKind;
  extraId?: string | null;
  name?: string | null;
  quantity?: number;
  day?: string | null;
  time?: string | null;
  side?: "before" | "after" | null;
  nightly?: Record<string, number> | null;
  amountMinor: number;
  vatMinor?: number;
  cityTaxMinor?: number;
  currency: string;
  state: ExtraState;
  source: "guest" | "staff" | "api";
  closesNight?: boolean;
  requestedAt: string;
}

interface NightRaw {
  date: string;
  free: boolean;
  minor: number | null;
  stop: boolean;
  edge: boolean;
}

interface RoomRaw {
  booking_id: string;
  property_id: string;
  property_title: string;
  timezone: string;
  guest_id: string | null;
  status: OfferStay["status"];
  arrival: string;
  departure: string;
  currency: string;
  sells_in: string;
  total: string | number;
  nights: number;
  ota_name: string | null;
  rooms: number;
  persons: number;
  adults: number;
  taxes: TaxRules | null;
  units: number;
  room_type_id: string;
  assigned_unit_id: string | null;
  stay_state: string | null;
  said_left: boolean;
  check_in: string;
  check_out: string;
  prev_free: number | null;
  next_free: number | null;
  leave_same: string | null;
  leave_other: string | null;
  come_same: string | null;
  come_other: string | null;
  blocked_before: boolean;
  blocked_after: boolean;
  nights_before: NightRaw[] | null;
  nights_after: NightRaw[] | null;
}

const iso = (column: SQL) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/** Free nights from the stay outwards, up to the first one that cannot be had. */
function freeNights(list: NightRaw[] | null): FreeNight[] {
  const out: FreeNight[] = [];
  for (const n of list ?? []) {
    if (!n.free || n.stop || n.minor === null || Number(n.minor) <= 0) break;
    out.push({ date: n.date, minor: Number(n.minor), edge: n.edge });
  }
  return out;
}

/** One room's neighbour on one side. Where the unit is not decided, whoever could be in it counts. */
function sideOf(
  free: number | null,
  same: string | null,
  other: string | null,
  blocked: boolean,
  nights: NightRaw[] | null,
): StaySide {
  const forSale = (free ?? 0) > 0;
  return {
    guests: same ?? (forSale ? null : other),
    blocked,
    forSale,
    nights: freeNights(nights),
  };
}

/**
 * A booking of several rooms gets one time for all of them, so the worst side counts, and
 * nothing is closed for it: only the hours that need no closed night are offered.
 */
function together(
  sides: readonly StaySide[],
  houseTime: string,
  worst: (a: string, b: string) => string,
): StaySide {
  if (sides.length === 1) return sides[0]!;
  let guests: string | null = null;
  for (const x of sides) {
    const t = x.guests ?? (x.forSale ? houseTime : null);
    if (t !== null) guests = guests === null ? t : worst(guests, t);
  }
  return { guests, blocked: sides.some((x) => x.blocked), forSale: false, nights: [] };
}

/**
 * What guests add to a stay (spec 10 §10.5a): the host's settings, the facts the offers are
 * worked out from, and what was asked for and agreed.
 */
export class DrizzleStayExtraRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  /**
   * One change at a time for a property: two neighbours asking for the same hours in the same
   * second are answered one after the other. Held until the transaction ends.
   */
  async lock(propertyId: string): Promise<void> {
    await this.tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`stay_extra:${propertyId}`}, 0))`,
    );
  }

  // ---- settings -------------------------------------------------------------------------

  async scope(): Promise<StayOfferScope> {
    const rows = await this.tx.select().from(s.stayOfferSettings);
    const own = new Map<string, StayOfferSettings>();
    let portfolio = parseStayOffers(null);
    for (const r of rows)
      if (r.propertyId === null) portfolio = parseStayOffers(r.settings);
      else own.set(r.propertyId, parseStayOffers(r.settings));
    return { portfolio, own };
  }

  async settingsFor(propertyId: string): Promise<StayOfferSettings> {
    const { portfolio, own } = await this.scope();
    return own.get(propertyId) ?? portfolio;
  }

  async saveSettings(
    propertyId: string | null,
    settings: StayOfferSettings,
    userId?: string,
  ): Promise<void> {
    const value = settings as unknown as Record<string, unknown>;
    await this.tx
      .insert(s.stayOfferSettings)
      .values({
        id: Id.next(),
        orgId: this.orgId,
        propertyId,
        settings: value,
        updatedBy: userId ?? null,
      })
      .onConflictDoUpdate({
        target: [s.stayOfferSettings.orgId, s.stayOfferSettings.propertyId],
        set: { settings: value, updatedBy: userId ?? null, updatedAt: sql`now()` },
      });
  }

  /** The listing follows the portfolio again. */
  async clearSettings(propertyId: string): Promise<void> {
    await this.tx.delete(s.stayOfferSettings).where(eq(s.stayOfferSettings.propertyId, propertyId));
  }

  // ---- the facts ------------------------------------------------------------------------

  /** One listing, or every listing that follows the portfolio. */
  private scoped(propertyId: string | null): SQL {
    return propertyId === null
      ? sql`not exists (select 1 from stay_offer_settings o where o.property_id = b.property_id)`
      : sql`b.property_id = ${propertyId}`;
  }

  /** The next arrivals, and after them the stays in the house: what the settings page previews. */
  async upcoming(
    today: string,
    days: number,
    limit: number,
    propertyId: string | null = null,
  ): Promise<string[]> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select b.id from booking b join property p on p.id = b.property_id and p.archived_at is null
          where b.status <> 'cancelled' and b.departure_date > ${today}::date
            and b.arrival_date <= ${today}::date + ${days}::int and ${this.scoped(propertyId)}
            and exists (select 1 from booking_room br where br.booking_id = b.id and br.room_type_id is not null)
          order by (b.arrival_date <= ${today}::date), b.arrival_date, b.departure_date, b.id limit ${limit}`,
    );
    return rows.map((r) => r.id);
  }

  /** Stays that ended in the last days, for the look back. */
  async recent(
    today: string,
    days: number,
    limit = 1_000,
    propertyId: string | null = null,
  ): Promise<string[]> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select b.id from booking b join property p on p.id = b.property_id and p.archived_at is null
          where b.status <> 'cancelled' and b.departure_date < ${today}::date
            and b.departure_date >= ${today}::date - ${days}::int and ${this.scoped(propertyId)}
            and exists (select 1 from booking_room br where br.booking_id = b.id and br.room_type_id is not null)
          order by b.departure_date desc, b.id limit ${limit}`,
    );
    return rows.map((r) => r.id);
  }

  /**
   * A stay nobody booked, with nobody next door, at the prices of those nights: what a host who
   * tries the autopilot out gets as an answer.
   */
  async sample(
    propertyId: string,
    arrivalDate: string,
    departureDate: string,
  ): Promise<OfferStay | null> {
    const [p] = await rawRows<{
      currency: string;
      check_in: string;
      check_out: string;
      minor: string | number | null;
      taxes: TaxRules | null;
    }>(
      this.tx,
      sql`select p.currency, es.taxes,
            coalesce((select pol.check_in_time from policy pol where pol.property_id = p.id order by pol.id limit 1), '15:00') as check_in,
            coalesce((select pol.check_out_time from policy pol where pol.property_id = p.id order by pol.id limit 1), '11:00') as check_out,
            (select round(avg((r.values ->> 'rate')::bigint)) from rate_day r join rate_plan rp on rp.id = r.rate_plan_id
              where rp.property_id = p.id and rp.parent_rate_plan_id is null and rp.archived_at is null
                and r.date >= ${arrivalDate} and r.date < ${departureDate}) as minor
          from property p left join booking_engine_settings es on es.property_id = p.id where p.id = ${propertyId}`,
    );
    if (!p) return null;
    const side: StaySide = { guests: null, blocked: false, forSale: false, nights: [] };
    return {
      status: "new",
      arrivalDate,
      departureDate,
      checkInTime: p.check_in,
      checkOutTime: p.check_out,
      currency: p.currency,
      sellsIn: p.currency,
      nightMinor: Number(p.minor ?? 0),
      checkedIn: false,
      left: false,
      channel: null,
      taxes: p.taxes ? { rules: p.taxes, adults: 2 } : null,
      before: side,
      after: side,
    };
  }

  /** The stays with these ids, each with its neighbours and the free nights beside it. */
  async stays(bookingIds: readonly string[], nights: number): Promise<OfferStayRow[]> {
    if (bookingIds.length === 0) return [];
    const ids = sql`array[${sql.join(
      bookingIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}]`;
    // a night on one side: is it free, what does it cost this party, may the stay begin or end there
    const nightList = (date: SQL, edge: SQL) => sql`(
      select jsonb_agg(jsonb_build_object(
          'date', d.day::text,
          'free', coalesce(a.available, 0) > 0 and (st.units = 1 or st.assigned_unit_id is null or not exists (
            select 1 from booking b3 join booking_room r3 on r3.booking_id = b3.id
            where b3.property_id = st.property_id and b3.status <> 'cancelled' and b3.id <> st.booking_id
              and b3.arrival_date <= d.day and b3.departure_date > d.day
              and r3.assigned_unit_id = st.assigned_unit_id and r3.checkin_date <= d.day and r3.checkout_date > d.day)),
          'minor', coalesce(
            (r.values -> 'rates' ->> st.persons::text)::bigint,
            (r.values -> 'rates' ->> least(st.persons, 2)::text)::bigint,
            (r.values ->> 'rate')::bigint),
          'stop', coalesce((r.values ->> 'stopSell')::boolean, false),
          'edge', not coalesce((${edge})::boolean, false)) order by i)
      from generate_series(1, ${nights}::int) i
      cross join lateral (select (${date})::date as day) d
      left join availability_day a on a.room_type_id = st.room_type_id and a.date = d.day
      left join rate_day r on r.rate_plan_id = st.plan_id and r.date = d.day)`;
    const covered = (day: SQL) => sql`exists (
      select 1 from unit_block k
      where k.property_id = st.property_id and k.room_type_id = st.room_type_id and k.cancelled_at is null
        and k.reason <> 'guest_extra' and k.date_from <= ${day} and k.date_to > ${day}
        and (st.units = 1 or k.unit_id = st.assigned_unit_id)) or ${takenWithAnother(sql`st.room_type_id`, day)}`;
    const rows = await rawRows<RoomRaw>(
      this.tx,
      sql`with st as (
          select b.id as booking_id, b.property_id, p.title as property_title, p.timezone,
            p.currency as sells_in, b.guest_id, b.status,
            b.arrival_date, b.departure_date, b.currency, b.total_amount_minor as total, b.ota_name,
            (b.departure_date - b.arrival_date) as nights,
            count(*) over (partition by b.id)::int as rooms,
            br.id as room_id, br.room_type_id, br.assigned_unit_id, rt.count_of_rooms as units,
            greatest(1, coalesce((br.occupancy ->> 'adults')::int, 1) + coalesce((br.occupancy ->> 'children')::int, 0)) as persons,
            greatest(1, coalesce((br.occupancy ->> 'adults')::int, 1)) as adults, es.taxes,
            coalesce(br.rate_plan_id, (select rp.id from rate_plan rp where rp.room_type_id = br.room_type_id
              and rp.archived_at is null order by rp.parent_rate_plan_id nulls first, rp.id limit 1)) as plan_id,
            ss.state as stay_state, ss.guest_left_at is not null as said_left,
            coalesce(pol.check_in_time, '15:00') as check_in, coalesce(pol.check_out_time, '11:00') as check_out
          from booking b
          join property p on p.id = b.property_id
          join booking_room br on br.booking_id = b.id
          join room_type rt on rt.id = br.room_type_id
          left join lateral (select check_in_time, check_out_time from policy
            where property_id = b.property_id order by id limit 1) pol on true
          left join stay_state ss on ss.booking_room_id = br.id
          left join booking_engine_settings es on es.property_id = b.property_id
          where b.id = any(${ids}))
        select st.booking_id, st.property_id, st.property_title, st.timezone, st.guest_id, st.status,
          st.arrival_date::text as arrival, st.departure_date::text as departure, st.currency, st.sells_in,
          st.total, st.nights,
          st.ota_name, st.rooms, st.persons, st.adults, st.taxes, st.units, st.room_type_id, st.assigned_unit_id, st.stay_state,
          st.said_left, st.check_in, st.check_out,
          prev.available as prev_free, next.available as next_free,
          lv.same as leave_same, lv.other as leave_other, cm.same as come_same, cm.other as come_other,
          (${covered(sql`st.arrival_date - 1`)}) as blocked_before,
          (${covered(sql`st.departure_date`)}) as blocked_after,
          ${nightList(sql`st.arrival_date - i`, sql`r.values ->> 'closedToArrival'`)} as nights_before,
          ${nightList(sql`st.departure_date + (i - 1)`, sql`r.values ->> 'closedToDeparture'`)} as nights_after
        from st
        left join availability_day prev on prev.room_type_id = st.room_type_id and prev.date = st.arrival_date - 1
        left join availability_day next on next.room_type_id = st.room_type_id and next.date = st.departure_date
        left join lateral (
          select max(n.t) filter (where n.same) as same, max(n.t) filter (where not n.same) as other from (
            select coalesce(x.time, st.check_out) as t,
              (st.units = 1 or coalesce(r2.assigned_unit_id = st.assigned_unit_id, false)) as same
            from booking b2
            join booking_room r2 on r2.booking_id = b2.id and r2.room_type_id = st.room_type_id and r2.checkout_date = st.arrival_date
            left join stay_extra x on x.booking_id = b2.id and x.kind = 'late_check_out' and x.state = 'confirmed' and x.day = r2.checkout_date
            where b2.property_id = st.property_id and b2.status <> 'cancelled' and b2.id <> st.booking_id
              and b2.arrival_date < st.arrival_date and b2.arrival_date > st.arrival_date - 400
              and (st.units = 1 or st.assigned_unit_id is null or r2.assigned_unit_id is null or r2.assigned_unit_id = st.assigned_unit_id)) n) lv on true
        left join lateral (
          select min(n.t) filter (where n.same) as same, min(n.t) filter (where not n.same) as other from (
            select coalesce(x.time, st.check_in) as t,
              (st.units = 1 or coalesce(r2.assigned_unit_id = st.assigned_unit_id, false)) as same
            from booking b2
            join booking_room r2 on r2.booking_id = b2.id and r2.room_type_id = st.room_type_id and r2.checkin_date = st.departure_date
            left join stay_extra x on x.booking_id = b2.id and x.kind = 'early_check_in' and x.state = 'confirmed' and x.day = r2.checkin_date
            where b2.property_id = st.property_id and b2.status <> 'cancelled' and b2.id <> st.booking_id
              and b2.arrival_date <= st.departure_date and b2.departure_date > st.departure_date
              and b2.arrival_date > st.departure_date - 400
              and (st.units = 1 or st.assigned_unit_id is null or r2.assigned_unit_id is null or r2.assigned_unit_id = st.assigned_unit_id)) n) cm on true
        order by st.booking_id, st.room_id`,
    );
    const byBooking = new Map<string, RoomRaw[]>();
    for (const r of rows) byBooking.set(r.booking_id, [...(byBooking.get(r.booking_id) ?? []), r]);
    return bookingIds.flatMap((id): OfferStayRow[] => {
      const rooms = byBooking.get(id);
      const b = rooms?.[0];
      if (!rooms || !b) return [];
      const direct = DIRECT_SOURCES.includes(b.ota_name ?? "direct");
      const one = rooms.length === 1;
      return [
        {
          bookingId: b.booking_id,
          propertyId: b.property_id,
          propertyTitle: b.property_title,
          timezone: b.timezone,
          guestId: b.guest_id,
          roomTypeId: one ? b.room_type_id : null,
          unitId: one ? b.assigned_unit_id : null,
          persons: rooms.reduce((a, r) => a + r.persons, 0),
          nights: Math.max(1, b.nights),
          stay: {
            status: b.status,
            arrivalDate: b.arrival,
            departureDate: b.departure,
            checkInTime: b.check_in,
            checkOutTime: b.check_out,
            currency: b.currency,
            sellsIn: b.sells_in,
            nightMinor: Math.floor(Number(b.total) / Math.max(1, b.nights)),
            checkedIn: b.stay_state === "checked_in" || b.stay_state === "checked_out",
            left: b.stay_state === "checked_out" || b.said_left,
            channel: direct ? null : b.ota_name,
            taxes:
              direct && b.taxes
                ? { rules: b.taxes, adults: rooms.reduce((a, r) => a + r.adults, 0) }
                : null,
            before: together(
              rooms.map((r) =>
                sideOf(r.prev_free, r.leave_same, r.leave_other, r.blocked_before, r.nights_before),
              ),
              b.check_out,
              (x, y) => (x > y ? x : y),
            ),
            after: together(
              rooms.map((r) =>
                sideOf(r.next_free, r.come_same, r.come_other, r.blocked_after, r.nights_after),
              ),
              b.check_in,
              (x, y) => (x < y ? x : y),
            ),
          },
        },
      ];
    });
  }

  /** First names, for a list that says whose stay it is. */
  async firstNames(guestIds: readonly string[]): Promise<Map<string, string>> {
    if (guestIds.length === 0) return new Map<string, string>();
    const rows = await rawRows<{ id: string; name_enc: string | null }>(
      this.tx,
      sql`select id, name_enc from guest where id = any(array[${sql.join(
        guestIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}])`,
    );
    return new Map(
      await Promise.all(
        rows.map(async (r): Promise<[string, string]> => [
          r.id,
          r.name_enc ? await this.crypto.open(r.name_enc) : "",
        ]),
      ),
    );
  }

  // ---- what was asked for and agreed ------------------------------------------------------

  private async rows(where: SQL, order: SQL, limit: number): Promise<StayExtraRow[]> {
    const rows = await rawRows<
      Omit<StayExtraRow, "guestName" | "amountMinor" | "vatMinor" | "cityTaxMinor" | "channel"> & {
        name_enc: string | null;
        surname_enc: string | null;
        amount: string | number;
        vat: string | number;
        city: string | number;
        ota: string | null;
      }
    >(
      this.tx,
      sql`select x.id, x.property_id as "propertyId", p.title as "propertyTitle", p.timezone, x.booking_id as "bookingId",
            g.name_enc, g.surname_enc, b.ota_name as ota, b.arrival_date::text as "arrivalDate",
            b.departure_date::text as "departureDate", b.status as "bookingStatus", x.kind, x.extra_id as "extraId",
            x.name, x.quantity, x.day::text as day, x.time, x.side, x.nightly, x.amount_minor as amount,
            x.vat_minor as vat, x.city_tax_minor as city, x.currency,
            x.state, x.source, x.closes_night as "closesNight", x.block_id as "blockId", x.folio_line_id as "folioLineId",
            ${iso(sql`x.requested_at`)} as "requestedAt", ${iso(sql`x.decided_at`)} as "decidedAt", u.name as "decidedByName"
          from stay_extra x join booking b on b.id = x.booking_id join property p on p.id = x.property_id
          left join guest g on g.id = b.guest_id left join "user" u on u.id = x.decided_by
          where ${where} order by ${order} limit ${limit}`,
    );
    return Promise.all(
      rows.map(async ({ name_enc, surname_enc, amount, vat, city, ota, ...r }) => ({
        ...r,
        amountMinor: Number(amount),
        vatMinor: Number(vat),
        cityTaxMinor: Number(city),
        channel: DIRECT_SOURCES.includes(ota ?? "direct") ? null : ota,
        guestName: [
          name_enc ? await this.crypto.open(name_enc) : "",
          surname_enc ? await this.crypto.open(surname_enc) : "",
        ]
          .join(" ")
          .trim(),
      })),
    );
  }

  /** Requests nobody has answered, the stay that comes first on top. */
  async open(limit = 100): Promise<StayExtraRow[]> {
    return this.rows(
      sql`x.state = 'requested'`,
      sql`coalesce(x.day, b.arrival_date), x.requested_at`,
      limit,
    );
  }

  async openCount(): Promise<number> {
    const [r] = await rawRows<{ n: number }>(
      this.tx,
      sql`select count(*)::int as n from stay_extra where state = 'requested'`,
    );
    return r?.n ?? 0;
  }

  /**
   * Nights that were agreed for a booking of a channel and are not in it yet: the host has to
   * change the dates there, and until they come back the calendar does not know.
   */
  async toChangeOnChannel(today: string): Promise<StayExtraRow[]> {
    const rows = await this.rows(
      sql`x.state = 'confirmed' and x.kind = 'extra_night' and b.status <> 'cancelled' and b.departure_date >= ${today}::date
          and x.day = case when x.side = 'before' then b.arrival_date else b.departure_date end`,
      sql`b.arrival_date, x.id`,
      50,
    );
    return rows.filter((r) => r.channel !== null);
  }

  async forBooking(bookingId: string): Promise<StayExtraRow[]> {
    return this.rows(sql`x.booking_id = ${bookingId}`, sql`x.requested_at, x.id`, 100);
  }

  /** Everything that was answered or agreed since a moment, newest first. */
  async since(sinceIso: string, limit = 50): Promise<StayExtraRow[]> {
    return this.rows(
      sql`x.state <> 'requested' and coalesce(x.decided_at, x.requested_at) >= ${sinceIso}`,
      sql`coalesce(x.decided_at, x.requested_at) desc, x.id`,
      limit,
    );
  }

  async get(id: string): Promise<StayExtraRow | null> {
    return (await this.rows(sql`x.id = ${id}`, sql`x.id`, 1))[0] ?? null;
  }

  /** What was agreed since a moment, by kind and currency. */
  async sold(
    sinceIso: string,
  ): Promise<Array<{ kind: StayExtraKind; currency: string; count: number; minor: number }>> {
    const rows = await rawRows<{
      kind: StayExtraKind;
      currency: string;
      count: number;
      minor: string | number;
    }>(
      this.tx,
      sql`select kind, currency, count(*)::int as count, sum(amount_minor)::bigint as minor from stay_extra
          where state = 'confirmed' and coalesce(decided_at, requested_at) >= ${sinceIso}
          group by kind, currency order by sum(amount_minor) desc`,
    );
    return rows.map((r) => ({ ...r, minor: Number(r.minor) }));
  }

  async insert(e: NewStayExtra): Promise<void> {
    await this.tx.insert(s.stayExtra).values({
      id: e.id,
      orgId: this.orgId,
      propertyId: e.propertyId,
      bookingId: e.bookingId,
      kind: e.kind,
      extraId: e.extraId ?? null,
      name: e.name ?? null,
      quantity: e.quantity ?? 1,
      day: e.day ?? null,
      time: e.time ?? null,
      side: e.side ?? null,
      nightly: e.nightly ?? null,
      amountMinor: e.amountMinor,
      vatMinor: e.vatMinor ?? 0,
      cityTaxMinor: e.cityTaxMinor ?? 0,
      currency: e.currency,
      state: e.state,
      source: e.source,
      closesNight: e.closesNight ?? false,
      requestedAt: e.requestedAt,
    });
  }

  async update(
    id: string,
    p: Partial<{
      state: ExtraState;
      decidedAt: string;
      decidedBy: string | null;
      blockId: string | null;
      folioLineId: string | null;
      closesNight: boolean;
      amountMinor: number;
    }>,
  ): Promise<void> {
    await this.tx
      .update(s.stayExtra)
      .set({ ...p, updatedAt: sql`now()` })
      .where(eq(s.stayExtra.id, id));
  }

  /**
   * The hours an access code works in, moved in place. The code stays the same: the guest may
   * have written it down already.
   */
  async moveCredential(id: string, window: { validFrom: string; validTo: string }): Promise<void> {
    await this.tx
      .update(s.accessCredential)
      .set({ validFrom: window.validFrom, validTo: window.validTo })
      .where(and(eq(s.accessCredential.id, id), isNull(s.accessCredential.revokedAt)));
  }
}

/** The time agreed for a stay on this day, as a value inside a query; null when none is. */
export const AGREED_TIME = (
  kind: "early_check_in" | "late_check_out",
  bookingId: SQL,
  day: SQL,
): SQL =>
  sql`(select x.time from stay_extra x where x.booking_id = ${bookingId} and x.kind = ${kind}
        and x.state = 'confirmed' and x.day = ${day} limit 1)`;

/** The times agreed for a stay on its own arrival and departure day (null: the house times). */
export async function agreedTimesFor(
  tx: Tx,
  bookingId: string,
): Promise<{ checkIn: string | null; checkOut: string | null }> {
  const [r] = await rawRows<{ check_in: string | null; check_out: string | null }>(
    tx,
    sql`select ${AGREED_TIME("early_check_in", sql`b.id`, sql`b.arrival_date`)} as check_in,
          ${AGREED_TIME("late_check_out", sql`b.id`, sql`b.departure_date`)} as check_out
        from booking b where b.id = ${bookingId}`,
  );
  return { checkIn: r?.check_in ?? null, checkOut: r?.check_out ?? null };
}
