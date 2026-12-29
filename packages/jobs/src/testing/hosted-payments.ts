import type { PaymentIntent, PaymentIntentRequest, PaymentProvider } from "@pms/core";

/**
 * A processor with a page of its own (Whop, ADR-0014), in memory: the guest pays there, comes back
 * or not, and nobody can take the page away from them. A test says what became of each page.
 */
export class HostedPayments implements PaymentProvider {
  readonly kind = "hosted-test";
  readonly checkout = "redirect" as const;
  readonly created: PaymentIntentRequest[] = [];
  readonly outcome = new Map<string, PaymentIntent>();
  readonly refunds: Array<{ intentId: string; amountMinor: number; key: string }> = [];
  /** Set by a test: what the next refunds are answered with; `silent` answers nothing. */
  refunding: "succeeded" | "failed" | "silent" = "succeeded";

  /** The page opened last. */
  get last(): string {
    return `ch_${String(this.created.length)}`;
  }
  /** The guest pays on their page. */
  pay(page: string): void {
    this.outcome.set(page, { intentId: `pay_${page}`, status: "succeeded" });
  }
  async createIntent(req: PaymentIntentRequest): Promise<PaymentIntent> {
    this.created.push(req);
    return this.read(this.last);
  }
  async read(intentId: string): Promise<PaymentIntent> {
    const nextAction = `https://pay.example/${intentId}`;
    return this.outcome.get(intentId) ?? { intentId, status: "requires_action", nextAction };
  }
  confirmIntent(intentId: string): Promise<PaymentIntent> {
    return this.read(intentId);
  }
  capture(intentId: string): Promise<PaymentIntent> {
    return this.read(intentId);
  }
  async refund(
    intentId: string,
    amountMinor: number,
    key: string,
  ): Promise<{ refundId: string; status: "succeeded" | "failed" }> {
    this.refunds.push({ intentId, amountMinor, key });
    if (this.refunding === "silent") throw new Error("no answer from the card processor");
    return { refundId: `r_${intentId}`, status: this.refunding };
  }
}
