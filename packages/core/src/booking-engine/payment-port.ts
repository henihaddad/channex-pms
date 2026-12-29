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
/** A card as whoever holds it knows it; never the number. */
export interface CardFace {
  /** The processor's word for the network ("visa"); with the last digits, what `cardName` reads. */
  brand: string;
  last4: string;
  /** "MM/YY", where the processor says. */
  expiry: string | null;
}
export interface PaymentIntent {
  intentId: string;
  status: PaymentIntentStatus;
  /**
   * For SCA: what the browser must do next; opaque to us. With a refusal on a hosted page it is
   * that page again: another card can still be tried there.
   */
  nextAction?: string;
  /** The processor's own code for a refusal where it has one ("insufficient_funds"), else its words. */
  failureReason?: string;
  /** The card kept for later, when that was asked for: the provider's reference, stored sealed. */
  savedCard?: string;
  /** The card that was kept, where the provider says which it is. */
  card?: CardFace;
}

/** Why a card was refused, as far as whoever holds it can do something about it. */
export type CardRefusal = "funds" | "expired" | "details" | "check" | "later" | "other";

/** The bank or the processor was not there; the last two are our own words for it. */
const LATER =
  /processing_error|issuer_(not_available|unavailable|error)|try_again|reenter|not be reached|never received/;

/**
 * A processor has fifty reasons, a guest needs six. A card reported lost or stolen, or a payment
 * taken for fraud, is "other" on purpose: whoever holds the card is not told.
 */
export function cardRefusal(reason: string): CardRefusal {
  const code = reason.toLowerCase();
  if (/lost|stolen|fraud/.test(code)) return "other";
  if (/insufficient_funds|limit_exceeded|card_velocity/.test(code)) return "funds";
  if (/expired|invalid_expiry/.test(code)) return "expired";
  if (/^(incorrect|invalid)_(card_)?(number|cvc|zip)/.test(code)) return "details";
  if (/authentication|three_d_secure/.test(code)) return "check";
  if (LATER.test(code)) return "later";
  return "other";
}

export interface RefundAnswer {
  /** The processor's own id for it, by which it is found again when the bank sends it back. */
  refundId: string;
  status: "succeeded" | "failed";
  /** Why not, in the processor's code where it has one: what `refundRefusal` reads. */
  reason?: string;
}

/**
 * The processor that takes the money. Every method answers what the processor decided, and throws
 * when nobody knows: no connection, no answer in time, trouble at their end. Whoever asked then
 * asks again with the same key, or looks the try up; a try without an answer is never a refusal.
 */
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
  /** What has become of an intent, changing nothing: the guest may be with their bank right now. */
  read(intentId: string): Promise<PaymentIntent>;
  /**
   * A try whose answer never reached us, by the `attempt_id` in its metadata; null when the
   * provider never heard of it. `kept` says it only kept a card and took nothing. Absent where
   * nobody can have paid without our answer, because the guest is sent to the payment page with it.
   */
  find?(attemptId: string, sinceIso: string, kept?: boolean): Promise<PaymentIntent | null>;
  /** Take an amount that is held (`capture: "manual"`); what is left of it is let go. */
  capture(intentId: string, amountMinor?: number): Promise<PaymentIntent>;
  /**
   * Let go of an amount that is only held, so it never leaves the guest's card, or of a payment
   * nobody finished, so it can't be paid after another one. Absent where neither can be done.
   */
  release?(intentId: string): Promise<{ released: boolean; reason?: string }>;
  refund(intentId: string, amountMinor: number, idempotencyKey: string): Promise<RefundAnswer>;
  /**
   * Refunds made since then that did not arrive after all. A bank may send one back a month later,
   * and the money is with the host again. Absent where the provider does not say.
   */
  refundsReturned?(sinceIso: string): Promise<Array<{ refundId: string; reason: string }>>;
  /** Keep a card and charge nothing: the guarantee of a stay that is paid later. */
  keepCard?(req: KeepCardRequest): Promise<PaymentIntent>;
  /**
   * Charge a card kept earlier, or hold an amount on it. The guest is not there: a bank that wants
   * them to approve it answers `failed`, and the guest is asked to pay on their own page instead.
   */
  chargeSaved?(savedCard: string, req: SavedCardCharge): Promise<PaymentIntent>;
}
export type KeepCardRequest = Pick<
  PaymentIntentRequest,
  "paymentMethodToken" | "idempotencyKey" | "metadata"
