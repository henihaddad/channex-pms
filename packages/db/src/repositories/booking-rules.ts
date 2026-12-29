import {
  countsAs,
  LocalDate,
  type BookingRules,
  type EntryKind,
  type EntryOutcome,
  type OpenNights,
  type RoomUse,
} from "@pms/core";
import { sql } from "drizzle-orm";
import { rawRows, uuids, type Tx } from "../tenant.js";

/** One place's rules, with what the clock needs to know about it (spec 06 §6.4). */
export interface PlaceRules {
  orgId: string;
  propertyId: string;
  timezone: string;
  rules: BookingRules;
  /** The lines its nights were last counted with; null before the first count. */
  applied: OpenNights | null;
}

const RULES = sql`coalesce(br.notice_days, 0) as "noticeDays", br.notice_until as "noticeUntil", br.window_months as "windowMonths",
  coalesce(br.gap_nights, 0) as "gapNights", coalesce(br.keep_rooms, 0) as "keepRooms", br.release_days as "releaseDays"`;

type RulesRow = BookingRules & { propertyId: string; orgId: string; timezone: string };
const rulesOf = (r: BookingRules): BookingRules => ({
  noticeDays: r.noticeDays,
  noticeUntil: r.noticeUntil,
  windowMonths: r.windowMonths,
  gapNights: r.gapNights,
  keepRooms: r.keepRooms,
  releaseDays: r.releaseDays,
});

/** One line of the booking rules page: the place, its rules, and what they can be about there. */
export interface RulesPlace {
  propertyId: string;
  title: string;
  city: string | null;
  photoUrl: string | null;
  currency: string;
  timezone: string;
  rules: BookingRules;
  /** Rooms of its largest type: keeping some for direct guests takes at least two. */
  rooms: number;
  /** The last night of its calendar. */
  horizonEnd: string | null;
}

export class DrizzleBookingRulesRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** The rules of a place and its time zone; a place without a row has none. */
  async forPlace(propertyId: string): Promise<PlaceRules | null> {
    const [r] = await rawRows<RulesRow & { applied: OpenNights | null }>(
      this.tx,
      sql`select p.id as "propertyId", p.org_id as "orgId", p.timezone, br.applied, ${RULES}
          from property p left join booking_rules br on br.property_id = p.id where p.id = ${propertyId}`,
    );
    return r
      ? {
          orgId: r.orgId,
          propertyId: r.propertyId,
          timezone: r.timezone,
          rules: rulesOf(r),
          applied: r.applied,
        }
      : null;
  }

  /** Every place of the organization with its rules, or the ones asked for, by name. */
  async places(propertyIds?: readonly string[]): Promise<RulesPlace[]> {
    const rows = await rawRows<BookingRules & Omit<RulesPlace, "rules">>(
      this.tx,
      sql`select p.id as "propertyId", p.title, nullif(p.address->>'city', '') as city, p.currency, p.timezone,
            coalesce((select ph.storage_key from photo ph where ph.property_id = p.id order by ph.position, ph.id limit 1),
              p.settings #>> '{content,photos,0}') as "photoUrl",
            coalesce((select max(rt.count_of_rooms) from room_type rt where rt.property_id = p.id and rt.archived_at is null), 0)::int as rooms,
            (select max(a.date)::text from availability_day a where a.property_id = p.id) as "horizonEnd", ${RULES}
          from property p left join booking_rules br on br.property_id = p.id
          where p.org_id = ${this.orgId} and p.archived_at is null and p.state <> 'archived'
            ${propertyIds ? sql`and p.id = any(${uuids(propertyIds)})` : sql``}
          order by p.title, p.id`,
    );
    return rows.map((r) => ({
      propertyId: r.propertyId,
      title: r.title,
      city: r.city,
      photoUrl: r.photoUrl,
      currency: r.currency,
      timezone: r.timezone,
      rules: rulesOf(r),
      rooms: r.rooms,
      horizonEnd: r.horizonEnd,
    }));
  }

  /** Its nights are counted again next; until then `applied` is empty and the clock's round finds it. */
  async save(propertyId: string, rules: BookingRules, by: string | null): Promise<void> {
    await this.tx.execute(sql`
      insert into booking_rules (property_id, org_id, notice_days, notice_until, window_months, gap_nights, keep_rooms, release_days, updated_by)
      values (${propertyId}, ${this.orgId}, ${rules.noticeDays}, ${rules.noticeUntil}, ${rules.windowMonths}, ${rules.gapNights}, ${rules.keepRooms}, ${rules.releaseDays}, ${by})
      on conflict (property_id) do update set notice_days = excluded.notice_days, notice_until = excluded.notice_until,
        window_months = excluded.window_months, gap_nights = excluded.gap_nights, keep_rooms = excluded.keep_rooms,
        release_days = excluded.release_days, applied = null, updated_by = excluded.updated_by, updated_at = now()`);
  }

  /** The nights now stored were counted with these lines. */
  async markApplied(propertyId: string, open: OpenNights): Promise<void> {
    await this.tx.execute(
      sql`update booking_rules set applied = ${JSON.stringify(open)}::jsonb where property_id = ${propertyId}`,
    );
  }

  /** The room types of a place and how far their nights go. */
  async roomTypes(
    propertyId: string,
  ): Promise<Array<{ id: string; title: string; rooms: number; horizonEnd: string | null }>> {
    return rawRows(
      this.tx,
      sql`select rt.id, rt.title, rt.count_of_rooms as rooms,
            (select max(a.date)::text from availability_day a where a.room_type_id = rt.id) as "horizonEnd"
          from room_type rt where rt.property_id = ${propertyId} and rt.archived_at is null order by rt.created_at, rt.id`,
    );
  }

  /**
   * What the nights are asked for on each room type's own plan: the cost of closing them, in the
   * place's currency. Nights without a price cost nothing we could name.
   */
  async prices(propertyId: string, from: string, to: string): Promise<Map<string, number>> {
    const rows = await rawRows<{ roomTypeId: string; date: string; rate: number }>(
      this.tx,
      sql`select rp.room_type_id as "roomTypeId", rd.date::text as date, min((rd.values->>'rate')::bigint)::int as rate
          from rate_day rd join rate_plan rp on rp.id = rd.rate_plan_id
          where rd.property_id = ${propertyId} and rp.parent_rate_plan_id is null and rp.archived_at is null
            and rd.date between ${from} and ${to} and rd.values ? 'rate' and not coalesce((rd.values->>'stopSell')::boolean, false)
          group by 1, 2`,
    );
    return new Map(rows.map((r) => [`${r.roomTypeId}|${r.date}`, Number(r.rate)]));
  }
}

