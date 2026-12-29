import { eq, sql, type SQL } from "drizzle-orm";
import {
  ASKED_AGAIN_DAYS,
  mayHaveGone,
  NOBODY_KNOWS,
  refundRefusal,
  worthAnotherTry,
  type PaymentMethod,
  type PaymentState,
  type RefundSource,
} from "@pms/core";
import * as s from "../schema/index.js";
import { isoAt, rawRows, type Tx } from "../tenant.js";
import { depositAskedAgain } from "./deposits.js";
import { OWED } from "./money.js";
import { attemptAskedAgain } from "./payment-attempts.js";

/** A payment of a booking that can still go back to the guest, or a part of it. */
export interface RefundablePayment extends RefundSource {
  folioId: string;
  method: PaymentMethod;
}

/** Money that goes back to the card it came from (spec 10 §10.4b, PAY-9). */
export interface CardRefund {
  id: string;
  bookingId: string;
  /** What the processor calls the payment it gives back. */
  intentRef: string;
  amountMinor: number;
  state: PaymentState;
  /** When the processor was asked for it the last time. */
  askedAt: string;
  lastError: string | null;
  /** The guest has paid at least as much more than the stay costs: it is theirs to have. */
  owed: boolean;
}

/** `b` is the booking, `p` what went back, `o` the payment it came from. */
const COLUMNS = sql`p.id, b.id as "bookingId", o.provider_ref as "intentRef", (-p.amount_minor)::int as "amountMinor", p.state,
  ${isoAt(sql`p.asked_at`)} as "askedAt", p.last_error as "lastError", ${OWED} <= p.amount_minor as owed`;
const FROM = sql`from payment p join payment o on o.id = p.refund_of join folio fo on fo.id = p.folio_id join booking b on b.id = fo.booking_id`;

export class DrizzleRefundRepository {
  constructor(private readonly tx: Tx) {}

  /**
   * Holds the payments of a booking until the transaction ends: whoever gives back next sees what
   * went back before, so nobody gives the same money back twice.
   */
  async hold(bookingId: string): Promise<void> {
    await this.tx.execute(
      sql`select 1 from payment p join folio fo on fo.id = p.folio_id
        where fo.booking_id = ${bookingId} and p.state = 'captured' order by p.id for update of p`,
    );
  }

  /** Each payment of a booking with what is left of it; one the channel took was never here. */
  async refundable(bookingId: string, paymentId: string | null): Promise<RefundablePayment[]> {
    return rawRows<RefundablePayment>(
      this.tx,
      sql`select p.id, p.folio_id as "folioId", p.method, p.provider_ref is not null as "byCard", ${isoAt(sql`p.received_at`)} as "receivedAt",
            exists (select 1 from deposit d where d.payment_id = p.id) as "forDamage",
            (p.amount_minor + coalesce((select sum(x.amount_minor) from payment x where x.refund_of = p.id and x.state <> 'failed'), 0))::int as "leftMinor"
          from payment p join folio fo on fo.id = p.folio_id
          where fo.booking_id = ${bookingId} and p.state = 'captured' and p.amount_minor > 0
            and ${paymentId ? sql`p.id = ${paymentId}` : sql`p.method <> 'ota_collected'`}`,
    );
  }

  /** `lock` holds the row until the transaction ends, so that its end is written down once. */
  async get(id: string, lock = false): Promise<CardRefund | null> {
    const [r] = await rawRows<CardRefund>(
      this.tx,
      sql`select ${COLUMNS} ${FROM} where p.id = ${id} ${lock ? sql`for update of p` : sql``}`,
    );
    return r ?? null;
  }

  async update(
    id: string,
    to: { state: PaymentState } & Partial<{
      askedAt: string;
      lastError: string | null;
      providerRef: string | null;
      method: PaymentMethod;
    }>,
  ): Promise<void> {
    await this.tx.update(s.payment).set(to).where(eq(s.payment.id, id));
  }
}

/** Money a guest has to come, with the stay it belongs to. */
export interface OwedToGuest {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  amountMinor: number;
  currency: string;
}

/**
 * Guests who have paid more than their stay costs now (`credit` in core's `bookingBalance`): what
 * was decided to go back is not in it any more, unless the card processor would not send it.
 */
export const guestsInCredit = (tx: Tx, orgId: string): Promise<OwedToGuest[]> =>
  rawRows<OwedToGuest>(
    tx,
    sql`select b.id as "bookingId", pr.id as "propertyId", pr.title as "propertyTitle", (-${OWED})::int as "amountMinor", b.currency
        from booking b join property pr on pr.id = b.property_id
        where b.org_id = ${orgId} and b.payment_collect is distinct from 'ota' and ${OWED} < 0
          and exists (select 1 from payment x join folio f on f.id = x.folio_id where f.booking_id = b.id and x.amount_minor > 0)
        order by b.arrival_date, b.id`,
  );

