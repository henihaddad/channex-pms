import type {
  BillingCustomer,
  BillingInvoiceResult,
  BillingPaymentMethod,
  BillingProvider,
  CardSetup,
  InvoiceDraft,
} from "@pms/core";
import { toWhopAmount, type WhopClient } from "./client.js";

/** What a payment's status endpoint says, reduced to what billing needs. */
interface WhopPaymentStatus {
  id: string;
  status:
    | "requires_confirmation"
    | "requires_action"
    | "requires_capture"
    | "confirming"
    | "processing"
    | "succeeded"
    | "canceled";
  last_payment_error?: { message?: string | null; code?: string | null } | null;
}

interface WhopSetupIntent {
  id: string;
  checkout_configuration_id: string | null;
  member_id: string | null;
  payment_method_id: string | null;
  payment_instrument?: {
    display_name?: string;
    card?: { brand?: string | null; last4?: string | null } | null;
  } | null;
}

export interface WhopPolling {
  attempts: number;
  delayMs: number;
  sleep?: (ms: number) => Promise<void>;
}
const defaultPolling: WhopPolling = { attempts: 8, delayMs: 1500 };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Whop as the BillingProvider (spec 12 §12.5, ADR-0014). Whop knows a customer only once they
 * have checked out, so until a card is saved the reference is `whop:<orgId>`. The card is saved
 * on Whop's hosted page (a setup-mode checkout tagged with the organization); on the way back the
 * succeeded setup gives the member and the saved method. Each period's invoice is our own draft
 * (BILL-2) charged off-session to that method, idempotent per invoice.
 */
export class WhopBillingProvider implements BillingProvider {
  readonly kind = "whop";
  private readonly polling: WhopPolling;

  constructor(
    private readonly whop: WhopClient,
    polling: Partial<WhopPolling> = {},
  ) {
    this.polling = { ...defaultPolling, ...polling };
  }

  recognizes(customerRef: string): boolean {
    return customerRef.startsWith("whop:") || customerRef.startsWith("mber_");
  }

  async ensureCustomer(input: {
    orgId: string;
    customerRef: string | null;
  }): Promise<BillingCustomer> {
    if (input.customerRef && this.recognizes(input.customerRef))
      return { customerRef: input.customerRef };
    return { customerRef: `whop:${input.orgId}` };
  }

  async startCardSetup(
    _customerRef: string,
    opts: { orgId: string; returnUrl: string; currency: string },
  ): Promise<CardSetup> {
    // docs: whop POST /checkout_configurations
    const ch = await this.whop.call<{ id: string; purchase_url: string | null }>(
      "POST",
      "/checkout_configurations",
      {
        body: {
          account_id: await this.whop.accountId(),
          mode: "setup",
          currency: opts.currency.toLowerCase(),
          metadata: { org_id: opts.orgId, purpose: "billing_card" },
          redirect_url: opts.returnUrl,
        },
      },
    );
    if (!ch.purchase_url) throw new Error("Whop returned no checkout link");
    return { redirectUrl: ch.purchase_url };
  }

  /**
   * The card the organization saved on Whop's page: the newest succeeded setup whose checkout
   * was created for this organization. `methodToken` is only the return marker; nothing in it
   * is trusted.
   */
  async attachPaymentMethod(
    _customerRef: string,
    _methodToken: string,
    opts: { orgId: string },
  ): Promise<BillingPaymentMethod & { customerRef: string }> {
    const account = await this.whop.accountId();
    const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
    // docs: whop GET /setup_intents
    const list = await this.whop.call<{ data: WhopSetupIntent[] }>("GET", "/setup_intents", {
      query: {
        account_id: account,
        status: "succeeded",
        created_after: since,
        order: "created_at",
        direction: "desc",
        first: "50",
      },
    });
    for (const si of list.data) {
      if (!si.checkout_configuration_id || !si.member_id || !si.payment_method_id) continue;
      // docs: whop GET /checkout_configurations/{id}
      const ch = await this.whop.call<{ metadata: Record<string, unknown> | null }>(
        "GET",
        `/checkout_configurations/${encodeURIComponent(si.checkout_configuration_id)}`,
      );
      if (ch.metadata?.org_id !== opts.orgId || ch.metadata.purpose !== "billing_card") continue;
      const card = si.payment_instrument?.card;
      return {
        customerRef: si.member_id,
        methodRef: si.payment_method_id,
        brand: card?.brand ?? si.payment_instrument?.display_name ?? "card",
        last4: card?.last4 ?? "",
      };
    }
    throw new Error("No card was saved on Whop yet; add the card again");
  }

  async charge(input: {
    customerRef: string;
    paymentMethodRef?: string | null;
    draft: InvoiceDraft;
    idempotencyKey: string;
    description: string;
  }): Promise<BillingInvoiceResult> {
    if (!input.customerRef.startsWith("mber_") || !input.paymentMethodRef)
      return { invoiceRef: "", state: "open", pdfUrl: null, failureReason: "no_payment_method" };
    const currency = input.draft.currency;
    // docs: whop POST /payments
    const pay = await this.whop.call<{ id: string }>("POST", "/payments", {
      idempotencyKey: input.idempotencyKey,
      body: {
        account_id: await this.whop.accountId(),
        member_id: input.customerRef,
        payment_method_id: input.paymentMethodRef,
        off_session: true,
        variant: {
          title: input.description,
          initial_price: toWhopAmount(input.draft.totalMinor, currency),
          currency: currency.toLowerCase(),
          billing_type: "one_time",
          visibility: "hidden",
        },
        metadata: { invoice: input.idempotencyKey },
      },
    });
    return this.settle(pay.id);
  }

  /** Dunning: a failed payment is retried on the same method, then read until it settles. */
  async retry(invoiceRef: string): Promise<BillingInvoiceResult> {
    const s = await this.status(invoiceRef);
    if (s.status === "requires_confirmation" || s.status === "canceled")
      // docs: whop POST /payments/{id}/retry
      await this.whop.call("POST", `/payments/${encodeURIComponent(invoiceRef)}/retry`, {
        idempotencyKey: `retry:${invoiceRef}:${new Date().toISOString().slice(0, 10)}`,
      });
    return this.settle(invoiceRef);
  }

  private status(paymentId: string): Promise<WhopPaymentStatus> {
    // docs: whop GET /payments/{payment_id}/status
    return this.whop.call<WhopPaymentStatus>(
      "GET",
      `/payments/${encodeURIComponent(paymentId)}/status`,
    );
  }

  /** Collection runs in the background at Whop: read the status until it rests. */
  private async settle(paymentId: string): Promise<BillingInvoiceResult> {
    const wait = this.polling.sleep ?? sleep;
    let s = await this.status(paymentId);
    for (let i = 1; i < this.polling.attempts && pending(s); i++) {
      await wait(this.polling.delayMs);
      s = await this.status(paymentId);
    }
    if (s.status === "succeeded") return { invoiceRef: paymentId, state: "paid", pdfUrl: null };
    const reason =
      s.last_payment_error?.message ??
      (s.status === "requires_action"
        ? "authentication_required"
        : pending(s)
          ? "processing"
          : s.status === "canceled"
            ? "canceled"
            : "card_declined");
    return { invoiceRef: paymentId, state: "open", pdfUrl: null, failureReason: reason };
  }
}

function pending(s: WhopPaymentStatus): boolean {
  return (
    s.status === "processing" ||
    s.status === "confirming" ||
    (s.status === "requires_confirmation" && !s.last_payment_error)
  );
}
