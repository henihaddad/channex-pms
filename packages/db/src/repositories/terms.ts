import { eq, sql } from "drizzle-orm";
import { readTerms, type StayTerms } from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { moneyInSql } from "./money.js";

/** A stay as far as its money goes: who sleeps, how long, and what the nights cost. */
export interface StayMoney {
  bookingId: string;
  propertyId: string;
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
  /** Money in hand: taken, less what went back. */
  receivedMinor: number;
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

  async stay(bookingId: string): Promise<StayMoney | null> {
    const [r] = await rawRows<StayMoney>(
      this.tx,
      sql`select b.id as "bookingId", b.property_id as "propertyId", p.timezone, b.status, b.ota_name as "otaName", b.currency,
            b.payment_collect as "paymentCollect", b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate",
            (b.departure_date - b.arrival_date) as nights, b.total_amount_minor as "nightsMinor",
            (coalesce((select nullif(min(r.inserted_at), '')::timestamp at time zone 'UTC' from booking_revision r where r.booking_id = b.id), b.created_at)
              at time zone p.timezone)::date::text as "bookedOn",
            coalesce(party.adults, 0)::int as adults, coalesce(party.children, 0)::int as children,
            coalesce(f.room, 0) as "roomChargesMinor", coalesce(f.other, 0) as "otherChargesMinor", coalesce(pay.received, 0) as "receivedMinor"
          from booking b join property p on p.id = b.property_id
          left join lateral (select sum((br.occupancy->>'adults')::int) as adults, sum(coalesce((br.occupancy->>'children')::int, 0)) as children
            from booking_room br where br.booking_id = b.id) party on true
          left join lateral (select sum(l.amount_minor) filter (where l.kind = 'room') as room, sum(l.amount_minor) filter (where l.kind <> 'room') as other
            from folio_line l join folio fo on fo.id = l.folio_id where fo.booking_id = b.id) f on true
          left join lateral (select sum(${moneyInSql("pm")}) as received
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
          receivedMinor: Number(r.receivedMinor),
        }
      : null;
  }
}
