import { discountIn, planRefund, stayMoney, type PaymentMethod } from "@pms/core";
import { DrizzleBillingRepository, rawRows, sql, withoutTenant, type Tx } from "@pms/db";
import { systemRunner, type TxRunner } from "../channels.js";
import { paymentsFor } from "../sample/sandbox.js";
import {
  auditMoney,
  GuestMoneyError,
  minutesSince,
  moneyRepo,
  twice,
  type GuestMoneyDeps,
  type MoneyActor,
} from "./shared.js";

export interface GiveBackRequest {
  bookingId: string;
  amountMinor: number;
  /** Read by the guest on the bill. Needed for more than was theirs to have back already. */
  reason: string;
  /**
   * What goes back beyond what the guest had paid too much is taken off the price. Without it the
   * guest owes it again, which is right only when they will pay another way.
   */
  lowerPrice: boolean;
  /** Only what the card processor can give back by itself; the rest is left for a person. */
  cardOnly?: boolean;
  /** How somebody hands back what was not paid by card. */
  how?: Extract<PaymentMethod, "cash" | "bank_transfer" | "card">;
  by: MoneyActor;
}

export interface GiveBackResult {
  /** Given back to a card, or on its way there. */
  toCardMinor: number;
  /** For somebody here to hand back: cash or a transfer. */
  byHandMinor: number;
  /** The card processor said no; the guest still has it to come. */
  refusedMinor: number;
  /** Taken off the price. */
  discountMinor: number;
}

/** A refund as written down, before the card processor is asked. */
export interface WrittenRefund {
  bookingId: string;
  cards: Array<{ id: string; intentRef: string; amountMinor: number }>;
  byHandMinor: number;
  discountMinor: number;
}

export const refundKey = (id: string): string => `refund:${id}`;

/**
 * Write a refund down (spec 08 §8.9): which payment each part of it comes from, and the discount
 * it means. It is on the books before the money moves, so that whatever breaks after this is found
 * and finished by the sweep, and pressing twice cannot give more back than was ever paid.
 */
export async function writeRefund(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  req: GiveBackRequest,
): Promise<WrittenRefund> {
  const nowIso = deps.clock.now().toString();
  const reason = req.reason.trim();
  if (!Number.isInteger(req.amountMinor) || req.amountMinor <= 0)
    throw new GuestMoneyError("amount", "an amount to give back is required");
  const repo = moneyRepo(tx, orgId);
  const stay = await repo.facts(req.bookingId, nowIso, true);
  if (!stay) throw new GuestMoneyError("not_found", "booking not found");
  const payments = await repo.payments(req.bookingId);
  const plan = planRefund(payments, req.amountMinor);
  const parts = plan.parts.filter((p) => p.toCard || !req.cardOnly);
  if (plan.shortMinor > 0 && !req.cardOnly)
    throw new GuestMoneyError("too_much", "more than the guest ever paid");
  const none = { bookingId: req.bookingId, cards: [], byHandMinor: 0, discountMinor: 0 };
  if (parts.length === 0) return none;
  const total = parts.reduce((n, p) => n + p.amountMinor, 0);
  const { balance } = stayMoney(stay, stay.today);
  // what is on its way to a card already is not still to be given back
  const underWay = payments.reduce((n, p) => n + (p.state === "refunding" ? -p.amountMinor : 0), 0);
  const owedBack = (balance.kind === "back" ? balance.backMinor : 0) - underWay;
  const beyond = discountIn(total, owedBack);
  if (beyond > 0 && !reason) throw new GuestMoneyError("reason", "a reason is required");
  if (parts.some((p) => p.toCard)) {
    const provider = await paymentsFor(tx, orgId, deps.payments);
    if (provider.kind === "unconfigured") {
      if (req.cardOnly) return none;
      throw new GuestMoneyError("no_processor", "no card processor is connected");
    }
  }

  const billing = new DrizzleBillingRepository(tx, orgId);
  const by = req.by.type === "user" ? req.by.id : undefined;
  const written: WrittenRefund = { ...none, cards: [] };
  for (const part of parts) {
    const from = payments.find((p) => p.id === part.paymentId)!;
    const id = await billing.addPayment(
      from.folioId,
      {
        method: part.toCard ? "card" : (req.how ?? part.method),
        amountMinor: -part.amountMinor,
        state: part.toCard ? "refunding" : "refunded",
        ...(reason ? { reason } : {}),
        refundOf: from.id,
        receivedAt: nowIso,
      },
      by,
    );
    if (part.toCard)
      written.cards.push({ id, intentRef: from.providerRef!, amountMinor: part.amountMinor });
    else written.byHandMinor += part.amountMinor;
  }

  written.discountMinor = req.lowerPrice ? beyond : 0;
  if (written.discountMinor > 0)
    await billing.addLine(
      payments.find((p) => p.id === parts[0]!.paymentId)!.folioId,
      {
        kind: "adjustment",
        description: reason,
        date: stay.today,
        amountMinor: -written.discountMinor,
      },
      by,
    );
  await repo.refreshAgreement(req.bookingId, nowIso);
  if (req.by.type !== "user")
    await auditMoney(deps, tx, orgId, req.by, "payment:refund", req.bookingId, {
      amountMinor: total,
      currency: stay.currency,
      reason,
      toCardMinor: total - written.byHandMinor,
      discountMinor: written.discountMinor,
    });
  return written;
}