/**
 * Places the clock has something to do for, of every organization: rules that move with the day,
 * and rules that were saved and not counted yet.
 */
export async function placesWithRules(tx: Tx): Promise<PlaceRules[]> {
  const rows = await rawRows<RulesRow & { applied: OpenNights | null }>(
    tx,
    sql`select br.property_id as "propertyId", br.org_id as "orgId", p.timezone, br.applied, ${RULES}
        from booking_rules br join property p on p.id = br.property_id
        where p.archived_at is null
          and (br.applied is null or br.notice_days > 0 or br.notice_until is not null or br.window_months is not null or (br.keep_rooms > 0 and br.release_days is not null))
        order by br.org_id, br.property_id`,
  );
  return rows.map((r) => ({
    orgId: r.orgId,
    propertyId: r.propertyId,
    timezone: r.timezone,
    rules: rulesOf(r),
    applied: r.applied,
  }));
}

/** What uses the rooms of a type, and what it is: some questions leave one out. */
export interface UseOfType extends RoomUse {
  stays: Array<RoomUse["stays"][number] & { by: StayBy }>;
  blocks: Array<RoomUse["blocks"][number] & { id: string; linkId: string | null }>;
}
/** A booked room, a guest at the checkout, or one in the calendar of a linked site (spec 06 §6.7a). */
export type StayBy =
  { kind: "room"; bookingRoomId: string } | { kind: "hold" } | { kind: "link"; linkId: string };

/**
 * Everything that takes a room between two nights, both included (INV-2): stays, live holds of
 * guests at the checkout, the host's blocks, what linked calendars close and rooms out of order. One
 * place asks this, so no path can forget one of them. All types that share rooms are asked at once (spec 06 §6.2a); one that is
 * out of use is among them, because the guests it still has are in the house.
 */
