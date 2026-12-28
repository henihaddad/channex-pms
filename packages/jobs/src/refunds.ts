import {
  cancellationFee,
  cancellationSettlement,
  planByHand,
  planRefund,
  refundableOf,
  type CancellationPolicy,
  type CancellationSettlement,
  type Clock,
  type PaymentProvider,
} from "@pms/core";
import { DrizzleBillingRepository, rawRows, sql, type Tx } from "@pms/db";
import type { Logger } from "@pms/runtime";

/**
 * Money that goes back to a guest (spec 08 §8.9). A payment that was taken online is sent back
 * through the same service; any other one is only written down, because no program can hand
 * somebody their cash. Nothing is written down that did not happen: when the service refuses,
 * the payment stays as it was and whoever asked is told.
 */
export interface RefundDeps {
  payments: PaymentProvider;
  log: Logger;
}

export type RefundProblem = "not_found" | "nothing_left" | "too_much" | "refused";

export class RefundError extends Error {
  constructor(
    readonly code: RefundProblem,
    message: string,
  ) {
    super(message);
    this.name = "RefundError";
  }
}

export interface RefundInput {
  paymentId: string;
  /** A part of it; left out, all that is left of the payment. */
  amountMinor?: number | undefined;
  reason: string;
  userId?: string | null;
  /** The money went back in another way (a transfer, cash), so this only writes it down. */
  byHand?: boolean;
}

export interface Refunded {
  bookingId: string | null;
  amountMinor: number;
  currency: string;
  /** Sent back by the payment service; false when it was only written down. */
  sent: boolean;
}

export async function refundPayment(
  deps: RefundDeps,
  tx: Tx,
  orgId: string,
  i: RefundInput,
): Promise<Refunded> {
  const billing = new DrizzleBillingRepository(tx, orgId);
  const found = await billing.lockPayment(i.paymentId);
  if (!found) throw new RefundError("not_found", "Payment not found");
  const { payment, folio, providerRef } = found;
  const left = refundableOf(payment, folio.payments);
  if (left === 0) throw new RefundError("nothing_left", "Nothing is left of this payment");
  const amountMinor = i.amountMinor ?? left;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > left)
    throw new RefundError("too_much", `At most ${String(left)} can go back`);
  const sent = providerRef !== null && i.byHand !== true;
  const refundId = sent
    ? // the same step asked for twice is one refund, and the next part is another
      await send(
        deps,
        providerRef,
        amountMinor,
        `refund:${i.paymentId}:${String(payment.amountMinor - left)}`,
      )
    : undefined;
  await billing.addRefund(
    {
      paymentId: i.paymentId,
      amountMinor,
      reason: i.reason,
      ...(refundId ? { providerRef: refundId } : {}),
    },
    i.userId ?? undefined,
  );
  return { bookingId: folio.bookingId, amountMinor, currency: folio.currency, sent };
}

async function send(
  deps: RefundDeps,
  providerRef: string,
  amountMinor: number,
  idempotencyKey: string,
): Promise<string> {
  const refused = new RefundError("refused", "The payment service did not send the money back");
  try {
    const r = await deps.payments.refund(providerRef, amountMinor, idempotencyKey);
    if (r.status === "succeeded") return r.refundId;
  } catch (e) {
    deps.log.warn({ err: e instanceof Error ? e.message : "unknown" }, "refund.failed");
    throw refused;
  }
  deps.log.warn({ provider: deps.payments.kind }, "refund.refused");
  throw refused;
}

/**
 * Gives a sum back over the payments of a booking, newest first. What no service can send back,
 * or would not, comes out as `byHandMinor`: it is still owed to the guest, so it is not written
 * down as given.
 */
export async function refundBooking(
  deps: RefundDeps,
  tx: Tx,
  orgId: string,
  i: { bookingId: string; amountMinor: number; reason: string; userId?: string | null },
): Promise<{ sentMinor: number; byHandMinor: number }> {
  const folios = await new DrizzleBillingRepository(tx, orgId).foliosForBooking(i.bookingId);
  const plan = planRefund(
    folios.flatMap((f) => f.payments),
    i.amountMinor,
  );
  let sentMinor = 0;
  let byHandMinor = plan.byHandMinor;
  for (const part of plan.online) {
    try {
      await refundPayment(deps, tx, orgId, { ...part, reason: i.reason, userId: i.userId ?? null });
      sentMinor += part.amountMinor;
    } catch (e) {
      if (!(e instanceof RefundError)) throw e;
      byHandMinor += part.amountMinor;
    }
  }
  return { sentMinor, byHandMinor };
}