> & { keepFor: { name: string; email: string } };
export type SavedCardCharge = Pick<
  PaymentIntentRequest,
  "amountMinor" | "currency" | "capture" | "description" | "idempotencyKey" | "metadata"
>;

/**
 * In-memory provider for tests and the demo: a token containing "decline" fails, one containing
 * "3ds" needs an action first, one containing "lost" goes through while its answer gets lost on
 * the way, everything else succeeds. A card kept from a token containing "later" is good once and
 * declined when charged again; what was paid with one containing "empty" is refused the first time it
 * is to go back. Idempotent per key, and it remembers what it did. What the sample company was paid
 * before anybody asked this one stands on references that begin with `sample:`: each is a hold that
 * is still good.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly kind = "fake";
  readonly keepsCards = true;
  readonly intents = new Map<string, PaymentIntent & { req: PaymentIntentRequest }>();
  readonly refunds: Array<{ intentId: string; amountMinor: number; key: string }> = [];
  readonly captures: Array<{ intentId: string; amountMinor: number }> = [];
  readonly released: string[] = [];
  /** Set by a test: so many calls do their work, and nobody hears of it. */
  loseAnswers = 0;
  /** Set by a test: so many calls never arrive. */
  unreachable = 0;
  /** Set by a test: refunds are refused, with this reason where it is one. */
  refuseRefunds: boolean | string = false;
  /** Set by a test: refunds that had gone through and that the bank sent back. */
  readonly returned: Array<{ refundId: string; reason: string }> = [];
  /** Like the real ones, a refusal is remembered under its key as well. */
  private readonly refusals = new Map<string, string>();
  /** Payments the host's account did not cover yet when they were to go back (`tok_empty`). */
  private readonly notCovered = new Set<string>();
  private seq = 0;

  private async answer<T>(work: () => T, lost = false): Promise<T> {
    if (this.unreachable > 0) {
      this.unreachable -= 1;
      throw new Error("the card processor cannot be reached");
    }
    const done = work();
    if (lost) throw new Error("no answer from the card processor");
    if (this.loseAnswers > 0) {
      this.loseAnswers -= 1;
      throw new Error("no answer from the card processor");
    }
    return done;
  }

  createIntent(req: PaymentIntentRequest): Promise<PaymentIntent> {
    return this.answer(() => this.make(req), req.paymentMethodToken.includes("lost"));
  }
  private intent(intentId: string): (PaymentIntent & { req: PaymentIntentRequest }) | undefined {
    if (intentId.startsWith("sample:") && !this.intents.has(intentId))
      this.intents.set(intentId, {
        ...{ intentId, status: "requires_capture" },
        req: {
          ...{ amountMinor: 0, currency: "EUR", capture: "manual", description: "sample" },
          ...{ paymentMethodToken: "sample", idempotencyKey: intentId, metadata: {} },
        },
      });
    return this.intents.get(intentId);
  }
  private make(req: PaymentIntentRequest): PaymentIntent {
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
            savedCard: `card:${req.paymentMethodToken}`,
            card: { brand: "visa", last4: "4242", expiry: "12/34" },
          }
        : {}),
    };
    this.intents.set(intentId, intent);
    return strip(intent);
  }
  keepCard(req: KeepCardRequest): Promise<PaymentIntent> {
    return this.createIntent({
      ...req,
      amountMinor: 0,
      currency: "EUR",
      capture: "automatic",
      description: "card kept",
    });
  }
  chargeSaved(savedCard: string, req: SavedCardCharge): Promise<PaymentIntent> {
    const token = savedCard.includes("later") ? "decline" : savedCard;
    // the answer that got lost was the one to keeping it
    return this.createIntent({ ...req, paymentMethodToken: token.replace("lost", "kept") });
  }
  confirmIntent(intentId: string): Promise<PaymentIntent> {
    return this.answer(() => {
      const i = this.intents.get(intentId);
      if (!i) return unknownIntent(intentId);
      if (i.status === "requires_action")
        i.status = i.req.capture === "manual" ? "requires_capture" : "succeeded";
      return strip(i);
    });
  }
  read(intentId: string): Promise<PaymentIntent> {
    return this.answer(() => {
      const i = this.intents.get(intentId);
      return i ? strip(i) : unknownIntent(intentId);
    });
  }
  find(attemptId: string): Promise<PaymentIntent | null> {
    return this.answer(() => {
      const i = [...this.intents.values()].find((x) => x.req.metadata.attempt_id === attemptId);
      return i ? strip(i) : null;
    });
  }
  capture(intentId: string, amountMinor?: number): Promise<PaymentIntent> {
    return this.answer(() => {
      const i = this.intent(intentId);
      if (!i) return unknownIntent(intentId);
      if (i.status === "requires_capture") {
        i.status = "succeeded";
        this.captures.push({ intentId, amountMinor: amountMinor ?? i.req.amountMinor });
      }
      return strip(i);
    });
  }
  release(intentId: string): Promise<{ released: boolean; reason?: string }> {
    return this.answer(() => {
      if (this.released.includes(intentId)) return { released: true };
      const i = this.intent(intentId);
      if (i?.status !== "requires_capture" && i?.status !== "requires_action")
        return { released: false, reason: i?.status ?? "unknown intent" };
      i.status = "failed";
      i.failureReason = "canceled";
      this.released.push(intentId);
      return { released: true };
    });
  }
  /** What was paid with `tok_empty` goes back the second time it is asked for. */
  private firstTime(intentId: string): string | false {
    const card = this.intents.get(intentId)?.req.paymentMethodToken;
    if (!card?.includes("empty") || this.notCovered.has(intentId)) return false;
    this.notCovered.add(intentId);
    return "insufficient_funds";
  }
  refund(intentId: string, amountMinor: number, key: string): Promise<RefundAnswer> {
    return this.answer(() => {
      const why =
        this.refuseRefunds === true ? "unknown" : this.refuseRefunds || this.firstTime(intentId);
      if (why && !this.refunds.some((r) => r.key === key)) this.refusals.set(key, why);
      const reason = this.refusals.get(key);
      if (reason !== undefined) return { refundId: "", status: "failed", reason };
      const same = this.refunds.findIndex((r) => r.key === key);
      if (same < 0) this.refunds.push({ intentId, amountMinor, key });
      const n = same < 0 ? this.refunds.length : same + 1;
      return { refundId: `re_fake_${String(n)}`, status: "succeeded" };
    });
  }
  refundsReturned(): Promise<Array<{ refundId: string; reason: string }>> {
    return this.answer(() => [...this.returned]);
  }
}
const unknownIntent = (intentId: string): PaymentIntent => ({
  intentId,
  status: "failed",
  failureReason: "unknown intent",
});
const strip = (i: PaymentIntent & { req?: PaymentIntentRequest }): PaymentIntent => ({
  intentId: i.intentId,
  status: i.status,
  ...(i.nextAction && i.status === "requires_action" ? { nextAction: i.nextAction } : {}),
  ...(i.failureReason ? { failureReason: i.failureReason } : {}),
  // like the real ones: a card is kept once the payment has gone through
  ...(i.savedCard && i.status !== "requires_action" ? { savedCard: i.savedCard } : {}),
  ...(i.card && i.status !== "requires_action" ? { card: i.card } : {}),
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
  async refund(): Promise<RefundAnswer> {
    return { refundId: "", status: "failed", reason: "online payment is not available" };
  }
}