export async function roomUse(
  tx: Tx,
  q: { roomTypeIds: readonly string[]; from: string; to: string; nowIso: string },
): Promise<Map<string, UseOfType>> {
  const types = uuids(q.roomTypeIds);
  // the calendar's nights are found by place and date
  const places = sql`(select property_id from room_type where id = any(${types}))`;
  const out = new Map<string, UseOfType>();
  for (const t of await rawRows<{ id: string; rooms: number; outOfOrder: number }>(
    tx,
    sql`select rt.id, rt.count_of_rooms as rooms,
          (select count(*)::int from unit u where u.room_type_id = rt.id and u.status = 'out_of_order' and u.archived_at is null) as "outOfOrder"
        from room_type rt where rt.id = any(${types})`,
  ))
    out.set(t.id, { rooms: t.rooms, outOfOrder: t.outOfOrder, stays: [], blocks: [] });
  // a guest who was moved has nights in two places; the room they have now is one of the second
  for (const { id, bookingRoomId, ...stay } of await rawRows<{
    id: string;
    bookingRoomId: string;
    unitId: string | null;
    nights: string[];
  }>(
    tx,
    sql`select d.room_type_id as id, d.booking_room_id as "bookingRoomId", case when br.room_type_id = d.room_type_id then br.assigned_unit_id end as "unitId",
          jsonb_agg(d.date::text order by d.date) as nights
        from booking_room_day d join booking_room br on br.id = d.booking_room_id
        where d.property_id in ${places} and d.room_type_id = any(${types}) and d.status = 'confirmed' and d.date between ${q.from} and ${q.to}
          and not exists (select 1 from stay_state ss where ss.booking_room_id = d.booking_room_id and ss.state = 'no_show')
        group by d.room_type_id, d.booking_room_id, br.room_type_id, br.assigned_unit_id`,
  ))
    out.get(id)?.stays.push({ ...stay, by: { kind: "room", bookingRoomId } });
  // BE-5: a live hold is a room we cannot sell twice while a guest types a card number
  for (const h of await rawRows<{ id: string; rooms: number; nights: string[] }>(
    tx,
    sql`select h.room_type_id as id, h.rooms, (select jsonb_agg(g::date::text order by g) from generate_series(h.arrival_date, h.departure_date - 1, '1 day') g) as nights
        from booking_hold h
        where h.room_type_id = any(${types}) and h.state = 'held' and h.expires_at > ${q.nowIso}
          and h.arrival_date <= ${q.to} and h.departure_date > ${q.from}`,
  ))
    out
      .get(h.id)
      ?.stays.push({ by: { kind: "hold" }, unitId: null, nights: h.nights, rooms: h.rooms });
  // a room that is out of order anyway is counted there
  for (const { type, kind, outcome, ...block } of await rawRows<
    { type: string; kind: EntryKind | null; outcome: EntryOutcome | null } & Omit<
      UseOfType["blocks"][number],
      "soft"
    >
  >(
    tx,
    sql`select b.room_type_id as type, b.id, b.date_from::text as "from", b.date_to::text as "to", b.unit_id as "unitId",
          b.calendar_link_id as "linkId", e.kind, e.outcome
        from unit_block b left join calendar_link_entry e on e.block_id = b.id
        where b.property_id in ${places} and b.room_type_id = any(${types}) and b.reduces_availability and b.cancelled_at is null
          and b.date_from <= ${q.to} and b.date_to > ${q.from}
          and not exists (select 1 from unit u where u.id = b.unit_id and u.status = 'out_of_order' and u.archived_at is null)`,
  ))
    if (block.linkId === null) out.get(type)?.blocks.push(block);
    else {
      // a guest of that site takes a room like any other; the rest takes what they leave
      const as = kind && outcome ? countsAs(kind, outcome) : "closed";
      if (as === "closed") out.get(type)?.blocks.push({ ...block, soft: true });
      else
        out.get(type)?.stays.push({
          by: { kind: "link", linkId: block.linkId },
          unitId: null,
          nights: nightsOf(block, q),
          soft: as === "maybe_guest",
        });
    }
  return out;
}

/** The nights of a block that are asked about. */
function nightsOf(b: { from: string; to: string }, q: { from: string; to: string }): string[] {
  const out: string[] = [];
  let night = LocalDate.parse(b.from > q.from ? b.from : q.from);
  for (; night.toString() < b.to && night.toString() <= q.to; night = night.plusDays(1))
    out.push(night.toString());
  return out;
}
