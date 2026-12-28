import { settleDeposit } from "@pms/core";
import { BOOKING_DUE, DrizzleBillingRepository, rawRows, sql } from "@pms/db";
import {
  previewCancellation,
  recordGivenBack,
  refundBooking,
  refundPayment,
  RefundError,
  type CancellationPreview,
} from "@pms/jobs";
import { decimalToMinor } from "../lib/amounts";
import { container } from "./container";
import { HttpProblem, notFound } from "./errors";
import type { ActorCtx } from "./with-permission";

/** What the reservation page says after money was asked to move (`?money=`). */
export const MONEY_OUTCOMES = ["sent", "noted", "refused", "nothing", "amount"] as const;
export type MoneyOutcome = (typeof MONEY_OUTCOMES)[number];

/** With the fee of the policy and, where there is one, without it. */
export interface CancellationTerms {
  charged: CancellationPreview;
  waived: CancellationPreview | null;
}

const text = (fd: FormData, name: string): string => {
  const v = fd.get(name);
  return typeof v === "string" ? v.trim() : "";
};

/** "375", "375.5", "375,50" in the currency's own decimals → minor units, exactly; null if not an amount. */
export const parseAmount = (raw: string, currency: string): number | null =>
  decimalToMinor(raw, currency) ?? null;

/** A folio, a line or a payment is named by the form, so it has to be one of this very booking. */
export async function assertOnBill(
  ctx: ActorCtx,
  bookingId: string,
  what: { folio?: string; payment?: string; lines?: readonly string[] },
): Promise<void> {
  const ids = [what.folio, what.payment, ...(what.lines ?? [])].filter((x) => x !== undefined);
  if (ids.length === 0) return;
  if (ids.some((x) => !/^[0-9a-f-]{36}$/i.test(x))) throw notFound();
  const wanted = sql.join(
    [...new Set(ids)].map((x) => sql`${x}::uuid`),
    sql`, `,
  );
  const found = await rawRows<{ id: string }>(
    ctx.tx,
    sql`select id from (
          select f.id from folio f where f.booking_id = ${bookingId}
          union all select l.id from folio_line l join folio f on f.id = l.folio_id where f.booking_id = ${bookingId}
          union all select p.id from payment p join folio f on f.id = p.folio_id where f.booking_id = ${bookingId}
        ) mine where id in (${wanted})`,
  );
  if (found.length !== new Set(ids).size) throw notFound();
}

const news = (bookingId: string, outcome: MoneyOutcome, at: "folio" | "money"): string =>
  `/reservations/${bookingId}?money=${outcome}${at === "folio" ? "&folio=open" : ""}#money`;

const OUTCOME: Record<RefundError["code"], MoneyOutcome> = {
  refused: "refused",
  too_much: "amount",
  nothing_left: "nothing",
  not_found: "nothing",
};

/** Gives one payment back, or a part of it (spec 08 §8.9). */
export async function refundOne(ctx: ActorCtx, bookingId: string, fd: FormData): Promise<void> {
  const c = await container();
  const paymentId = text(fd, "paymentId");
  await assertOnBill(ctx, bookingId, { payment: paymentId });
  const [b] = await rawRows<{ currency: string }>(
    ctx.tx,
    sql`select currency from booking where id = ${bookingId}`,
  );
  const typed = text(fd, "amount");
  const amountMinor = typed ? parseAmount(typed, b?.currency ?? "EUR") : undefined;
  if (amountMinor === null) {
    ctx.goTo(news(bookingId, "amount", "folio"));
    return;
  }
  try {
    const done = await refundPayment(c, ctx.tx, ctx.orgId, {
      paymentId,
      amountMinor,
      reason: text(fd, "reason"),
      byHand: fd.get("way") === "hand",
      userId: ctx.userId,
    });
    ctx.goTo(news(bookingId, done.sent ? "sent" : "noted", "folio"));
  } catch (e) {
    if (!(e instanceof RefundError)) throw e;
    ctx.goTo(news(bookingId, OUTCOME[e.code], "folio"));
  }
}

/** Gives back what a guest paid too much: online what can go online, or written down as done by hand. */
export async function giveBack(ctx: ActorCtx, bookingId: string, fd: FormData): Promise<void> {
  const c = await container();
  const reason = text(fd, "reason");
  const credit = await creditOf(ctx, bookingId);
  const i = { bookingId, amountMinor: credit, reason, userId: ctx.userId };
  if (fd.get("way") === "hand") {
    const noted = await recordGivenBack(c, ctx.tx, ctx.orgId, i);
    ctx.goTo(news(bookingId, noted > 0 ? "noted" : "nothing", "money"));
    return;
  }
  const { sentMinor } = await refundBooking(c, ctx.tx, ctx.orgId, i);
  ctx.goTo(news(bookingId, sentMinor > 0 ? "sent" : credit > 0 ? "refused" : "nothing", "money"));
}

async function creditOf(ctx: ActorCtx, bookingId: string): Promise<number> {
  const [r] = await rawRows<{ due: number }>(
    ctx.tx,
    sql`select ${BOOKING_DUE}::bigint as due from booking b where b.id = ${bookingId} and b.payment_collect is distinct from 'ota'`,
  );
  return Math.max(0, -Number(r?.due ?? 0));
}

/** A held deposit is taken or let go once, with a reason (spec 08 §8.9). */
export async function settleHeld(ctx: ActorCtx, bookingId: string, fd: FormData): Promise<void> {
  const paymentId = text(fd, "paymentId");
  await assertOnBill(ctx, bookingId, { payment: paymentId });
  const billing = new DrizzleBillingRepository(ctx.tx, ctx.orgId);
  const found = await billing.lockPayment(paymentId);
  if (!found) throw notFound();
  const settled = settleDeposit(
    found.payment,
    fd.get("state") === "captured" ? "capture" : "release",
    text(fd, "reason"),
  );
  if (!settled.ok) throw new HttpProblem(422, "deposit", settled.error.message);
  const { state, reason } = settled.value;
  if (state !== "refunded") await billing.setPaymentState(paymentId, state, reason ?? "");
}

/** What cancelling this reservation would do to the money; null where that is not decided here. */
export async function cancellationTerms(
  ctx: ActorCtx,
  b: { id: string; status: string; direct: boolean },
): Promise<CancellationTerms | null> {
  if (!b.direct || b.status === "cancelled") return null;
  const c = await container();
  const charged = await previewCancellation(c, ctx.tx, ctx.orgId, b.id);
  if (!charged) return null;
  const waived =
    charged.feeMinor > 0
      ? await previewCancellation(c, ctx.tx, ctx.orgId, b.id, { fee: false })
      : null;
  return { charged, waived };
}
