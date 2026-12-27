/** Spec 10 §10.4: card data never touches our servers; the provider hands us tokens and intents. */
export interface PaymentIntentRequest {
  /** 0 together with `keepFor`: the card is checked and kept, and nothing is taken. */
  amountMinor: number;
  currency: string;
  /** A provider token from hosted fields, never a PAN. Empty for a redirect checkout. */
  paymentMethodToken: string;
  capture: "automatic" | "manual";
  /** Where a redirect checkout sends the guest back to (absolute https URL). */
  returnUrl?: string;
  description: string;
  idempotencyKey: string;
  metadata: Record<string, string>;
  /**
   * Keep the card for what the guest has still to pay for this stay. Only with the guest's own
   * yes to it, and only where the provider can (`chargeKept`); ignored elsewhere.
   */
  keepFor?: { customerRef: string | null; name: string; email: string | null };
}
export type PaymentIntentStatus = "succeeded" | "requires_action" | "requires_capture" | "failed";
/** A card the guest let us keep: the provider's names for it, never the number. */
export interface KeptCard {
  customerRef: string;
  methodRef: string;
  /** The processor's word for the network ("visa"); with the last digits, what `cardName` reads. */
  brand: string;
  last4: string;
  /** "MM/YY", when the provider says. */
  expiry: string | null;
}
export interface PaymentIntent {
  intentId: string;
  status: PaymentIntentStatus;
  /** For SCA: what the browser must do next; opaque to us. */
  nextAction?: string;
  /** The processor's own code for a refusal where it has one ("insufficient_funds"), else its words. */
  failureReason?: string;
  /** Answered with a payment that kept the card (`keepFor`). */
  kept?: KeptCard;
}

/** Why a card was refused, as far as whoever holds it can do something about it. */
export type CardRefusal = "funds" | "expired" | "details" | "check" | "later" | "other";

/**
 * A processor has fifty reasons, a guest needs six. A card reported lost or stolen, or a payment
 * taken for fraud, is "other" on purpose: whoever holds the card is not told.
 */
export function cardRefusal(reason: string): CardRefusal {
  const code = reason.toLowerCase();
  if (/insufficient_funds|withdrawal_count_limit|card_velocity/.test(code)) return "funds";
  if (/expired|invalid_expiry/.test(code)) return "expired";
  if (/^(incorrect|invalid)_(number|cvc|zip)/.test(code)) return "details";
  if (/authentication/.test(code)) return "check";
  if (/processing_error|issuer_not_available|try_again_later|reenter_transaction/.test(code))
    return "later";
  return "other";
}

export interface KeptCardCharge {
  customerRef: string;
  methodRef: string;
  amountMinor: number;
  currency: string;
  description: string;
  idempotencyKey: string;
  metadata: Record<string, string>;
}
export interface PaymentProvider {
  readonly kind: string;
  /**
   * `fields`: the card is entered in the provider's hosted field on our page and arrives as a
   * token. `redirect`: the guest pays on the provider's hosted page; `createIntent` answers
   * `requires_action` with that page's URL as `nextAction`, and `confirmIntent` on the guest's
   * return (or from the hold sweep) reads the outcome. Absent means `fields`.
   */
  readonly checkout?: "fields" | "redirect";
  createIntent(req: PaymentIntentRequest): Promise<PaymentIntent>;
  /**
   * After 3-D Secure completes in the browser, or the guest returns from a redirect checkout.
   * A succeeded intent may carry a different `intentId` (the provider's payment id), which is
   * the reference refunds use.
   */
  confirmIntent(intentId: string): Promise<PaymentIntent>;
  /** What has become of an intent, changing nothing: the guest may be with their bank right now. */
  read(intentId: string): Promise<PaymentIntent>;
  /**
   * An intent whose answer never reached us, by the `attempt_id` in its metadata; null when the
   * provider never heard of it. Absent where nobody can have paid without our answer, because the
   * guest is only sent to the payment page with it.
   */
  find?: (attemptId: string, sinceIso: string) => Promise<PaymentIntent | null>;
  /** Take an amount that was blocked (`capture: "manual"`); the rest of it is let go. */
  capture(intentId: string, amountMinor?: number): Promise<PaymentIntent>;
  refund(
    intentId: string,
    amountMinor: number,
    idempotencyKey: string,
  ): Promise<{ refundId: string; status: "succeeded" | "failed" }>;
  /**
   * Let go of a blocked amount without taking any of it. Absent on a provider that cannot block
   * an amount: a deposit is then charged and given back.
   */
  release?: (intentId: string) => Promise<{ released: boolean; reason?: string }>;
  /**
   * Charge a kept card while the guest is away. Absent on a provider that cannot keep one: the
   * guest is then asked to pay with a link. A bank that wants the guest there answers `failed`.
   */
  chargeKept?: (req: KeptCardCharge) => Promise<PaymentIntent>;
}

