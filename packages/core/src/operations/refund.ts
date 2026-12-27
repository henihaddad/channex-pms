import type { Payment } from "./types.js";

/** What is left to give back of one payment, and whether the card processor can do it. */
export interface RefundablePayment {
  id: string;
  method: Payment["method"];
  receivedAt: string;
  leftMinor: number;
  /** Paid through the card processor, so it goes back to the same card. Otherwise by hand. */
  toCard: boolean;
}

/** Written down as paid by the channel: the guest never gave it to us, so we cannot give it back. */
const fromTheChannel = (p: Payment): boolean =>
  !p.providerRef && (p.method === "ota_collected" || p.method === "virtual_card");

/**
 * What can still be given back, the latest payment first (spec 08 §8.9). A refund on its way
 * counts as given back, so pressing twice never pays twice; one the processor refused does not.
 * Refunds from before a refund named its payment come off the oldest card payment.
 */
export function refundable(payments: readonly Payment[]): RefundablePayment[] {
  const left = new Map<string, number>();
  const taken = payments.filter(
    (p) => p.state === "captured" && p.amountMinor > 0 && !fromTheChannel(p),
  );
  for (const p of taken) left.set(p.id, p.amountMinor);
  let nameless = 0;
  for (const p of payments) {
    if (p.amountMinor >= 0 || (p.state !== "refunded" && p.state !== "refunding")) continue;
    const from = p.refundOf ? left.get(p.refundOf) : undefined;
    if (p.refundOf && from !== undefined) left.set(p.refundOf, Math.max(0, from + p.amountMinor));
    else nameless -= p.amountMinor;
  }
  const oldestFirst = [...taken].sort(
    (a, b) =>
      Number(Boolean(b.providerRef)) - Number(Boolean(a.providerRef)) ||
      a.receivedAt.localeCompare(b.receivedAt),
  );
  for (const p of oldestFirst) {
    const take = Math.min(nameless, left.get(p.id) ?? 0);
    left.set(p.id, (left.get(p.id) ?? 0) - take);
    nameless -= take;
  }
  return taken
    .map((p) => ({
      id: p.id,
      method: p.method,
      receivedAt: p.receivedAt,
      leftMinor: left.get(p.id) ?? 0,
      toCard: Boolean(p.providerRef),
    }))
    .filter((p) => p.leftMinor > 0)
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id));
}

export interface RefundPart {
  paymentId: string;
  method: Payment["method"];
  amountMinor: number;
  toCard: boolean;
}

/**
 * Where a refund comes from: the cards first, because the money arrives without anybody doing
 * anything, then what was paid by hand, each the latest payment first. `shortMinor` is what the
 * guest never paid and so cannot be given back.
 */
export function planRefund(
  payments: readonly Payment[],
  amountMinor: number,
): { parts: RefundPart[]; shortMinor: number } {
  let left = Math.max(0, amountMinor);
  const parts: RefundPart[] = [];
  const all = refundable(payments);
  for (const p of [...all.filter((x) => x.toCard), ...all.filter((x) => !x.toCard)]) {
    const take = Math.min(left, p.leftMinor);
    if (take === 0) continue;
    parts.push({ paymentId: p.id, method: p.method, amountMinor: take, toCard: p.toCard });
    left -= take;
  }
  return { parts, shortMinor: left };
}

/**
 * How much of a refund lowers the price. What the guest had paid too much goes back and that is
 * all. Anything beyond it is a discount: without a line that says so the stay would still cost
 * the same, and the guest would be asked for the money again.
 */
export function discountIn(refundMinor: number, owedBackMinor: number): number {
  return Math.max(0, refundMinor - Math.max(0, owedBackMinor));
}
