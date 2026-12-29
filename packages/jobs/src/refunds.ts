import type { Clock, DomainEvent, Id, PaymentMethod, PaymentProvider } from "@pms/core";
import {
  asSystem,
  DrizzleBillingRepository,
  DrizzleTermsRepository,
  enqueueOutbox,
  rawRows,
  sql,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { followPayments, stayCost } from "./booking-money.js";
import type { TxRunner } from "./channels.js";

/**
 * Giving money back (spec 10 §10.4b, PAY-9). A refund is an entry of its own beside the payment
 * it returns, never a change to it, so a part can go back today and the rest next week. Money
 * that came by card goes back to that card through the processor, outside any transaction;
 * money that came another way is given back by hand and written down.
 */

export interface RefundDeps {
  payments: PaymentProvider;
  clock: Clock;
}

interface Returnable {
  id: string;
  folioId: string;
  method: PaymentMethod;
  providerRef: string | null;
  currency: string;
  /** What was kept of a damage deposit. */
  forDamage: boolean;
  /** What was taken less what already went back. */
  leftMinor: number;
  backMinor: number;
}

/** Payments of a booking that can still be given back, the newest first and those for damage last. */
async function returnable(
  tx: Tx,
  bookingId: string,
  paymentId: string | null,
): Promise<Returnable[]> {
  const rows = await rawRows<Returnable>(
    tx,
    sql`select p.id, p.folio_id as "folioId", p.method, p.provider_ref as "providerRef", f.currency,
          exists (select 1 from deposit d where d.payment_id = p.id) as "forDamage",
          (p.amount_minor + coalesce(r.back, 0))::int as "leftMinor", (-coalesce(r.back, 0))::int as "backMinor"
        from payment p join folio f on f.id = p.folio_id
        left join lateral (select sum(x.amount_minor) as back from payment x where x.refund_of = p.id) r on true
        where f.booking_id = ${bookingId} and p.state = 'captured' and p.amount_minor > 0 ${paymentId ? sql`and p.id = ${paymentId}` : sql``}
        order by "forDamage", p.received_at desc, p.id desc`,
  );
  return rows.filter((r) => r.leftMinor > 0);
}

export interface GiveBack {
  bookingId: string;
  amountMinor: number;
  reason: string;
  /** One payment only; left out, the newest card payments first. */
  paymentId?: string;
  /**
   * The stay costs that much less from now on. Without it what goes back is owed again, and the
   * next instalment asks for it: right when the guest pays another way, wrong for a goodwill.
   */
  offThePrice?: boolean;
  createdBy?: string;
}

export interface GivenBack {
  /** Money that is on its way back to a card, or written down as given back by hand. */
  refundedMinor: number;
  /** What could not go back to a card and still has to be given by hand. */
  leftMinor: number;
}

/**
 * Give an amount back. Each card payment is refunded and recorded on its own, so what the
 * processor has done is on the folio even when the next one fails.
 */
export async function giveBack(
  deps: RefundDeps,
  orgId: string,
  g: GiveBack,
  run: TxRunner,
): Promise<GivenBack> {
  const payments = await run((tx) => returnable(tx, g.bookingId, g.paymentId ?? null));
  let left = Math.max(0, g.amountMinor);
  for (const p of payments) {
    if (left === 0) break;
    const byCard = p.method === "card" && p.providerRef !== null;
    // without a payment named, only cards: nobody is there to hand over the cash
    if (!byCard && !g.paymentId) continue;
    const part = Math.min(left, p.leftMinor);
    let ref: string | null = null;
    if (byCard) {
      // the amount already back makes a second part a second refund, and a retry the same one
      const r = await deps.payments.refund(
        p.providerRef!,
        part,
        `refund:${p.id}:${String(p.backMinor)}:${String(part)}`,
      );
      if (r.status !== "succeeded") break;
      ref = r.refundId;
    }
    await run(async (tx) => {
      if (ref !== null && (await recorded(tx, p.id, ref))) return;
      const billing = new DrizzleBillingRepository(tx, orgId);
      if (g.offThePrice) await lowerPrice(deps, tx, orgId, g, p, part);
      await billing.addPayment(
        p.folioId,
        {
          method: p.method,
          amountMinor: -part,
          state: "refunded",
          reason: g.reason,
          refundOf: p.id,
          ...(ref === null ? {} : { providerRef: ref }),
        },
        g.createdBy,
      );
      await followPayments(deps, tx, orgId, g.bookingId);
    });
    left -= part;
  }
  return { refundedMinor: g.amountMinor - left, leftMinor: left };
}

/** Take off the price what goes back beyond the money the guest had paid too much. */
async function lowerPrice(
  deps: RefundDeps,
  tx: Tx,
  orgId: string,
  g: GiveBack,
  p: Pick<Returnable, "folioId" | "forDamage">,
  part: number,
): Promise<void> {
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(g.bookingId);
  if (!stay) return;
  const credit = Math.max(0, stay.receivedMinor - stayCost(stay));
  if (part <= credit) return;
  await new DrizzleBillingRepository(tx, orgId).addLine(
    p.folioId,
    {
      kind: p.forDamage ? "damage" : "adjustment",
      description: g.reason,
      date: deps.clock.today(stay.timezone).toString(),
      amountMinor: credit - part,
    },
    g.createdBy,
  );
}

/**
 * A processor answers a repeated request with the refund it made the first time. The payment is
 * locked first: of two runs at once, the second sees what the first wrote.
 */
async function recorded(tx: Tx, paymentId: string, ref: string): Promise<boolean> {
  await tx.execute(sql`select 1 from payment where id = ${paymentId} for update`);
  const rows = await rawRows<{ id: string }>(
    tx,
    sql`select id from payment where refund_of = ${paymentId} and provider_ref = ${ref}`,
  );
  return rows.length > 0;
}

// ---- what a cancellation leaves to give back ---------------------------------------------------------

interface RefundAsked {
  bookingId: string;
  amountMinor: number;
  reason: string;
  createdBy?: string;
}

/**
 * Ask for a refund in the transaction that makes it due (ADR-0008). The booking is cancelled
 * whatever the processor answers, and one that cannot be reached is asked again, whoever
 * cancelled: the guest on their page, the front desk or an assistant.
 */
export async function askRefund(
  deps: Pick<RefundDeps, "clock">,
  tx: Tx,
  orgId: string,
  r: RefundAsked,
): Promise<void> {
  if (r.amountMinor <= 0) return;
  const now = deps.clock.now();
  await enqueueOutbox(tx, {
    type: "payment.refund",
    orgId: orgId as Id,
    aggregate: { kind: "booking", id: r.bookingId as Id },
    payload: r,
    occurredAt: now.toString(),
    dedupeKey: `payment.refund:${r.bookingId}:${String(now.epochMilliseconds)}`,
  });
}

/**
 * Consumer of `payment.refund`. Never more than the guest has too much at this moment, so an
 * event delivered twice, or after the host gave the money back by hand, gives nothing twice.
 */
export async function refundAsked(
  deps: RefundDeps & { db: Db; log: Logger },
  event: DomainEvent,
): Promise<GivenBack> {
  const asked = event.payload as RefundAsked;
  const run: TxRunner = (fn) => asSystem(deps.db, event.orgId, fn);
  const stay = await run((tx) => new DrizzleTermsRepository(tx, event.orgId).stay(asked.bookingId));
  const tooMuch = stay ? Math.max(0, stay.receivedMinor - stayCost(stay)) : 0;
  const amountMinor = Math.min(asked.amountMinor, tooMuch);
  if (amountMinor === 0) return { refundedMinor: 0, leftMinor: 0 };
  const r = await giveBack(deps, event.orgId, { ...asked, amountMinor }, run);
  // money that came in cash or by transfer, or a card that refuses: the folio shows it is owed back
  if (r.leftMinor > 0)
    deps.log.warn({ orgId: event.orgId, bookingId: asked.bookingId, ...r }, "payment.refund.left");
  return r;
}
