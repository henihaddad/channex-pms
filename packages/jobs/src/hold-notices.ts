import type { Clock } from "@pms/core";
import { rawRows, sql, type HoldRow, type Tx } from "@pms/db";
import { guestMoney } from "./guest-format.js";
import { notifyTeam } from "./notifications.js";

/** An amount in the languages of the console, for a notice (spec 09 §9.12). */
export const amounts = (minor: number, currency: string) => ({
  amount: guestMoney("en", minor, currency),
  amount_fr: guestMoney("fr", minor, currency),
  amount_ar: guestMoney("ar", minor, currency),
});

/**
 * The offer that a booking was made from (spec 10 §10.5b) has its answer. Whoever sent it hears
 * so when the guest said yes; a colleague who booked it knows already.
 */
export async function acceptQuote(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  i: { quoteId: string; bookingId: string; reference: string; byGuest: boolean },
): Promise<void> {
  const nowIso = deps.clock.now().toString();
  const [q] = await rawRows<{
    created_by: string | null;
    property_id: string;
    arrival: string;
    departure: string;
    total: string;
    currency: string;
  }>(
    tx,
    sql`update stay_quote set state = 'accepted', booking_id = ${i.bookingId}, accepted_at = ${nowIso}, updated_at = now()
        where id = ${i.quoteId}
        returning (select u.id from "user" u where u.id = created_by) as created_by, property_id, arrival_date::text as arrival,
          departure_date::text as departure, quote->>'totalMinor' as total, quote->>'currency' as currency`,
  );
  if (!q || !i.byGuest) return;
  await notifyTeam(tx, orgId, nowIso, {
    kind: "quote_accepted",
    to: q.created_by,
    propertyId: q.property_id,
    params: {
      ...amounts(Number(q.total), q.currency),
      reference: i.reference,
      from: q.arrival,
      to: q.departure,
    },
    path: `/reservations/${i.bookingId}`,
    dedupeKey: i.quoteId,
  });
}

/** Money arrived for nights that are no longer there: nobody but a person can put that right. */
export async function paidTooLate(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  paymentRef: string,
): Promise<void> {
  await notifyTeam(tx, orgId, deps.clock.now().toString(), {
    kind: "paid_too_late",
    to: null,
    propertyId: hold.propertyId,
    params: {
      ...amounts(hold.quote.dueNowMinor, hold.quote.currency),
      reference: paymentRef,
      from: hold.arrivalDate,
      to: hold.departureDate,
    },
    path: "/financials",
    dedupeKey: hold.id,
  });
}