/**
 * In-memory provider for tests and the demo: a token containing "decline" fails,
 * one containing "3ds" needs an action first, one containing "once" pays now and is refused when
 * the kept card is charged later; everything else succeeds. Idempotent per key.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly kind = "fake";
  readonly intents = new Map<string, PaymentIntent & { req: PaymentIntentRequest }>();
  readonly refunds: Array<{ intentId: string; amountMinor: number; key?: string }> = [];
  readonly captures: Array<{ intentId: string; amountMinor: number }> = [];
  readonly released: string[] = [];
  readonly keptCharges: Array<KeptCardCharge & { intentId: string; ok: boolean }> = [];
  /** Set by a test: the next refund is refused. */
  refuseRefunds = false;
  private seq = 0;
  async createIntent(req: PaymentIntentRequest): Promise<PaymentIntent> {
    const existing = [...this.intents.values()].find(
      (i) => i.req.idempotencyKey === req.idempotencyKey,
    );
    if (existing) return strip(existing);
    this.seq += 1;
    const intentId = `pi_fake_${String(this.seq).padStart(4, "0")}`;
    const status: PaymentIntentStatus = req.paymentMethodToken.includes("decline")
      ? "failed"
      : req.paymentMethodToken.includes("3ds")
        ? "requires_action"
        : req.capture === "manual"
          ? "requires_capture"
          : "succeeded";
    const intent = {
      intentId,
      status,
      req,
      ...(status === "failed" ? { failureReason: "card_declined" } : {}),
      ...(status === "requires_action" ? { nextAction: "3ds:fake" } : {}),
      ...(req.keepFor && status !== "failed"
        ? {
            kept: {
              customerRef: req.keepFor.customerRef ?? `cus_fake_${String(this.seq)}`,
              methodRef: req.paymentMethodToken || "pm_fake",
              brand: "visa",
              last4: "4242",
              expiry: "12/34",
            },
          }
        : {}),
    };
    this.intents.set(intentId, intent);
    return strip(intent);
  }
  async confirmIntent(intentId: string): Promise<PaymentIntent> {
    const i = this.intents.get(intentId);
    if (!i) return { intentId, status: "failed", failureReason: "unknown intent" };
    if (i.status === "requires_action")
      i.status = i.req.capture === "manual" ? "requires_capture" : "succeeded";
    return strip(i);
  }
  async read(intentId: string): Promise<PaymentIntent> {
    const i = this.intents.get(intentId);
    return i ? strip(i) : { intentId, status: "failed", failureReason: "unknown intent" };
  }
  async find(attemptId: string): Promise<PaymentIntent | null> {
    const i = [...this.intents.values()].find((x) => x.req.metadata.attempt_id === attemptId);
    if (i) return strip(i);
    const c = this.keptCharges.find((x) => x.metadata.attempt_id === attemptId);
    return c ? { intentId: c.intentId, status: c.ok ? "succeeded" : "failed" } : null;
  }
  async capture(intentId: string, amountMinor?: number): Promise<PaymentIntent> {
    const i = this.intents.get(intentId);
    if (!i) return { intentId, status: "failed", failureReason: "unknown intent" };
    if (i.status === "requires_capture") {
      i.status = "succeeded";
      this.captures.push({ intentId, amountMinor: amountMinor ?? i.req.amountMinor });
    }
    return strip(i);
  }
  async refund(
    intentId: string,
    amountMinor: number,
    idempotencyKey?: string,
  ): Promise<{ refundId: string; status: "succeeded" | "failed" }> {
    if (this.refuseRefunds) return { refundId: "", status: "failed" };
    const same = this.refunds.findIndex((r) => idempotencyKey && r.key === idempotencyKey);
    if (same >= 0) return { refundId: `re_fake_${String(same + 1)}`, status: "succeeded" };
    this.refunds.push({
      intentId,
      amountMinor,
      ...(idempotencyKey ? { key: idempotencyKey } : {}),
    });
    return { refundId: `re_fake_${String(this.refunds.length)}`, status: "succeeded" };
  }
  async release(intentId: string): Promise<{ released: boolean; reason?: string }> {
    const i = this.intents.get(intentId);
    if (i?.status !== "requires_capture") return { released: false, reason: "not held" };
    i.status = "failed";
    this.released.push(intentId);
    return { released: true };
  }
  async chargeKept(req: KeptCardCharge): Promise<PaymentIntent> {
    const same = this.keptCharges.find((c) => c.idempotencyKey === req.idempotencyKey);
    const ok = same?.ok ?? !req.methodRef.includes("once");
    this.seq += same ? 0 : 1;
    const intentId = same?.intentId ?? `pi_fake_${String(this.seq).padStart(4, "0")}`;
    if (!same) this.keptCharges.push({ ...req, intentId, ok });
    return ok
      ? { intentId, status: "succeeded" }
      : { intentId, status: "failed", failureReason: "card_declined" };
  }
}
const strip = (i: PaymentIntent & { req?: PaymentIntentRequest }): PaymentIntent => ({
  intentId: i.intentId,
  status: i.status,
  ...(i.nextAction ? { nextAction: i.nextAction } : {}),
  ...(i.failureReason ? { failureReason: i.failureReason } : {}),
  ...(i.kept ? { kept: i.kept } : {}),
});

/**
 * Production with no payment processor configured: every charge is declined with a reason the
 * guest can read, so no booking is ever confirmed as paid without money moving (spec 10 §10.4).
 * Rates paid at the property (nothing due now) are unaffected.
 */
export class UnconfiguredPaymentProvider implements PaymentProvider {
  readonly kind = "unconfigured";
  private declined(intentId: string): PaymentIntent {
    return { intentId, status: "failed", failureReason: "online payment is not available" };
  }
  async createIntent(req: PaymentIntentRequest): Promise<PaymentIntent> {
    return this.declined(`unconfigured:${req.idempotencyKey}`);
  }
  async confirmIntent(intentId: string): Promise<PaymentIntent> {
    return this.declined(intentId);
  }
  async read(intentId: string): Promise<PaymentIntent> {
    return this.declined(intentId);
  }
  async capture(intentId: string): Promise<PaymentIntent> {
    return this.declined(intentId);
  }
  async refund(): Promise<{ refundId: string; status: "succeeded" | "failed" }> {
    return { refundId: "", status: "failed" };
  }
}