/** Writes down a sum that somebody gave back themselves, over the payments it came in with. */
export async function recordGivenBack(
  deps: RefundDeps,
  tx: Tx,
  orgId: string,
  i: { bookingId: string; amountMinor: number; reason: string; userId?: string | null },
): Promise<number> {
  const folios = await new DrizzleBillingRepository(tx, orgId).foliosForBooking(i.bookingId);
  const parts = planByHand(
    folios.flatMap((f) => f.payments),
    i.amountMinor,
  );
  for (const part of parts)
    await refundPayment(deps, tx, orgId, {
      ...part,
      reason: i.reason,
      userId: i.userId ?? null,
      byHand: true,
    });
  return parts.reduce((a, p) => a + p.amountMinor, 0);
}

/** The policy record is free-form JSON from the property editor; unknown shapes fall back to flexible/3 days/100 %. */
export function parsePolicy(raw: Record<string, unknown> | null): CancellationPolicy {
  const type = typeof raw?.type === "string" ? raw.type : "flexible";
  if (type === "non_refundable") return { type: "non_refundable" };
  if (type === "first_night") return { type: "first_night" };
  return {
    type: "flexible",
    freeUntilDaysBefore: Number(raw?.freeUntilDaysBefore ?? 3),
    lateFeePercent: Number(raw?.lateFeePercent ?? 100),
  };
}

export interface CancellationPreview extends CancellationSettlement {
  policy: CancellationPolicy;
  /** What the property's own policy charges today. */
  feeMinor: number;
  currency: string;
  /** Property-local. */
  today: string;
  begun: boolean;
}

/**
 * What cancelling this booking today would mean for the money (spec 08 §8.9, spec 10 §10.6). The
 * page that asks, the guest's own page and the cancellation itself all go by this one answer.
 */
export async function previewCancellation(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  opts: { fee?: boolean } = {},
): Promise<CancellationPreview | null> {
  const [b] = await rawRows<{
    arrival: string;
    total: number;
    currency: string;
    timezone: string;
    cancellation: Record<string, unknown> | null;
    first_night: number;
    came: boolean;
  }>(
    tx,
    sql`select b.arrival_date::text as arrival, b.total_amount_minor as total, b.currency, p.timezone,
          (select pol.cancellation from policy pol where pol.property_id = p.id order by pol.id limit 1) as cancellation,
          coalesce((select sum(d.amount_minor) from booking_room_day d join booking_room br on br.id = d.booking_room_id
            where br.booking_id = b.id and d.date = b.arrival_date), 0)::bigint as first_night,
          exists (select 1 from booking_room br join stay_state ss on ss.booking_room_id = br.id
            where br.booking_id = b.id and ss.state in ('checked_in', 'checked_out')) as came
        from booking b join property p on p.id = b.property_id where b.id = ${bookingId}`,
  );
  if (!b) return null;
  const folios = await new DrizzleBillingRepository(tx, orgId).foliosForBooking(bookingId);
  const lines = folios.flatMap((f) => f.lines);
  const today = deps.clock.today(b.timezone).toString();
  const policy = parsePolicy(b.cancellation);
  const totalMinor = Number(b.total);
  const slept = lines.filter((l) => l.kind === "room").reduce((a, l) => a + l.amountMinor, 0);
  const byPolicy = cancellationFee(
    policy,
    { arrivalDate: b.arrival, totalMinor, firstNightMinor: Number(b.first_night) },
    today,
  );
  // nights that were slept are on the bill already: together with the fee never more than the stay
  const feeMinor =
    opts.fee === false ? 0 : Math.max(0, Math.min(byPolicy, totalMinor - Math.max(0, slept)));
  const begun = b.came || b.arrival < today;
  return {
    ...cancellationSettlement({
      lines,
      payments: folios.flatMap((f) => f.payments),
      feeMinor,
      begun,
    }),
    policy,
    feeMinor,
    currency: b.currency,
    today,
    begun,
  };
}
