import { sql, type SQL } from "drizzle-orm";
import { providerCode } from "@pms/core";
import { dayThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";

/** A home of an owner as the portal shows it: one unit, or a listing that has no units of its own. */
export interface OwnerHome {
  id: string;
  propertyId: string;
  roomTypeId: string;
  unitId: string | null;
  /** The listing, with the room's name where the listing has more than one. */
  title: string;
  timezone: string;
  currency: string;
  /** The only room of its kind: what the listing has left is then what this home has left. */
  alone: boolean;
  /** The only room of the listing: a stay without a room can only be here. */
  only: boolean;
  /** The day from which it is no longer theirs; null while nothing says so. */
  until: string | null;
}

export interface HomeStay {
  id: string;
  propertyId: string;
  propertyTitle: string;
  unitId: string | null;
  /** First name only (PORT-1). */
  guest: string | null;
  from: string;
  to: string;
  channel: string;
  cancelled: boolean;
}

export interface HomeClosure {
  id: string;
  propertyId: string;
  propertyTitle: string;
  unitId: string | null;
  from: string;
  to: string;
  reason: string;
  /** A stay of their own, which they may take back. */
  mine: boolean;
}

export interface OwnerMonthFigures {
  nightsSold: number;
  /** Nights there were to sell: every home, on the days it was theirs. */
  nights: number;
  takings: Array<{ currency: string; nights: number; grossMinor: number }>;
}

interface Range {
  from: string;
  /** The day after the last night. */
  to: string;
}

const ALWAYS = { from: sql`'-infinity'::date`, to: sql`'infinity'::date` };

/**
 * Whether a row is this owner's: in a listing of an agreement of theirs, in one of its units when it
 * names some, and on nights it covers. A home that changed hands, or a room next door in the same
 * building, belongs to somebody else (PORT-1).
 */
const theirs = (
  ownerId: string,
  row: { property: SQL; unit: SQL; from: SQL; to: SQL },
): SQL => sql`exists (
  select 1 from owner_agreement a
  where a.owner_id = ${ownerId} and a.property_id = ${row.property}
    and a.effective_from < ${row.to} and (a.effective_to is null or a.effective_to > ${row.from})
    and (coalesce(jsonb_typeof(a.unit_ids), 'null') = 'null' or a.unit_ids @> to_jsonb(${row.unit}::text)))`;

/** What an owner sees of their homes (spec 17 §17.5). Every read goes through `theirs`. */
export class DrizzleOwnerHomesRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async homes(ownerId: string): Promise<OwnerHome[]> {
    const rows = await rawRows<
      Omit<OwnerHome, "title" | "alone" | "only"> & {
        listing: string;
        unit: string | null;
        rooms: number;
        ofKind: number;
      }
    >(
      this.tx,
      sql`select coalesce(u.id, rt.id) as id, p.id as "propertyId", rt.id as "roomTypeId", u.id as "unitId",
            p.title as listing, u.name as unit, p.timezone, p.currency,
            (select count(*)::int from unit x where x.property_id = p.id and x.archived_at is null) as rooms,
            (select count(*)::int from unit x where x.room_type_id = rt.id and x.archived_at is null) as "ofKind",
            (select nullif(max(coalesce(a.effective_to, 'infinity')), 'infinity')::text from owner_agreement a
              where a.owner_id = ${ownerId} and a.property_id = p.id) as until
          from property p join room_type rt on rt.property_id = p.id
            left join unit u on u.room_type_id = rt.id and u.archived_at is null
          where p.org_id = ${this.orgId} and p.id in (select property_id from owner_agreement where owner_id = ${ownerId})
            and ${theirs(ownerId, { property: sql`p.id`, unit: sql`u.id`, ...ALWAYS })}
          order by p.title, u.name, rt.created_at`,
    );
    return rows.map(({ listing, unit, rooms, ofKind, ...r }) => ({
      ...r,
      title: rooms > 1 && unit ? `${listing}, ${unit}` : listing,
      alone: ofKind <= 1,
      only: rooms <= 1,
    }));
  }

  /** Who stays in their homes, those who cancelled included: first name, nights and channel. */
  async stays(ownerId: string, q: Range): Promise<HomeStay[]> {
    const rows = await rawRows<Omit<HomeStay, "channel"> & { ota: string | null }>(
      this.tx,
      sql`select br.id, b.property_id as "propertyId", p.title as "propertyTitle", br.assigned_unit_id as "unitId",
            nullif(trim(br.guest_names->0->>'name'), '') as guest, br.checkin_date::text as "from", br.checkout_date::text as "to",
            b.ota_name as ota, b.status = 'cancelled' as cancelled
          from booking b join booking_room br on br.booking_id = b.id join property p on p.id = b.property_id
          where b.property_id in (select property_id from owner_agreement where owner_id = ${ownerId})
            and br.checkout_date > ${q.from} and br.checkin_date < ${q.to}
            and ${theirs(ownerId, { property: sql`b.property_id`, unit: sql`br.assigned_unit_id`, from: sql`br.checkin_date`, to: sql`br.checkout_date` })}
          order by br.checkin_date, br.id`,
    );
    return rows.map(({ ota, ...r }) => ({ ...r, channel: providerCode(ota) }));
  }

  /** Nights nobody can book although no guest stays: their own stays, repairs, kept nights. */
  async closures(ownerId: string, q: Range): Promise<HomeClosure[]> {
    return rawRows<HomeClosure>(
      this.tx,
      sql`select b.id, b.property_id as "propertyId", p.title as "propertyTitle", b.unit_id as "unitId",
            b.date_from::text as "from", b.date_to::text as "to", b.reason,
            (b.reason = 'owner_stay' and b.owner_id is not distinct from ${ownerId}) as mine
          from unit_block b join property p on p.id = b.property_id
          where b.cancelled_at is null and b.reduces_availability and b.date_from < ${q.to} and b.date_to > ${q.from}
            and ${theirs(ownerId, { property: sql`b.property_id`, unit: sql`b.unit_id`, from: sql`b.date_from`, to: sql`b.date_to` })}
          order by b.date_from, b.id`,
    );
  }

  /** Nights on which nothing is left of a listing, whatever took them: also the rest of the house. */
  async soldOut(roomTypeId: string, q: Range): Promise<string[]> {
    const rows = await rawRows<{ date: string }>(
      this.tx,
      sql`select date::text as date from availability_day
          where room_type_id = ${roomTypeId} and date >= ${q.from} and date < ${q.to} and available <= 0 order by date`,
    );
    return rows.map((r) => r.date);
  }

  /** Nights of their own in a calendar year, those still to come included. */
  async ownNights(ownerId: string, propertyId: string, year: number): Promise<number> {
    const [from, to] = [`${String(year)}-01-01`, `${String(year + 1)}-01-01`];
    const [r] = await rawRows<{ n: number }>(
      this.tx,
      sql`select coalesce(sum(least(date_to, ${to}::date) - greatest(date_from, ${from}::date)), 0)::int as n from unit_block
          where property_id = ${propertyId} and owner_id = ${ownerId} and reason = 'owner_stay'
            and cancelled_at is null and date_from < ${to} and date_to > ${from}`,
    );
    return r?.n ?? 0;
  }

  async figures(ownerId: string, q: Range): Promise<OwnerMonthFigures> {
    const takings = await rawRows<{ currency: string; nights: number; gross: string }>(
      this.tx,
      sql`select p.currency, count(*)::int as nights, coalesce(sum(d.amount_minor), 0)::bigint as gross
          from booking_room_day d join booking_room br on br.id = d.booking_room_id
            join booking b on b.id = br.booking_id join property p on p.id = d.property_id
          where d.property_id in (select property_id from owner_agreement where owner_id = ${ownerId})
            and d.date >= ${q.from} and d.date < ${q.to} and d.status = 'confirmed' and b.status <> 'cancelled'
            and ${theirs(ownerId, { property: sql`d.property_id`, unit: sql`br.assigned_unit_id`, from: sql`d.date`, to: sql`(d.date + 1)` })}
          group by p.currency order by 3 desc`,
    );
    const [all] = await rawRows<{ n: number }>(
      this.tx,
      sql`select count(*)::int as n from unit u, generate_series(${q.from}::date, ${q.to}::date - 1, '1 day') d
          where u.archived_at is null and u.property_id in (select property_id from owner_agreement where owner_id = ${ownerId})
            and ${theirs(ownerId, { property: sql`u.property_id`, unit: sql`u.id`, from: sql`d::date`, to: sql`(d::date + 1)` })}`,
    );
    return {
      nightsSold: takings.reduce((n, t) => n + t.nights, 0),
      nights: all?.n ?? 0,
      takings: takings.map((t) => ({
        currency: t.currency,
        nights: t.nights,
        grossMinor: Number(t.gross),
      })),
    };
  }

  /** What was wrong in their homes while they were theirs, and whatever they reported themselves. */
  async issues(
    ownerId: string,
    userId: string,
  ): Promise<
    Array<{
      id: string;
      propertyTitle: string;
      description: string;
      state: string;
      createdOn: string;
      /** Its cost is on a statement they have been sent. */
      rebilled: boolean;
    }>
  > {
    return rawRows(
      this.tx,
      sql`select m.id, p.title as "propertyTitle", m.description, m.state, ${dayThere(sql`m.created_at`)}::text as "createdOn",
            exists (select 1 from owner_expense e join owner_statement st on st.id = e.statement_id
              where e.id = m.owner_expense_id and st.owner_id = ${ownerId} and st.state in ('sent', 'paid')) as rebilled
          from maintenance_issue m join property p on p.id = m.property_id
          where m.reported_by = ${userId}
            or ${theirs(ownerId, { property: sql`m.property_id`, unit: sql`m.unit_id`, from: dayThere(sql`m.created_at`), to: sql`(${dayThere(sql`m.created_at`)} + 1)` })}
          order by m.created_at desc limit 200`,
    );
  }

  /** What guests wrote about their homes; one that Airbnb still hides is nobody's to read yet. */
  async reviews(ownerId: string): Promise<
    Array<{
      id: string;
      propertyTitle: string;
      rating: number;
      body: string;
      ota: string;
      day: string;
    }>
  > {
    return rawRows(
      this.tx,
      sql`select r.id, p.title as "propertyTitle", r.rating, r.body, r.ota,
            ${dayThere(sql`coalesce(r.received_at, r.inserted_at)`)}::text as day
          from review r join property p on p.id = r.property_id
            left join lateral (select br.assigned_unit_id as unit, br.checkin_date as "from", br.checkout_date as "to"
              from booking_room br where br.booking_id = r.booking_id order by br.id limit 1) s on true
          where not r.hidden and ${theirs(ownerId, {
            property: sql`r.property_id`,
            unit: sql`s.unit`,
            from: sql`coalesce(s."from", ${dayThere(sql`r.inserted_at`)})`,
            to: sql`coalesce(s."to", ${dayThere(sql`r.inserted_at`)} + 1)`,
          })}
          order by coalesce(r.received_at, r.inserted_at) desc limit 100`,
    );
  }
}