// ---- the queues of the jobs, across tenants ------------------------------------------------------------

/** A refund `p` that was refused is young enough to be asked for again by itself. */
const askedAgain = (now: SQL) =>
  sql`p.received_at > ${now} - make_interval(days => ${ASKED_AGAIN_DAYS})`;

/**
 * Refunds the processor has to be asked for: those nobody has heard the end of, and once a day for a
 * week those it refused, as long as the guest has the money to come.
 */
export function refundsToSettle(
  tx: Tx,
  nowIso: string,
): Promise<Array<CardRefund & { orgId: string }>> {
  const now = sql`${nowIso}::timestamptz`;
  return rawRows(
    tx,
    sql`select ${COLUMNS}, p.org_id as "orgId" ${FROM}
      where p.state = 'refunding'
        or (p.state = 'failed' and p.last_error <> ${NOBODY_KNOWS} and p.asked_at < ${now} - interval '20 hours'
          and ${askedAgain(now)} and ${OWED} <= p.amount_minor)
      order by p.asked_at, p.id`,
  );
}

/** What went back: a refund of a stay, a damage deposit, or a payment there was no use for. */
export type WentBack = "refund" | "deposit" | "payment";

/** Whatever went back under one of these names, the processor's own, whoever it belongs to. */
export function refundsNamed(
  tx: Tx,
  refs: readonly string[],
): Promise<Array<{ what: WentBack; id: string; orgId: string; ref: string }>> {
  const names = sql`(select jsonb_array_elements_text(${JSON.stringify(refs)}::jsonb))`;
  return rawRows(
    tx,
    sql`select 'refund' as what, id, org_id as "orgId", provider_ref as ref from payment
        where state = 'refunded' and refund_of is not null and provider_ref in ${names}
      union all select 'deposit', id, org_id, refund_ref from deposit where state in ('returned', 'part_kept') and refund_ref in ${names}
      union all select 'payment', id, org_id, refund_ref from payment_attempt where state = 'returned' and refund_ref in ${names}
      order by "orgId", id`,
  );
}

/** Money a guest has to come and that did not reach them. Somebody here has to see to it. */
export interface MoneyStuck {
  what: WentBack;
  id: string;
  /** None for a payment that never became a booking. */
  bookingId: string | null;
  propertyId: string;
  propertyTitle: string;
  amountMinor: number;
  currency: string;
  /** What the processor said, for `refundRefusal`. */
  why: string;
  /** It is asked for again tomorrow, by itself. */
  again: boolean;
}

/**
 * Refunds the processor would not do while the guest has the money to come, and those that may have
 * gone without anybody knowing; deposits and payments without a use that it would not send back. Of
 * one booking, or of all.
 */
export async function moneyStuck(
  tx: Tx,
  orgId: string,
  nowIso: string,
  bookingId: string | null = null,
): Promise<MoneyStuck[]> {
  const now = sql`${nowIso}::timestamptz`;
  const of = (column: SQL) => (bookingId ? sql`and ${column} = ${bookingId}` : sql``);
  const rows = await rawRows<MoneyStuck & { owed: boolean }>(
    tx,
    sql`select 'refund' as what, p.id, b.id as "bookingId", pr.id as "propertyId", pr.title as "propertyTitle",
          (-p.amount_minor)::int as "amountMinor", b.currency, coalesce(p.last_error, '') as why, ${askedAgain(now)} as again,
          ${OWED} <= p.amount_minor as owed, p.asked_at as at
        ${FROM} join property pr on pr.id = b.property_id
        where p.org_id = ${orgId} and p.state = 'failed' ${of(sql`b.id`)}
      union all select 'deposit', d.id, b.id, pr.id, pr.title, d.amount_minor - d.kept_minor, d.currency, d.last_error, ${depositAskedAgain(nowIso, sql`pr.timezone`)}, true, d.settled_at
        from deposit d join booking b on b.id = d.booking_id join property pr on pr.id = b.property_id
        where d.org_id = ${orgId} and d.state = 'settling' and d.last_error is not null ${of(sql`b.id`)}
      union all select 'payment', a.id, h.booking_id, pr.id, pr.title, a.amount_minor, a.currency, a.failure, ${attemptAskedAgain(nowIso)}, true, a.settled_at
        from payment_attempt a join booking_hold h on h.id = a.hold_id join property pr on pr.id = h.property_id
        where a.org_id = ${orgId} and a.state = 'returning' and a.failure is not null ${of(sql`h.booking_id`)}
      order by at, id`,
  );
  return rows
    .filter((r) => r.owed || mayHaveGone(refundRefusal(r.why)))
    .map(({ owed, ...r }) => ({ ...r, again: owed && r.again && worthAnotherTry(r.why) }));
}
