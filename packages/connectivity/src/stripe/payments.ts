import type {
  KeepCardRequest,
  PaymentIntent,
  PaymentIntentRequest,
  PaymentIntentStatus,
  PaymentProvider,
  SavedCardCharge,
} from "@pms/core";
import type { HttpTransport } from "../transport/http.js";

/**
 * Stripe PaymentIntents as the reference PaymentProvider (spec 10 §10.4). Card data
 * never reaches us: the browser's hosted fields hand over a `pm_…` token and this
 * adapter creates and confirms an intent over the REST API through the HttpTransport
 * port, so it is unit-tested with a fake transport and needs no SDK.
 *
 * A card kept for later amounts of a stay (PAY-8) belongs to a Stripe customer made for the
 * guest: it is set up for off-session use while the guest is there to pass 3-D Secure, and we
 * hold only the two references, `cus_…:pm_…`.
 */
export class StripePaymentProvider implements PaymentProvider {
  readonly kind = "stripe";
  readonly keepsCards = true;
  constructor(
    private readonly http: HttpTransport,
    private readonly secretKey: string,
  ) {}

  async createIntent(req: PaymentIntentRequest): Promise<PaymentIntent> {
    const form = new URLSearchParams({
      amount: String(req.amountMinor),
      currency: req.currency.toLowerCase(),
      payment_method: req.paymentMethodToken,
      confirm: "true",
      capture_method: req.capture === "manual" ? "manual" : "automatic",
      description: req.description,
      // SCA: never hand the guest a redirect we cannot bring back into the funnel
      "automatic_payment_methods[enabled]": "true",
      "automatic_payment_methods[allow_redirects]": "never",
    });
    if (req.keepFor) {
      const customer = await this.customer(req.keepFor, req.idempotencyKey);
      if (customer.id === null) return refused(customer.why);
      form.set("customer", customer.id);
      form.set("setup_future_usage", "off_session");
    }
    return this.post("/v1/payment_intents", withMetadata(form, req.metadata), req.idempotencyKey);
  }

  async keepCard(req: KeepCardRequest): Promise<PaymentIntent> {
    const customer = await this.customer(req.keepFor, req.idempotencyKey);
    if (customer.id === null) return refused(customer.why);
    const form = new URLSearchParams({
      customer: customer.id,
      payment_method: req.paymentMethodToken,
      confirm: "true",
      usage: "off_session",
      "automatic_payment_methods[enabled]": "true",
      "automatic_payment_methods[allow_redirects]": "never",
    });
    return this.post("/v1/setup_intents", withMetadata(form, req.metadata), req.idempotencyKey);
  }

  async chargeSaved(savedCard: string, req: SavedCardCharge): Promise<PaymentIntent> {
    const [customer = "", method = ""] = savedCard.split(":");
    const form = new URLSearchParams({
      amount: String(req.amountMinor),
      currency: req.currency.toLowerCase(),
      customer,
      payment_method: method,
      confirm: "true",
      off_session: "true",
      description: req.description,
    });
    const r = await this.post(
      "/v1/payment_intents",
      withMetadata(form, req.metadata),
      req.idempotencyKey,
    );
    // nobody is there to answer a challenge: it is a refusal, and the guest pays on their page
    return r.status === "requires_action"
      ? {
          intentId: r.intentId,
          status: "failed",
          failureReason: "the bank asks the guest to approve it",
        }
      : r;
  }

  /** A customer of our account for this guest: Stripe reuses a card only through one. */
  private async customer(
    who: { name: string; email: string },
    idempotencyKey: string,
  ): Promise<{ id: string; why: "" } | { id: null; why: string }> {
    const res = await this.send(
      "/v1/customers",
      new URLSearchParams({ name: who.name, email: who.email }),
      `${idempotencyKey}:customer`,
    );
    const o = (res.body ?? {}) as { id?: string; error?: { message?: string } };
    return res.status < 400 && o.id
      ? { id: o.id, why: "" }
      : { id: null, why: o.error?.message ?? `stripe ${String(res.status)}` };
  }

