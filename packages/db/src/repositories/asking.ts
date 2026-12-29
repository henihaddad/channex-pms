import { sql, type SQL } from "drizzle-orm";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { SOLD_HERE } from "./channel-name.js";
import { STOPPED } from "./journey.js";
import { PRICE_OPEN } from "./money.js";

/** What decides whether the guest of a booking is written to about money, and where (spec 10 §10.4c). */
export interface WhomToAsk {
  otaName: string | null;
  /** They may be written to without anybody pressing a button. */
  agreed: boolean;
  /** There is an address to write to. */
  address: boolean;
  /** Their channel sent a card of its own, which pays for this. */
  virtualCard: boolean;
  /** Nothing goes out from this place by itself. */
  stopped: boolean;
  /** This is a part of the price, and their channel does not say who takes that. */
  unclear: boolean;
  /** When the booking came in here. */
  cameAt: string;
  /** The message that asked last never got through. */
  undelivered: boolean;
}

/**
 * The same as columns, of booking `b` at place `p`. What somebody here asks for `byHand` is agreed by
 * that. `price`: it is a part of what the stay costs, which a channel may take or pay itself.
 */
export const whomToAskSql = (about: { byHand: SQL; price: SQL; askedIn: SQL }): SQL =>
  sql`b.ota_name as "otaName",
    coalesce((select bt.ask_guest from booking_terms bt where bt.booking_id = b.id), ${about.byHand}) as agreed,
    exists (select 1 from guest g where g.id = b.guest_id and g.email_enc is not null) as address,
    (${about.price} and exists (select 1 from payment_instrument pi where pi.booking_id = b.id and pi.type = 'virtual_card')) as "virtualCard",
    (${about.price} and b.payment_collect is null and not ${SOLD_HERE}) as unclear, ${STOPPED} as stopped, ${isoAt(sql`b.created_at`)} as "cameAt",
    exists (select 1 from message m where m.id = ${about.askedIn} and m.delivery_state = 'failed') as undelivered`;

/** The guest of one booking: about its price, or about a deposit they were asked for. */
export async function whomToAsk(
  tx: Tx,
  about: { bookingId: string } | { depositId: string },
): Promise<WhomToAsk | null> {
  const [r] = await rawRows<WhomToAsk>(
    tx,
    "depositId" in about
      ? sql`select ${whomToAskSql(ABOUT_DEPOSIT)} from deposit d join booking b on b.id = d.booking_id join property p on p.id = b.property_id where d.id = ${about.depositId}`
      : sql`select ${whomToAskSql({ byHand: sql`false`, price: sql`true`, askedIn: sql`null::uuid` })} from booking b join property p on p.id = b.property_id where b.id = ${about.bookingId}`,
  );
  return r ?? null;
}

/**
 * The guests of several bookings, about all that is open of each. The price is not in question any
 * more once it is paid: what is left then was charged here.
 */
export async function whomToAskForAll(
  tx: Tx,
  bookingIds: readonly string[],
): Promise<Map<string, WhomToAsk>> {
  const rows = await rawRows<WhomToAsk & { id: string }>(
    tx,
    sql`select b.id, ${whomToAskSql({ byHand: sql`false`, price: PRICE_OPEN, askedIn: sql`null::uuid` })}
      from booking b join property p on p.id = b.property_id where b.id = any(${uuids(bookingIds)})`,
  );
  return new Map(rows.map(({ id, ...whom }) => [id, whom]));
}

/** Of a deposit `d`: one that did not come with the payment plan was asked for by somebody here. */
export const ABOUT_DEPOSIT = {
  byHand: sql`d.created_by is not null`,
  price: sql`false`,
  askedIn: sql`d.asked_in`,
};