/** Ask the card processor for what `writeRefund` wrote, outside any transaction. */
export async function sendRefund(
  deps: GuestMoneyDeps,
  orgId: string,
  written: WrittenRefund,
  run: TxRunner,
): Promise<GiveBackResult> {
  const out: GiveBackResult = {
    toCardMinor: 0,
    byHandMinor: written.byHandMinor,
    refusedMinor: 0,
    discountMinor: written.discountMinor,
  };
  if (written.cards.length === 0) return out;
  const provider = await run((tx) => paymentsFor(tx, orgId, deps.payments));
  for (const c of written.cards) {
    let answer: Awaited<ReturnType<typeof provider.refund>>;
    try {
      answer = await twice(() => provider.refund(c.intentRef, c.amountMinor, refundKey(c.id)));
    } catch (e) {
      // it stays "on its way": the sweep asks again with the same key, so it is never paid twice
      deps.log.warn(
        { paymentId: c.id, err: e instanceof Error ? e.message : String(e) },
        "refund.no_answer",
      );
      out.toCardMinor += c.amountMinor;
      continue;
    }
    if (await settled(deps, orgId, written.bookingId, c.id, answer, run))
      out.toCardMinor += c.amountMinor;
    else out.refusedMinor += c.amountMinor;
  }
  return out;
}

async function settled(
  deps: GuestMoneyDeps,
  orgId: string,
  bookingId: string,
  paymentId: string,
  answer: { refundId: string; status: "succeeded" | "failed" },
  run: TxRunner,
): Promise<boolean> {
  const ok = answer.status === "succeeded";
  await run(async (tx) => {
    const repo = moneyRepo(tx, orgId);
    await repo.settleRefund(
      paymentId,
      ok ? { ok, providerRef: answer.refundId } : { ok, reason: "refused by the card processor" },
    );
    await repo.refreshAgreement(bookingId, deps.clock.now().toString());
  });
  return ok;
}

/** Give money back: to the card it came from, or by hand (spec 08 §8.9). */
export async function giveBack(
  deps: GuestMoneyDeps,
  orgId: string,
  req: GiveBackRequest,
  run: TxRunner,
): Promise<GiveBackResult> {
  return sendRefund(deps, orgId, await run((tx) => writeRefund(deps, tx, orgId, req)), run);
}

/** A card processor remembers a key for a day. After that, asking again could pay twice. */
export const SAFE_TO_REPEAT_MINUTES = 20 * 60;

/**
 * payments.sweep: refunds whose answer never came. Asked once more with the same key; one that is
 * too old for that is handed to a person, who can see at the card processor what happened.
 */
export async function sweepRefunds(
  deps: GuestMoneyDeps,
): Promise<{ done: number; refused: number }> {
  const nowMs = deps.clock.now().epochMilliseconds;
  const before = new Date(nowMs - 2 * 60_000).toISOString();
  const out = { done: 0, refused: 0 };
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select distinct org_id from payment where state = 'refunding' and received_at < ${before}::timestamptz`,
    ),
  );
  for (const { org_id: orgId } of orgs) {
    const run = systemRunner(deps.db, orgId);
    const { rows, provider } = await run(async (tx) => ({
      rows: await moneyRepo(tx, orgId).refundsUnderWay(before),
      provider: await paymentsFor(tx, orgId, deps.payments),
    }));
    for (const r of rows) {
      try {
        if (minutesSince(r.askedAt, nowMs) > SAFE_TO_REPEAT_MINUTES) {
          await run((tx) =>
            moneyRepo(tx, orgId).settleRefund(r.id, {
              ok: false,
              reason: "no answer: check the card processor",
            }),
          );
          out.refused++;
          continue;
        }
        const answer = await provider.refund(r.intentRef, r.amountMinor, refundKey(r.id));
        if (await settled(deps, orgId, r.bookingId, r.id, answer, run)) out.done++;
        else out.refused++;
      } catch (e) {
        deps.log.warn(
          { paymentId: r.id, err: e instanceof Error ? e.message : String(e) },
          "refund.sweep.failed",
        );
      }
    }
  }
  return out;
}