  private send(path: string, form: URLSearchParams, idempotencyKey: string) {
    return this.http.request({
      method: "POST",
      path,
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": idempotencyKey,
      },
      body: form.toString(),
    });
  }

  private async post(
    path: string,
    form: URLSearchParams,
    idempotencyKey: string,
  ): Promise<PaymentIntent> {
    const res = await this.send(path, form, idempotencyKey);
    return toIntent(res.status, res.body);
  }

  async confirmIntent(intentId: string): Promise<PaymentIntent> {
    const base = intentId.startsWith("seti_") ? "/v1/setup_intents" : "/v1/payment_intents";
    // A challenge answered in the browser leaves the intent already succeeded, and Stripe
    // rejects a confirm on one of those: look first, confirm only if there is anything to do.
    const got = await this.http.request({
      method: "GET",
      path: `${base}/${intentId}`,
      headers: { authorization: `Bearer ${this.secretKey}` },
    });
    const current = toIntent(got.status, got.body);
    if (current.status === "succeeded" || current.status === "requires_capture") return current;
    const res = await this.http.request({
      method: "POST",
      path: `${base}/${intentId}/confirm`,
      headers: { authorization: `Bearer ${this.secretKey}` },
      body: "",
    });
    return toIntent(res.status, res.body);
  }

  async capture(intentId: string, amountMinor?: number): Promise<PaymentIntent> {
    const form = new URLSearchParams();
    if (amountMinor !== undefined) form.set("amount_to_capture", String(amountMinor));
    const res = await this.http.request({
      method: "POST",
      path: `/v1/payment_intents/${intentId}/capture`,
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    return toIntent(res.status, res.body);
  }

  /** Cancelling an intent that waits for its capture lets go of the hold on the guest's card. */
  async release(intentId: string): Promise<{ released: boolean }> {
    const res = await this.http.request({
      method: "POST",
      path: `/v1/payment_intents/${intentId}/cancel`,
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "",
    });
    const o = (res.body ?? {}) as StripeIntent;
    return { released: res.status < 400 && o.status === "canceled" };
  }

  async refund(
    intentId: string,
    amountMinor: number,
    idempotencyKey: string,
  ): Promise<{ refundId: string; status: "succeeded" | "failed" }> {
    const form = new URLSearchParams({ payment_intent: intentId, amount: String(amountMinor) });
    const res = await this.http.request({
      method: "POST",
      path: "/v1/refunds",
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": idempotencyKey,
      },
      body: form.toString(),
    });
    const o = (res.body ?? {}) as { id?: string; status?: string };
    return {
      refundId: o.id ?? "",
      status: res.status < 400 && o.id && o.status !== "failed" ? "succeeded" : "failed",
    };
  }
}

const refused = (why: string): PaymentIntent => ({
  intentId: "",
  status: "failed",
  failureReason: why,
});

function withMetadata(form: URLSearchParams, metadata: Record<string, string>): URLSearchParams {
  for (const [k, v] of Object.entries(metadata)) form.set(`metadata[${k}]`, v);
  return form;
}

interface StripeIntent {
  id?: string;
  status?: string;
  client_secret?: string;
  customer?: string | null;
  payment_method?: string | null;
  setup_future_usage?: string | null;
  usage?: string | null;
  next_action?: { type?: string; redirect_to_url?: { url?: string } };
  last_payment_error?: { message?: string; code?: string };
  error?: { message?: string; code?: string; payment_intent?: StripeIntent };
}

function toIntent(status: number, body: unknown): PaymentIntent {
  const o = (body ?? {}) as StripeIntent;
  // a declined confirm comes back as a 402 whose error carries the intent
  const pi = status >= 400 ? (o.error?.payment_intent ?? o) : o;
  const failure = o.error?.message ?? o.error?.code ?? pi.last_payment_error?.message;
  if (status >= 400 || !pi.id)
    return {
      intentId: pi.id ?? "",
      status: "failed",
      failureReason: failure ?? `stripe ${String(status)}`,
    };
  const mapped: PaymentIntentStatus =
    pi.status === "succeeded"
      ? "succeeded"
      : pi.status === "requires_capture"
        ? "requires_capture"
        : pi.status === "requires_action" || pi.status === "requires_confirmation"
          ? "requires_action"
          : pi.status === "processing"
            ? "requires_action"
            : "failed";
  // the client secret is what Stripe.js needs to run the challenge in place; the redirect
  // url or the action type is the fallback when Stripe did not hand one back
  const next = pi.client_secret ?? pi.next_action?.redirect_to_url?.url ?? pi.next_action?.type;
  const kept =
    mapped === "succeeded" &&
    (pi.setup_future_usage === "off_session" || pi.usage === "off_session") &&
    pi.customer &&
    pi.payment_method;
  return {
    intentId: pi.id,
    status: mapped,
    ...(mapped === "requires_action" && next ? { nextAction: next } : {}),
    ...(mapped === "failed" ? { failureReason: failure ?? pi.status ?? "failed" } : {}),
    ...(kept ? { savedCard: `${pi.customer}:${pi.payment_method}` } : {}),
  };
}
