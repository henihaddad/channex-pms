import { sql } from "drizzle-orm";
import { CANCELLED_AT, dayThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";
import { SOLD_HERE } from "./channel-name.js";
import { owedNow } from "./money.js";

/** A booking whose guest should have paid something by now. */
export interface OwingNow {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  reference: string;
  otaName: string | null;
  arrival: string;
  departure: string;
  /** The day the stay was cancelled, for one whose guest owes the fee. */
  cancelledOn: string | null;
  amountMinor: number;
  currency: string;
  /**
   * Its money is kept track of here: it was sold here, or a payment was agreed, planned or taken. A
   * channel's guest who pays at the door of a host who writes no payments down owes the whole price
   * for ever.
   */
  followed: boolean;
}

/** Only some of them. */
export interface OwingOf {
  /** Without those who had left before that day. */
  leftSince?: string | undefined;
  propertyId?: string | undefined;
  bookingId?: string | undefined;
}

/** Guests who should have paid by now, the same amounts as the "Balance due" of the reservation list. */
export const owingNow = (
  tx: Tx,
  orgId: string,
  today: string,
  { leftSince, propertyId, bookingId }: OwingOf = {},
): Promise<OwingNow[]> =>
  rawRows<OwingNow>(
    tx,
    sql`select b.id as "bookingId", p.id as "propertyId", p.title as "propertyTitle",
          coalesce(b.ota_reservation_code, b.channex_booking_id) as reference, b.ota_name as "otaName", b.arrival_date::text as arrival, b.departure_date::text as departure,
          case when b.status = 'cancelled' then ${dayThere(CANCELLED_AT)}::text end as "cancelledOn", o.minor::bigint as "amountMinor", b.currency,
          (exists (select 1 from booking_terms t where t.booking_id = b.id and (t.rules <> '[]'::jsonb or t.extras <> '[]'::jsonb or ${SOLD_HERE}))
            or exists (select 1 from payment_schedule ps where ps.booking_id = b.id)
            or exists (select 1 from payment x join folio f on f.id = x.folio_id where f.booking_id = b.id)) as followed
        from booking b join property p on p.id = b.property_id cross join lateral (select ${owedNow(today)} as minor) o
        where b.org_id = ${orgId} and o.minor > 0
          ${leftSince ? sql`and b.departure_date >= ${leftSince}` : sql``}
          ${propertyId ? sql`and b.property_id = ${propertyId}` : sql``}
          ${bookingId ? sql`and b.id = ${bookingId}` : sql``}`,
  );
