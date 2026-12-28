/** Spec 10 §10.4: card data never touches our servers; the provider hands us tokens and intents. */
export interface PaymentIntentRequest {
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
  /** Keep the card for later amounts of the same stay; the guest agreed to it (PAY-8). */
  keepFor?: { name: string; email: string };
}
export type PaymentIntentStatus = "succeeded" | "requires_action" | "requires_capture" | "failed";
export interface PaymentIntent {
  intentId: string;
  status: PaymentIntentStatus;
  /** For SCA: what the browser must do next; opaque to us. */
  nextAction?: string;
  failureReason?: string;
  /** The card kept for later, when that was asked for: the provider's reference, stored sealed. */
  savedCard?: string;
}
export interface PaymentProvider {
  readonly kind: string;
  /** Whether a card can be kept, and charged later without the guest there (PAY-8). */
  readonly keepsCards?: boolean;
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
  capture(intentId: string, amountMinor?: number): Promise<PaymentIntent>;
  /** Let go of an amount that is only held, so it never leaves the guest's card. */
  release?(intentId: string): Promise<{ released: boolean }>;
  refund(
    intentId: string,
    amountMinor: number,
    idempotencyKey: string,
  ): Promise<{ refundId: string; status: "succeeded" | "failed" }>;
  /** Keep a card and charge nothing: the guarantee of a stay that is paid later. */
  keepCard?(req: KeepCardRequest): Promise<PaymentIntent>;
  /**
   * Charge a card kept earlier. The guest is not there: a bank that wants them to approve it
   * answers `failed`, and the guest is asked to pay on their own page instead.
   */
  chargeSaved?(savedCard: string, req: SavedCardCharge): Promise<PaymentIntent>;
}
export type KeepCardRequest = Pick<
  PaymentIntentRequest,
  "paymentMethodToken" | "idempotencyKey" | "metadata"
> & { keepFor: { name: string; email: string } };
export type SavedCardCharge = Pick<
  PaymentIntentRequest,
  "amountMinor" | "currency" | "description" | "idempotencyKey" | "metadata"
>;

/**
 * In-memory provider for tests and the demo: a token containing "decline" fails,
 * one containing "3ds" needs an action first, everything else succeeds. A card kept from a
 * token containing "later" is good once and declined when charged again. Idempotent per key.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly kind = "fake";
  readonly keepsCards = true;
  readonly intents = new Map<string, PaymentIntent & { req: PaymentIntentRequest }>();
  readonly refunds: Array<{ intentId: string; amountMinor: number }> = [];
  private readonly refundIds = new Map<string, string>();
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
        ? { savedCard: `card:${req.paymentMethodToken}` }
        : {}),
    };
    this.intents.set(intentId, intent);
    return strip(intent);
  }
  async keepCard(req: KeepCardRequest): Promise<PaymentIntent> {
    return this.createIntent({
      ...req,
      amountMinor: 0,
      currency: "EUR",
      capture: "automatic",
      description: "card kept",
    });
  }
  async chargeSaved(savedCard: string, req: SavedCardCharge): Promise<PaymentIntent> {
    return this.createIntent({
      ...req,
      paymentMethodToken: savedCard.includes("later") ? "decline" : savedCard,
      capture: "automatic",
    });
  }
  async confirmIntent(intentId: string): Promise<PaymentIntent> {
    const i = this.intents.get(intentId);
    if (!i) return { intentId, status: "failed", failureReason: "unknown intent" };
    if (i.status === "requires_action")
      i.status = i.req.capture === "manual" ? "requires_capture" : "succeeded";
    return strip(i);
  }
  async capture(intentId: string): Promise<PaymentIntent> {
    const i = this.intents.get(intentId);
    if (!i) return { intentId, status: "failed", failureReason: "unknown intent" };
    if (i.status === "requires_capture") i.status = "succeeded";
    return strip(i);
  }
  async release(intentId: string): Promise<{ released: boolean }> {
    const i = this.intents.get(intentId);
    if (i?.status !== "requires_capture") return { released: false };
    this.intents.delete(intentId);
    return { released: true };
  }
  async refund(
    intentId: string,
    amountMinor: number,
    idempotencyKey: string,
  ): Promise<{ refundId: string; status: "succeeded" | "failed" }> {
    const made = this.refundIds.get(idempotencyKey);
    if (made) return { refundId: made, status: "succeeded" };
    this.refunds.push({ intentId, amountMinor });
    const refundId = `re_fake_${String(this.refunds.length)}`;
    this.refundIds.set(idempotencyKey, refundId);
    return { refundId, status: "succeeded" };
  }
}
const strip = (i: PaymentIntent & { req?: PaymentIntentRequest }): PaymentIntent => ({
  intentId: i.intentId,
  status: i.status,
  ...(i.nextAction ? { nextAction: i.nextAction } : {}),
  ...(i.failureReason ? { failureReason: i.failureReason } : {}),
  // like the real ones: a card is kept once the payment has gone through
  ...(i.savedCard && i.status !== "requires_action" ? { savedCard: i.savedCard } : {}),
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
  async capture(intentId: string): Promise<PaymentIntent> {
    return this.declined(intentId);
  }
  async refund(): Promise<{ refundId: string; status: "succeeded" | "failed" }> {
    return { refundId: "", status: "failed" };
  }
}
