import { eq, sql } from "drizzle-orm";
import { readTerms, type AbsentRoom, type StayTerms } from "@pms/core";
import * as s from "../schema/index.js";
import { dayThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";
import { BOOKED_AT } from "./booked-at.js";
import { moneyInSql } from "./money.js";

/** A stay as far as its money goes: who sleeps, how long, and what the nights cost. */
export interface StayMoney {
  bookingId: string;
  propertyId: string;
  /** The place the guest booked, whose rules and terms hold wherever they were moved since. */
  soldAt: string;
  timezone: string;
  status: string;
  otaName: string | null;
  currency: string;
  /** Channex `payment_collect`: `ota` when the guest paid the channel. */
  paymentCollect: "property" | "ota" | null;
  arrivalDate: string;
  departureDate: string;
  nights: number;
  adults: number;
  children: number;
  /** The nights, any discount already off. */
  nightsMinor: number;
  /** The property's day the booking was made on. */
  bookedOn: string;
  /** Room charges already posted by the daily close. */
  roomChargesMinor: number;
  /** Everything else on the folios. */
  otherChargesMinor: number;
  /** Of it, what damage costs: the host and the guest settle that between them. */
  damageMinor: number;
  /** Money in hand: taken, less what went back. */
  receivedMinor: number;
  /** Of it, what was kept of a damage deposit. */
  fromDepositMinor: number;
  /** Nobody of the party came: every room is marked as a no-show. */
  absent: boolean;
}

const SOLD_AT = sql`coalesce((select (br.placement ->> 'channelPropertyId')::uuid from booking_room br
  where br.booking_id = b.id and br.placement is not null order by br.id limit 1), b.property_id)`;

export async function soldAt(tx: Tx, bookingId: string): Promise<string | null> {
  const [r] = await rawRows<{ id: string }>(
    tx,
    sql`select ${SOLD_AT} as id from booking b where b.id = ${bookingId}`,
  );
  return r?.id ?? null;
}

/** The terms a booking was sold on, and the figures its charges and instalments are worked out from. */
export class DrizzleTermsRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** `lock`: whoever changes the terms waits for whoever is changing them (two extras at once). */
  async get(bookingId: string, lock = false): Promise<StayTerms | null> {
    if (lock)
      await this.tx.execute(sql`select 1 from booking where id = ${bookingId} for no key update`);
    const [r] = await this.tx
      .select()
      .from(s.bookingTerms)
      .where(eq(s.bookingTerms.bookingId, bookingId))
      .limit(1);
    return r ? readTerms(r) : null;
  }

  async save(bookingId: string, t: StayTerms): Promise<void> {
    const row = {
      pets: t.pets,
      fees: t.fees,
      waived: t.waived,
      extras: t.extras,
      taxes: t.taxes,
      discount: t.discount,
      rules: t.rules,
      cancellation: t.cancellation,
      askGuest: t.askGuest,
    };
    await this.tx
      .insert(s.bookingTerms)
      .values({ bookingId, orgId: this.orgId, ...row })
      .onConflictDoUpdate({
        target: s.bookingTerms.bookingId,
        set: { ...row, updatedAt: sql`now()` },
      });
  }

  /** Nothing was agreed with this guest after all. */
  async remove(bookingId: string): Promise<void> {
    await this.tx.delete(s.bookingTerms).where(eq(s.bookingTerms.bookingId, bookingId));
  }

  /**
   * The rooms nobody came to whose guest pays the property, with the fee they were told about.
   * When nobody of the party came, whatever the channel put on top of the nights goes with them.
   */
  async absentRooms(
    stay: Pick<StayMoney, "bookingId" | "nightsMinor" | "absent">,
  ): Promise<AbsentRoom[]> {
    const rows = await rawRows<{ [k in keyof AbsentRoom]: string }>(
      this.tx,
      sql`select br.id as "bookingRoomId", ss.no_show_fee_minor as "feeMinor",
            coalesce((select sum(d.amount_minor) from booking_room_day d where d.booking_room_id = br.id), 0) as "nightsMinor",
            coalesce((select sum(l.amount_minor) from folio_line l join folio f on f.id = l.folio_id
              where f.booking_id = br.booking_id and l.posting_key like 'room:' || br.id || ':%'), 0) as "postedMinor"
          from booking_room br join stay_state ss on ss.booking_room_id = br.id
          where br.booking_id = ${stay.bookingId} and ss.state = 'no_show' and ss.no_show_fee_minor is not null order by br.id`,
    );
    const rooms = rows.map((r) => ({
      bookingRoomId: r.bookingRoomId,
      nightsMinor: Number(r.nightsMinor),
      postedMinor: Number(r.postedMinor),
      feeMinor: Number(r.feeMinor),
    }));
    if (stay.absent && rooms[0])
      rooms[0].nightsMinor += stay.nightsMinor - rooms.reduce((n, r) => n + r.nightsMinor, 0);
    return rooms;
  }

  async stay(bookingId: string): Promise<StayMoney | null> {
    const [r] = await rawRows<StayMoney>(
      this.tx,
      sql`select b.id as "bookingId", b.property_id as "propertyId", ${SOLD_AT} as "soldAt", p.timezone, b.status, b.ota_name as "otaName", b.currency,
            b.payment_collect as "paymentCollect", b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate",
            (b.departure_date - b.arrival_date) as nights, b.total_amount_minor as "nightsMinor",
            ${dayThere(BOOKED_AT)}::text as "bookedOn",
            coalesce(party.adults, 0)::int as adults, coalesce(party.children, 0)::int as children,
            coalesce(f.room, 0) as "roomChargesMinor", coalesce(f.other, 0) as "otherChargesMinor", coalesce(f.damage, 0) as "damageMinor",
            coalesce(pay.received, 0) as "receivedMinor", coalesce(pay.kept, 0) as "fromDepositMinor",
            coalesce((select bool_and(coalesce(ss.state, 'expected') = 'no_show') from booking_room br left join stay_state ss on ss.booking_room_id = br.id
              where br.booking_id = b.id), false) as absent
          from booking b join property p on p.id = b.property_id
          left join lateral (select sum((br.occupancy->>'adults')::int) as adults, sum(coalesce((br.occupancy->>'children')::int, 0)) as children
            from booking_room br where br.booking_id = b.id) party on true
          left join lateral (select sum(l.amount_minor) filter (where l.kind = 'room') as room, sum(l.amount_minor) filter (where l.kind <> 'room') as other,
              sum(l.amount_minor) filter (where l.kind = 'damage') as damage
            from folio_line l join folio fo on fo.id = l.folio_id where fo.booking_id = b.id) f on true
          left join lateral (select sum(${moneyInSql("pm")}) as received,
              sum(${moneyInSql("pm")}) filter (where exists (select 1 from deposit d where d.payment_id = coalesce(pm.refund_of, pm.id))) as kept
            from payment pm join folio fo on fo.id = pm.folio_id where fo.booking_id = b.id) pay on true
          where b.id = ${bookingId}`,
    );
    return r
      ? {
          ...r,
          nights: Number(r.nights),
          nightsMinor: Number(r.nightsMinor),
          roomChargesMinor: Number(r.roomChargesMinor),
          otherChargesMinor: Number(r.otherChargesMinor),
          damageMinor: Number(r.damageMinor),
          receivedMinor: Number(r.receivedMinor),
          fromDepositMinor: Number(r.fromDepositMinor),
        }
      : null;
  }
}
