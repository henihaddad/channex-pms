import {
  BOOKING_WINDOWS,
  bookingReference,
  byText,
  localTime,
  medianFirstResponseMinutes,
  providerCode,
  shiftDate,
  type Crypto,
} from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import { dayThere, onDaysThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";
import { comesSql, nobodyCameSql } from "./absent.js";
import { ofListings, type FactScope } from "./analytics.js";
import { BOOKED_AT } from "./booked-at.js";
import { providerCodeSql } from "./channel-name.js";
import { PERSON } from "./guest-writing.js";
import { WHOLES } from "./inventory.js";
import { DrizzleMessagingRepository } from "./messaging.js";
import { moneyInSql } from "./money.js";
import { ARRIVAL_HOUR, openWishes, SEALED_WISHES, type SealedWishes } from "./told.js";

const num = (v: unknown): number => Number(v ?? 0);

/** Days in [from, to), of which listings. */
export type ReportSpan = { from: string; to: string } & FactScope;

/** Everything about one reservation that a list of reservations repeats. */
interface BookingLine {
  bookingId: string;
  propertyTitle: string;
  channel: string;
  /** The code the guest has: the channel's, else our own. */
  reference: string;
}

export interface StayLine extends BookingLine {
  /** The unit somebody gave them, else the kind of room they booked. */
  unit: string | null;
  /** Null when the reader may not see guests' names. */
  guest: string | null;
  guests: number;
  arrival: string;
  departure: string;
  nights: number;
  /** When they said they come, "HH:MM". */
  arrivalTime: string | null;
  /** What they asked for; null like the name, and for a stay that is not about to begin. */
  wishes: string | null;
  state: string;
}

export interface CancelledLine extends BookingLine {
  cancelledOn: string;
  arrival: string;
  nights: number;
  daysBefore: number;
  valueMinor: number;
  currency: string;
}

export interface CommissionLine extends BookingLine {
  arrival: string;
  bookedOn: string;
  totalMinor: number;
  /** What the channel said it takes; null when it said nothing. */
  reportedMinor: number | null;
  currency: string;
}

export interface InvoiceLine {
  number: string;
  kind: string;
  issuedOn: string;
  propertyTitle: string;
  bookingId: string | null;
  reference: string | null;
  guest: string | null;
  vatMinor: number;
  cityTaxMinor: number;
  totalMinor: number;
  currency: string;
}

export interface CityTaxLine {
  propertyId: string;
  propertyTitle: string;
  channel: string;
  currency: string;
  stays: number;
  adults: number;
  children: number;
  adultNights: number;
  childNights: number;
  hereMinor: number;
  channelMinor: number;
}

type WindowColumn = (typeof BOOKING_WINDOWS)[number]["column"];
export interface BookingWindowLine {
  /** Null for all the channels together. */
  channel: string | null;
  reservations: number;
  windows: Record<WindowColumn, number>;
  medianDays: number | null;
}

const PEOPLE = {
  adults: sql.raw(`coalesce((br.occupancy->>'adults')::int, 1)`),
  children: sql.raw(
    `(coalesce((br.occupancy->>'children')::int, 0) + coalesce((br.occupancy->>'infants')::int, 0))`,
  ),
};
/** When the guest of booking `b` said they come, else the hour that was agreed with them. */
const COMES_AT = sql`coalesce(${ARRIVAL_HOUR}, left(b.agreed_checkin, 5))`;
/** The channel of booking `b`, as the figures keep it. */
const CHANNEL = providerCodeSql(sql`b.ota_name`);
/** Channex writes `city_tax` for a tax the guest pays here and "City Tax" for one the channel took. */
const IS_CITY_TAX = sql.raw(
  `(regexp_replace(lower(coalesce(t->>'type', '')), '[^a-z]', '', 'g') = 'citytax' or (t->>'type' is null and t->>'name' ~* '(city|tourist)'))`,
);

/**
 * The lists of the report catalogue that are more than sums of facts (spec 11 §11.3). Days are the
 * property's own, amounts keep their currency, and a guest's name is only opened for somebody who
 * may read it.
 */
export class DrizzleReportRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
    private readonly names: boolean,
  ) {}

  private of(alias: string, f: FactScope): SQL {
    return ofListings(alias, this.orgId, f);
  }

  /** The name on the room, else the one of the guest who booked. */
  private async nameOf(r: {
    guest_names: Array<{ name?: string; surname?: string }> | null;
    name_enc: string | null;
    surname_enc: string | null;
  }): Promise<string | null> {
    if (!this.names) return null;
    const first = r.guest_names?.[0];
    const named = `${first?.name ?? ""} ${first?.surname ?? ""}`.trim();
    if (named) return named;
    const open = (sealed: string | null) => (sealed ? this.crypto.open(sealed) : "");
    return `${await open(r.name_enc)} ${await open(r.surname_enc)}`.trim() || null;
  }

  async titles(): Promise<Map<string, string>> {
    const rows = await rawRows<{ id: string; title: string }>(
      this.tx,
      sql`select id, title from property where org_id = ${this.orgId}`,
    );
    return new Map(rows.map((r) => [r.id, r.title]));
  }

  /** Who arrives, who leaves or who stays, one line per room: a party of two rooms needs two keys. */
  async stays(which: "arriving" | "leaving" | "staying", f: ReportSpan): Promise<StayLine[]> {
    const when = {
      arriving: sql`br.checkin_date >= ${f.from} and br.checkin_date < ${f.to}`,
      leaving: sql`br.checkout_date >= ${f.from} and br.checkout_date < ${f.to}`,
      // whoever never came is on the list of arrivals, and in no room
      staying: sql`br.checkin_date < ${f.to} and br.checkout_date > ${f.from} and ${comesSql()}`,
    }[which];
    const order =
      which === "leaving" ? sql`br.checkout_date` : sql`br.checkin_date, arrival_time nulls last`;
    const asked = which === "arriving" && this.names ? SEALED_WISHES : sql`null::jsonb`;
    const rows = await rawRows<{
      id: string;
      property: string;
      unit: string | null;
      guest_names: Array<{ name?: string; surname?: string }> | null;
      name_enc: string | null;
      surname_enc: string | null;
      guests: number;
      arrival: string;
      departure: string;
      nights: number;
      arrival_time: string | null;
      wishes: SealedWishes | null;
      channel: string;
      code: string | null;
      state: string;
    }>(
      this.tx,
      sql`select b.id, p.title as property, coalesce(u.name, rt.title) as unit, br.guest_names, g.name_enc, g.surname_enc,
                 ${PEOPLE.adults} + ${PEOPLE.children} as guests, br.checkin_date::text as arrival, br.checkout_date::text as departure,
                 br.checkout_date - br.checkin_date as nights, ${COMES_AT} as arrival_time, ${asked} as wishes, ${CHANNEL} as channel, b.ota_reservation_code as code,
                 coalesce(ss.state, 'expected') as state
          from booking b join booking_room br on br.booking_id = b.id join property p on p.id = b.property_id
          left join room_type rt on rt.id = br.room_type_id left join unit u on u.id = br.assigned_unit_id
          left join stay_state ss on ss.booking_room_id = br.id
          -- looked up one by one: joined, the database reads everybody's guests for every stay
          left join lateral (select x.name_enc, x.surname_enc from guest x where x.id = b.guest_id offset 0) g on true
          where b.org_id = ${this.orgId} and b.status <> 'cancelled' and ${when} ${this.of("b", f)}
          order by ${order}, p.title, unit, b.id, br.id`,
    );
    const out: StayLine[] = [];
    for (const r of rows) {
      const { booking, form } = await openWishes(this.crypto, r.wishes);
      out.push({
        bookingId: r.id,
        propertyTitle: r.property,
        unit: r.unit,
        guest: await this.nameOf(r),
        guests: num(r.guests),
        arrival: r.arrival,
        departure: r.departure,
        nights: num(r.nights),
        arrivalTime: r.arrival_time,
        wishes: [...booking, ...form].join("; ") || null,
        channel: r.channel,
        reference: r.code ?? bookingReference(r.id),
        state: r.state,
      });
    }
    return out;
  }

  /** Nights and revenue per kind of room: the nights the other reports count, split by where they were slept. */
  async roomTypes(f: ReportSpan): Promise<
    Array<{
      propertyId: string;
      propertyTitle: string;
      roomType: string;
      currency: string;
      nights: number;
      revenueMinor: number;
    }>
  > {
    const rows = await rawRows<{
      property_id: string;
      property: string;
      room_type: string;
      currency: string;
      nights: number;
      revenue: number;
    }>(
      this.tx,
      sql`with ${WHOLES},
          slept as materialized (
            select d.property_id, d.room_type_id, k.currency, count(*) as nights, sum(d.amount_minor) as revenue
            from fact_room_night k join booking_room br on br.booking_id = k.booking_id and ${comesSql()} join booking_room_day d on d.booking_room_id = br.id and d.date = k.date and d.status = 'confirmed'
            where k.org_id = ${this.orgId} and k.status = 'confirmed' and k.date >= ${f.from} and k.date < ${f.to} ${this.of("d", f)} group by 1, 2, 3)
          select p.id as property_id, p.title as property, rt.title as room_type, s.currency, (s.nights * coalesce(w.rooms, 1))::bigint as nights, s.revenue::bigint as revenue
          from slept s join property p on p.id = s.property_id join room_type rt on rt.id = s.room_type_id left join whole w on w.id = s.room_type_id
          order by p.title, p.id, s.revenue desc, rt.title, rt.id`,
    );
    return rows.map((r) => ({
      propertyId: r.property_id,
      propertyTitle: r.property,
      roomType: r.room_type,
      currency: r.currency,
      nights: num(r.nights),
      revenueMinor: num(r.revenue),
    }));
  }

  /** How long before arrival guests booked, of the reservations made in these days and still standing. */
  async bookingWindows(f: ReportSpan): Promise<BookingWindowLine[]> {
    const windows = sql.join(
      BOOKING_WINDOWS.map((w) => {
        const from = w.from === null ? sql`true` : sql`k.lead_days >= ${w.from}`;
        const to = w.to === null ? sql`true` : sql`k.lead_days <= ${w.to}`;
        return sql`count(*) filter (where ${from} and ${to})::int as ${sql.raw(w.column)}`;
      }),
      sql`, `,
    );
    const rows = await rawRows<
      { channel: string | null; n: number; median: number | null } & Record<WindowColumn, number>
    >(
      this.tx,
      sql`select k.channel, count(*)::int as n, percentile_cont(0.5) within group (order by greatest(k.lead_days, 0)) as median, ${windows}
          from fact_booking k where k.org_id = ${this.orgId} and k.status <> 'cancelled' and k.booked_date >= ${f.from} and k.booked_date < ${f.to} ${this.of("k", f)}
          group by grouping sets ((k.channel), ()) order by n desc, k.channel`,
    );
    return rows.map((r) => ({
      channel: r.channel,
      reservations: num(r.n),
      windows: Object.fromEntries(
        BOOKING_WINDOWS.map((w) => [w.column, num(r[w.column])]),
      ) as Record<WindowColumn, number>,
      medianDays: r.median === null ? null : num(r.median),
    }));
  }

  async cancelled(f: ReportSpan): Promise<CancelledLine[]> {
    const rows = await rawRows<{
      id: string;
      property: string;
      channel: string;
      code: string | null;
      cancelled: string;
      arrival: string;
      nights: number;
      days_before: number;
      value: number;
      currency: string;
    }>(
      this.tx,
      sql`select k.booking_id as id, p.title as property, k.channel, b.ota_reservation_code as code, k.cancelled_date::text as cancelled, k.arrival_date::text as arrival, k.nights,
                 k.arrival_date - k.cancelled_date as days_before, k.currency,
                 coalesce((select sum(d.amount_minor) from booking_room br join booking_room_day d on d.booking_room_id = br.id where br.booking_id = k.booking_id), 0)::bigint as value
          from fact_booking k join booking b on b.id = k.booking_id join property p on p.id = k.property_id
          where k.org_id = ${this.orgId} and k.cancelled_date >= ${f.from} and k.cancelled_date < ${f.to} ${this.of("k", f)}
          order by k.cancelled_date desc, k.arrival_date, p.title, k.booking_id`,
    );
    return rows.map((r) => ({
      bookingId: r.id,
      propertyTitle: r.property,
      channel: r.channel,
      reference: r.code ?? bookingReference(r.id),
      cancelledOn: r.cancelled,
      arrival: r.arrival,
      nights: num(r.nights),
      daysBefore: num(r.days_before),
      valueMinor: num(r.value),
      currency: r.currency,
    }));
  }

  /**
   * Every standing reservation of a channel by arrival, with what the channel said it takes. A guest
   * who never came is in it for as long as the channel has not been told: it wants its money.
   */
  async commissions(f: ReportSpan): Promise<CommissionLine[]> {
    const rows = await rawRows<{
      id: string;
      property: string;
      channel: string;
      code: string | null;
      arrival: string;
      booked: string;
      total: number;
      reported: number | null;
      currency: string;
    }>(
      this.tx,
      sql`select k.booking_id as id, p.title as property, k.channel, b.ota_reservation_code as code, k.arrival_date::text as arrival, k.booked_date::text as booked,
                 k.total_minor as total, nullif(b.ota_commission_minor, 0) as reported, k.currency
          from fact_booking k join booking b on b.id = k.booking_id join property p on p.id = k.property_id
          where k.org_id = ${this.orgId} and b.status <> 'cancelled' and k.channel <> 'direct' and k.arrival_date >= ${f.from} and k.arrival_date < ${f.to} ${this.of("k", f)}
          order by k.arrival_date, p.title, k.booking_id`,
    );
    return rows.map((r) => ({
      bookingId: r.id,
      propertyTitle: r.property,
      channel: r.channel,
      reference: r.code ?? bookingReference(r.id),
      arrival: r.arrival,
      bookedOn: r.booked,
      totalMinor: num(r.total),
      reportedMinor: r.reported === null ? null : num(r.reported),
      currency: r.currency,
    }));
  }

  /** Money that moved, by how it moved. A refused, pending or merely held amount did not. */
  async payments(f: ReportSpan): Promise<
    Array<{
      method: string;
      currency: string;
      payments: number;
      receivedMinor: number;
      givenBackMinor: number;
    }>
  > {
    const rows = await rawRows<{
      method: string;
      currency: string;
      n: number;
      received: number;
      given: number;
    }>(
      this.tx,
      sql`select pm.method, f.currency, count(*)::int as n, sum(greatest(x.minor, 0))::bigint as received, sum(least(x.minor, 0))::bigint as given
          from payment pm join folio f on f.id = pm.folio_id join property p on p.id = f.property_id cross join lateral (select ${moneyInSql("pm")} as minor) x
          where f.org_id = ${this.orgId} and x.minor <> 0 and ${onDaysThere(sql`pm.received_at`, f.from, f.to)} ${this.of("f", f)}
          group by 1, 2 order by 2, received desc, 1`,
    );
    return rows.map((r) => ({
      method: r.method,
      currency: r.currency,
      payments: num(r.n),
      receivedMinor: num(r.received),
      givenBackMinor: num(r.given),
    }));
  }

  /**
   * What a town asks for: stays that ended, who slept there and how many nights, and the tax on them.
   * The tax charged here is on the guest's bill; before it is written there, what the channel says the
   * guest pays on the spot stands for it. What a channel took from the guest itself is beside it.
   */
  async cityTax(f: ReportSpan): Promise<CityTaxLine[]> {
    const rows = await rawRows<{
      property_id: string;
      property: string;
      channel: string;
      currency: string;
      stays: number;
      adults: number;
      children: number;
      adult_nights: number;
      child_nights: number;
      here: number;
      channel_took: number;
    }>(
      this.tx,
      sql`with stays as (
            select b.id, b.property_id, b.currency, ${CHANNEL} as channel, b.last_revision_id,
                   sum(${PEOPLE.adults}) as adults, sum(${PEOPLE.children}) as children,
                   sum(${PEOPLE.adults} * (br.checkout_date - br.checkin_date)) as adult_nights, sum(${PEOPLE.children} * (br.checkout_date - br.checkin_date)) as child_nights
            from booking b join booking_room br on br.booking_id = b.id
            where b.org_id = ${this.orgId} and b.status <> 'cancelled' and br.checkout_date >= ${f.from} and br.checkout_date < ${f.to} and ${comesSql()} ${this.of("b", f)}
            group by b.id),
          said as (
            select s.id, sum(round((t->>'amount')::numeric)) filter (where not coalesce((t->>'withheldByOta')::boolean, false)) as here,
                   sum(round((t->>'amount')::numeric)) filter (where (t->>'withheldByOta')::boolean) as took
            from stays s join booking_revision r on r.booking_id = s.id and r.channex_revision_id = s.last_revision_id::text
            cross join lateral jsonb_array_elements(coalesce(r.normalised->'taxes', '[]'::jsonb)) t where ${IS_CITY_TAX} group by s.id),
          billed as (
            select s.id, sum(l.amount_minor) as minor from stays s join folio fo on fo.booking_id = s.id and fo.currency = s.currency
            join folio_line l on l.folio_id = fo.id and l.kind = 'tourist_tax' group by s.id)
          select p.id as property_id, p.title as property, s.channel, s.currency, count(*)::int as stays, sum(s.adults)::int as adults, sum(s.children)::int as children,
                 sum(s.adult_nights)::int as adult_nights, sum(s.child_nights)::int as child_nights,
                 sum(coalesce(x.minor, y.here, 0))::bigint as here, sum(coalesce(y.took, 0))::bigint as channel_took
          from stays s join property p on p.id = s.property_id left join billed x on x.id = s.id left join said y on y.id = s.id
          group by p.id, s.channel, s.currency order by p.title, p.id, stays desc, s.channel`,
    );
    return rows.map((r) => ({
      propertyId: r.property_id,
      propertyTitle: r.property,
      channel: r.channel,
      currency: r.currency,
      stays: num(r.stays),
      adults: num(r.adults),
      children: num(r.children),
      adultNights: num(r.adult_nights),
      childNights: num(r.child_nights),
      hereMinor: num(r.here),
      channelMinor: num(r.channel_took),
    }));
  }

  async invoices(f: ReportSpan): Promise<InvoiceLine[]> {
    const rows = await rawRows<{
      number: string;
      kind: string;
      issued: string;
      property: string;
      booking_id: string | null;
      code: string | null;
      guest_names: Array<{ name?: string; surname?: string }> | null;
      name_enc: string | null;
      surname_enc: string | null;
      vat: number;
      city: number;
      total: number;
      currency: string;
    }>(
      this.tx,
      sql`select i.number, i.kind, ${dayThere(sql`i.issued_at`)}::text as issued, p.title as property, b.id as booking_id, b.ota_reservation_code as code,
                 null::jsonb as guest_names, g.name_enc, g.surname_enc, coalesce(x.vat, 0)::bigint as vat, coalesce(x.city, 0)::bigint as city, i.total_minor as total, i.currency
          from invoice i join property p on p.id = i.property_id left join folio fo on fo.id = i.folio_id left join booking b on b.id = fo.booking_id left join guest g on g.id = b.guest_id
          left join lateral (select sum(l.amount_minor) filter (where l.kind = 'tax') as vat, sum(l.amount_minor) filter (where l.kind = 'tourist_tax') as city from folio_line l where l.invoice_id = i.id) x on true
          where i.org_id = ${this.orgId} and ${onDaysThere(sql`i.issued_at`, f.from, f.to)} ${this.of("i", f)}
          order by i.issued_at, p.title, i.number`,
    );
    const out: InvoiceLine[] = [];
    for (const r of rows)
      out.push({
        number: r.number,
        kind: r.kind,
        issuedOn: r.issued,
        propertyTitle: r.property,
        bookingId: r.booking_id,
        reference: r.booking_id ? (r.code ?? bookingReference(r.booking_id)) : null,
        guest: await this.nameOf(r),
        vatMinor: num(r.vat),
        cityTaxMinor: num(r.city),
        totalMinor: num(r.total),
        currency: r.currency,
      });
    return out;
  }

  /** Every statement whose month begins in these days; whether it agrees is `statementReconciliation`. */
  async statements(f: ReportSpan): Promise<
    Array<{
      statementId: string;
      month: string;
      owner: string;
      propertyTitle: string;
      state: string;
      billedMinor: number;
      netDueMinor: number;
      currency: string;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      month: string;
      owner: string;
      property: string;
      state: string;
      billed: number;
      net: number;
      currency: string;
    }>(
      this.tx,
      sql`select st.id, to_char(st.period_from, 'YYYY-MM') as month, o.name as owner, p.title as property, st.state, st.currency, coalesce((st.totals->>'netDue')::bigint, 0) as net,
                 coalesce((select sum(l.amount_minor) from owner_statement_line l where l.statement_id = st.id and l.kind = 'booking_revenue'), 0)::bigint as billed
          from owner_statement st join owner o on o.id = st.owner_id join property p on p.id = st.property_id
          where st.org_id = ${this.orgId} and st.state <> 'void' and st.period_from >= ${f.from} and st.period_from < ${f.to} ${this.of("st", f)}
          order by st.period_from desc, o.name, p.title, st.id`,
    );
    return rows.map((r) => ({
      statementId: r.id,
      month: r.month,
      owner: r.owner,
      propertyTitle: r.property,
      state: r.state,
      billedMinor: num(r.billed),
      netDueMinor: num(r.net),
      currency: r.currency,
    }));
  }

  /** What the channels refused or warned about, per day and listing. */
  async channelTrouble(
    f: ReportSpan,
  ): Promise<
    Array<{ day: string; propertyId: string; propertyTitle: string; type: string; times: number }>
  > {
    const rows = await rawRows<{
      day: string;
      property_id: string;
      property: string;
      type: string;
      n: number;
    }>(
      this.tx,
      sql`select ${dayThere(sql`e.occurred_at`)}::text as day, p.id as property_id, p.title as property, e.type, count(*)::int as n
          from channel_event e join property p on p.id = e.property_id
          where e.org_id = ${this.orgId} and ${onDaysThere(sql`e.occurred_at`, f.from, f.to)} ${this.of("e", f)}
          group by 1, p.id, e.type order by 1 desc, p.title, n desc, e.type`,
    );
    return rows.map((r) => ({
      day: r.day,
      propertyId: r.property_id,
      propertyTitle: r.property,
      type: r.type,
      times: num(r.n),
    }));
  }

  /** Reservations a channel sent for a room or a rate we did not know, whether or not they have one now. */
  async unmatched(f: ReportSpan): Promise<
    Array<
      BookingLine & {
        receivedOn: string;
        arrival: string;
        state: "waiting" | "solved" | "cancelled";
      }
    >
  > {
    const rows = await rawRows<{
      id: string;
      received: string;
      property: string;
      channel: string;
      code: string | null;
      arrival: string;
      state: "waiting" | "solved" | "cancelled";
    }>(
      this.tx,
      sql`select b.id, x.received::text as received, p.title as property, x.channel, b.ota_reservation_code as code, b.arrival_date::text as arrival,
                 case when b.mapping_state = 'mapped' then 'solved' when b.status = 'cancelled' then 'cancelled' else 'waiting' end as state
          from booking b join property p on p.id = b.property_id
          cross join lateral (select ${CHANNEL} as channel,
            ${dayThere(sql`coalesce((select min(r.received_at) from booking_revision r where r.booking_id = b.id), ${BOOKED_AT})`)} as received offset 0) x
          where b.org_id = ${this.orgId} and x.received >= ${f.from} and x.received < ${f.to} ${this.of("b", f)}
            and (b.mapping_state <> 'mapped' or (x.channel <> 'direct' and exists (
              select 1 from booking_revision r cross join lateral jsonb_array_elements(coalesce(r.normalised->'rooms', '[]'::jsonb)) room
              where r.booking_id = b.id and r.revision_type = 'new' and (room->>'roomTypeId' is null or room->>'ratePlanId' is null))))
          order by x.received desc, p.title, b.id`,
    );
    return rows.map((r) => ({
      bookingId: r.id,
      propertyTitle: r.property,
      channel: r.channel,
      reference: r.code ?? bookingReference(r.id),
      receivedOn: r.received,
      arrival: r.arrival,
      state: r.state,
    }));
  }

  /** Guests with a stay that begins in these days who stayed more than once, and how many there were in all. */
  async returning(f: ReportSpan): Promise<{
    guests: number;
    rows: Array<{
      guest: string | null;
      stays: number;
      nights: number;
      firstStay: string;
      lastStay: string;
    }>;
  }> {
    const rows = await rawRows<{
      guests: number;
      guest_names: null;
      name_enc: string | null;
      surname_enc: string | null;
      stays: number | null;
      nights: number;
      first: string;
      last: string;
    }>(
      this.tx,
      sql`with every as materialized (
            select w.person, count(*)::int as stays, sum(b.departure_date - b.arrival_date)::int as nights, min(b.arrival_date)::text as first, max(b.arrival_date)::text as last
            from booking b cross join lateral (select ${PERSON} as person from guest g where g.id = b.guest_id and g.erased_at is null offset 0) w
            where b.org_id = ${this.orgId} and b.status <> 'cancelled' and not ${nobodyCameSql()}
            group by w.person having bool_or(b.arrival_date >= ${f.from} and b.arrival_date < ${f.to} ${this.of("b", f)})),
          known as materialized (
            select e.*, g.name_enc, g.surname_enc from every e
            cross join lateral (select x.name_enc, x.surname_enc from guest x where x.id = e.person offset 0) g)
          select n.guests, null as guest_names, k.name_enc, k.surname_enc, k.stays, k.nights, k.first, k.last
          from (select count(*)::int as guests from known) n left join known k on k.stays > 1
          order by k.stays desc, k.nights desc, k.last desc, k.person`,
    );
    const out = [];
    for (const r of rows)
      if (r.stays !== null)
        out.push({
          guest: await this.nameOf(r),
          stays: num(r.stays),
          nights: num(r.nights),
          firstStay: r.first,
          lastStay: r.last,
        });
    return { guests: num(rows[0]?.guests), rows: out };
  }

  /** Where the guests of the stays that begin in these days come from; null where nobody told us. */
  async countries(
    f: ReportSpan,
  ): Promise<
    Array<{ country: string | null; reservations: number; guests: number; guestNights: number }>
  > {
    const rows = await rawRows<{
      country: string | null;
      reservations: number;
      guests: number;
      guest_nights: number;
    }>(
      this.tx,
      sql`with came as materialized (
            select b.id, b.guest_id, sum(${PEOPLE.adults} + ${PEOPLE.children}) as guests, sum((${PEOPLE.adults} + ${PEOPLE.children}) * (br.checkout_date - br.checkin_date)) as guest_nights
            from booking b join booking_room br on br.booking_id = b.id
            where b.org_id = ${this.orgId} and b.status <> 'cancelled' and br.checkin_date >= ${f.from} and br.checkin_date < ${f.to} and ${comesSql()} ${this.of("b", f)}
            group by b.id)
          select (select nullif(upper(btrim(g.country)), '') from guest g where g.id = c.guest_id) as country, count(*)::int as reservations,
                 sum(c.guests)::int as guests, sum(c.guest_nights)::int as guest_nights
          from came c group by 1 order by guest_nights desc, 1`,
    );
    return rows.map((r) => ({
      country: r.country,
      reservations: num(r.reservations),
      guests: num(r.guests),
      guestNights: num(r.guest_nights),
    }));
  }

  /**
   * Scores per month, listing and channel, and the average of all of them. A review that Airbnb still
   * hides has no score yet and would count as a zero.
   */
  async reviews(f: ReportSpan): Promise<{
    average: number | null;
    rows: Array<{
      month: string;
      propertyId: string;
      propertyTitle: string;
      channel: string;
      reviews: number;
      average: number;
    }>;
  }> {
    const rows = await rawRows<{
      month: string | null;
      property_id: string | null;
      property: string | null;
      channel: string | null;
      n: number;
      average: number | null;
    }>(
      this.tx,
      sql`with said as (
            select p.id as property_id, p.title as property, r.rating, ${dayThere(sql`coalesce(r.received_at, r.inserted_at)`)} as day,
                   case when b.id is null then ${providerCodeSql(sql`r.ota`)} else ${CHANNEL} end as channel
            from review r join property p on p.id = r.property_id left join booking b on b.id = r.booking_id
            where r.org_id = ${this.orgId} and not r.hidden ${this.of("r", f)})
          select to_char(day, 'YYYY-MM') as month, property_id, property, channel, count(*)::int as n, avg(rating)::float8 as average
          from said where day >= ${f.from} and day < ${f.to}
          group by grouping sets ((to_char(day, 'YYYY-MM'), property_id, property, channel), ()) order by 1 desc, 3, 5 desc, 4`,
    );
    const whole = rows.find((r) => r.month === null);
    return {
      average: whole?.average ?? null,
      rows: rows.flatMap((r) =>
        r.month === null || r.property_id === null
          ? []
          : [
              {
                month: r.month,
                propertyId: r.property_id,
                propertyTitle: r.property ?? "",
                channel: r.channel ?? "direct",
                reviews: num(r.n),
                average: num(r.average),
              },
            ],
      ),
    };
  }

  /**
   * How long guests waited for their first answer, per listing and channel, and overall: the answers
   * that the page of reply times counts (spec 09 §9.9), of the questions that came in on these days.
   */
  async replies(f: ReportSpan): Promise<{
    medianMinutes: number | null;
    rows: Array<{
      propertyId: string;
      propertyTitle: string;
      channel: string;
      answers: number;
      medianMinutes: number;
    }>;
  }> {
    const zones = new Map(
      (
        await rawRows<{ id: string; timezone: string }>(
          this.tx,
          sql`select k.property_id as id, p.timezone from (select id as property_id from property where org_id = ${this.orgId}) k
              join property p on p.id = k.property_id where true ${this.of("k", f)}`,
        )
      ).map((p) => [p.id, p.timezone]),
    );
    const messages = new DrizzleMessagingRepository(this.tx, this.orgId, this.crypto);
    const answered =
      // from the day before, because the day of a listing in Auckland begins before that of London
      (await messages.firstResponsePairs(`${shiftDate(f.from, -1)}T00:00:00Z`)).filter((q) => {
        const zone = zones.get(q.propertyId);
        if (zone === undefined || q.repliedAt === null) return false;
        const day = localTime(Date.parse(q.inboundAt), zone).date;
        return day >= f.from && day < f.to;
      });
    const groups = new Map<string, typeof answered>();
    for (const q of answered) {
      const key = `${q.propertyId} ${providerCode(q.provider)}`;
      groups.set(key, [...(groups.get(key) ?? []), q]);
    }
    return {
      medianMinutes: medianFirstResponseMinutes(answered),
      rows: [...groups.values()]
        .map((own) => ({
          propertyId: own[0]!.propertyId,
          propertyTitle: own[0]!.propertyTitle,
          channel: providerCode(own[0]!.provider),
          answers: own.length,
          medianMinutes: medianFirstResponseMinutes(own) ?? 0,
        }))
        .sort(
          (x, y) =>
            byText(x.propertyTitle, y.propertyTitle) ||
            y.answers - x.answers ||
            byText(x.channel, y.channel),
        ),
    };
  }
}
