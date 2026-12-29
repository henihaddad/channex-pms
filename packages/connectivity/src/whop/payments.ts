import type { PaymentIntent, PaymentIntentRequest, PaymentProvider, RefundAnswer } from "@pms/core";
import { toWhopAmount, WhopError, type WhopCallOptions, type WhopClient } from "./client.js";

/** A guest waits for this answer in front of the page. */
const ANSWER_MS = 25_000;

interface WhopPayment {
  id: string;
  status:
    "draft" | "open" | "authorized" | "paid" | "pending" | "uncollectible" | "unresolved" | "void";
  substatus?: string;
  currency: string;
  /** The bank's own reason, as a code. */
  decline_code?: string | null;
  failure_message?: string | null;
  metadata?: Record<string, unknown> | null;
}

/**
 * Whop as the booking engine's PaymentProvider (spec 10 §10.4, ADR-0014), as a redirect
 * checkout: the guest pays on Whop's hosted page, so card data never reaches us. A confirm
 * creates a one-time checkout for exactly the amount due (its own price, so its payments can be
 * found by it) and answers `requires_action` with the checkout URL. When the guest comes back,
 * or the sweep looks, `read` says what was paid; a paid checkout answers with the Whop payment id,
 * which is what refunds use. A page can't be closed from here and an amount can't be held, so
 * there is no `release`; and nobody is sent to a page whose answer was lost, so there is no `find`.
 */
export class WhopPaymentProvider implements PaymentProvider {
  readonly kind = "whop";
  readonly checkout = "redirect" as const;

  constructor(private readonly whop: WhopClient) {}

  async createIntent(req: PaymentIntentRequest): Promise<PaymentIntent> {
    if (!req.returnUrl) throw new Error("a redirect checkout needs a return URL");
    // docs: whop POST /checkout_configurations
    const ch = await decided<{ id: string; purchase_url: string | null }>(
      this.whop,
      "/checkout_configurations",
      {
        idempotencyKey: req.idempotencyKey,
        body: {
          account_id: await this.whop.accountId(),
          mode: "payment",
          redirect_url: req.returnUrl,
          metadata: req.metadata,
          variant: {
            title: req.description,
            initial_price: toWhopAmount(req.amountMinor, req.currency),
            currency: req.currency.toLowerCase(),
            billing_type: "one_time",
            visibility: "hidden",
            // a price of its own, so the payments made through this checkout are found by it
            force_create_new_plan: true,
          },
        },
      },
    );
    if ("refused" in ch) return { intentId: "", status: "failed", failureReason: ch.refused };
    if (!ch.purchase_url) throw new Error("Whop returned no checkout link");
    return { intentId: ch.id, status: "requires_action", nextAction: ch.purchase_url };
  }

  /** The guest pays on Whop's page: there is nothing of ours to confirm, only an outcome to read. */
  confirmIntent(intentId: string): Promise<PaymentIntent> {
    return this.read(intentId);
  }

  async read(intentId: string): Promise<PaymentIntent> {
    if (intentId.startsWith("pay_")) {
      const p = await this.payment(intentId);
      return outcome(p) ?? { intentId, status: "requires_action" };
    }
    // docs: whop GET /checkout_configurations/{id}
    const ch = await this.whop.call<{
      purchase_url: string | null;
      variant: { id: string } | null;
    }>("GET", `/checkout_configurations/${encodeURIComponent(intentId)}`, { timeoutMs: ANSWER_MS });
    const again: PaymentIntent = {
      intentId,
      status: "requires_action",
      ...(ch.purchase_url ? { nextAction: ch.purchase_url } : {}),
    };
    if (!ch.variant) return again;
    // docs: whop GET /payments
    const list = await this.whop.call<{ data: WhopPayment[] }>("GET", "/payments", {
      timeoutMs: ANSWER_MS,
      query: {
        account_id: await this.whop.accountId(),
        variant_id: ch.variant.id,
        first: "20",
      },
    });
    const paid = list.data.find((p) => p.status === "paid");
    if (paid) return { intentId: paid.id, status: "succeeded" };
    // a payment still being collected: the guest is not asked to pay twice
    if (list.data.some((p) => outcome(p) === null)) return { intentId, status: "requires_action" };
    const failed = list.data.find((p) => outcome(p)?.status === "failed");
    // the page takes another card: `again` leads back to it
    return failed ? { ...again, status: "failed", failureReason: whyNot(failed) } : again;
  }

  /** Whop captures at checkout; there is nothing to capture later. */
  capture(intentId: string): Promise<PaymentIntent> {
    return this.confirmIntent(intentId);
  }

  async refund(
    intentId: string,
    amountMinor: number,
    idempotencyKey: string,
  ): Promise<RefundAnswer> {
    if (!intentId.startsWith("pay_"))
      return { refundId: "", status: "failed", reason: "not a payment" };
    const p = await this.payment(intentId);
    // docs: whop POST /payments/{id}/refund
    const r = await decided<{ id: string }>(
      this.whop,
      `/payments/${encodeURIComponent(intentId)}/refund`,
      {
        idempotencyKey,
        body: { partial_amount: toWhopAmount(amountMinor, p.currency.toUpperCase()) },
      },
    );
    return "refused" in r
      ? { refundId: "", status: "failed", reason: r.refused }
      : { refundId: r.id, status: "succeeded" };
  }

  private payment(id: string): Promise<WhopPayment> {
    // docs: whop GET /payments/{id}
    return this.whop.call<WhopPayment>("GET", `/payments/${encodeURIComponent(id)}`, {
      timeoutMs: ANSWER_MS,
    });
  }
}

/**
 * What Whop made of a request, or its own words for refusing it. Trouble at their end, the same
 * request still running (409) and too many of them (429) decide nothing and are thrown.
 */
async function decided<T extends object>(
  whop: WhopClient,
  path: string,
  opts: WhopCallOptions,
): Promise<T | { refused: string }> {
  try {
    return await whop.call<T>("POST", path, { timeoutMs: ANSWER_MS, ...opts });
  } catch (e) {
    if (e instanceof WhopError && e.status < 500 && e.status !== 409 && e.status !== 429)
      return { refused: e.message };
    throw e;
  }
}

const whyNot = (p: WhopPayment): string =>
  p.decline_code ?? p.failure_message ?? "Payment was not accepted";

/** A settled payment's outcome, or null while Whop is still collecting it. */
function outcome(p: WhopPayment): PaymentIntent | null {
  if (p.status === "paid") return { intentId: p.id, status: "succeeded" };
  if (p.status === "void" || p.status === "uncollectible" || p.substatus === "failed")
    return { intentId: p.id, status: "failed", failureReason: whyNot(p) };
  return null;
}
