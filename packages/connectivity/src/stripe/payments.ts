import type {
  KeptCard,
  KeptCardCharge,
  PaymentIntent,
  PaymentIntentRequest,
  PaymentIntentStatus,
  PaymentProvider,
} from "@pms/core";
import type { HttpResponse, HttpTransport } from "../transport/http.js";

/**
 * Stripe PaymentIntents as the reference PaymentProvider (spec 10 §10.4). Card data
 * never reaches us: the browser's hosted fields hand over a `pm_…` token and this
 * adapter creates and confirms an intent over the REST API through the HttpTransport
 * port, so it is unit-tested with a fake transport and needs no SDK.
 */
export class StripePaymentProvider implements PaymentProvider {
  readonly kind = "stripe";
  constructor(
    private readonly http: HttpTransport,
    private readonly secretKey: string,
  ) {}

  private post(
    path: string,
    form: URLSearchParams,
    idempotencyKey?: string,
  ): Promise<HttpResponse> {
    return this.http.request({
      method: "POST",
      path,
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        "content-type": "application/x-www-form-urlencoded",
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      body: form.toString(),
    });
  }

  private get(path: string): Promise<HttpResponse> {
    return this.http.request({
      method: "GET",
      path,
      headers: { authorization: `Bearer ${this.secretKey}` },
    });
  }

  /** Stripe keeps a card on a customer: this guest's, made with the first card they let us keep. */
  private async customer(req: PaymentIntentRequest): Promise<string | null> {
    if (!req.keepFor) return null;
    if (req.keepFor.customerRef) return req.keepFor.customerRef;
    const form = new URLSearchParams({ name: req.keepFor.name });
    if (req.keepFor.email) form.set("email", req.keepFor.email);
    const res = await this.post("/v1/customers", form, `${req.idempotencyKey}:customer`);
    return (res.body as { id?: string } | null)?.id ?? null;
  }

  /** Check a card with its bank and keep it, taking nothing: a SetupIntent. */
  private async keep(req: PaymentIntentRequest, customer: string): Promise<PaymentIntent> {
    const form = new URLSearchParams({
      customer,
      payment_method: req.paymentMethodToken,
      confirm: "true",
      usage: "off_session",
      description: req.description,
      "automatic_payment_methods[enabled]": "true",
      "automatic_payment_methods[allow_redirects]": "never",
      "expand[]": "payment_method",
    });
    for (const [k, v] of Object.entries(req.metadata)) form.set(`metadata[${k}]`, v);
    const res = await this.post("/v1/setup_intents", form, req.idempotencyKey);
    return toIntent(res.status, res.body);
  }

  async createIntent(req: PaymentIntentRequest): Promise<PaymentIntent> {
    const customer = await this.customer(req);
    if (req.amountMinor === 0 && customer) return this.keep(req, customer);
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
    for (const [k, v] of Object.entries(req.metadata)) form.set(`metadata[${k}]`, v);
    if (customer) {
      // the guest said yes to being charged later for this stay, while they are away
      form.set("customer", customer);
      form.set("setup_future_usage", "off_session");
      form.append("expand[]", "payment_method");
    }
    const res = await this.post("/v1/payment_intents", form, req.idempotencyKey);
    return toIntent(res.status, res.body);
  }

  async read(intentId: string): Promise<PaymentIntent> {
    const got = await this.get(`${pathOf(intentId)}?expand%5B%5D=payment_method`);
    return toIntent(got.status, got.body);
  }

  async find(attemptId: string, sinceIso: string): Promise<PaymentIntent | null> {
    // the list, not the search: a search answers up to a minute late, the list never does
    const since = Math.floor(Date.parse(sinceIso) / 1000) - 60;
    let after = "";
    for (let page = 0; page < 10; page++) {
      const query = new URLSearchParams({
        "created[gte]": String(since),
        "created[lte]": String(since + 3600),
        limit: "100",
        ...(after ? { starting_after: after } : {}),
      });
      const res = await this.get(`/v1/payment_intents?${query.toString()}`);
      const list = (res.body ?? {}) as { data?: StripeIntent[]; has_more?: boolean };
      if (res.status >= 400 || !list.data) throw new Error(`stripe ${String(res.status)}`);
      const found = list.data.find((p) => p.metadata?.attempt_id === attemptId);
      if (found?.id) return this.read(found.id);
      const last = list.data.at(-1)?.id;
      if (!list.has_more || !last) return null;
      after = last;
    }
    return null;
  }

  async confirmIntent(intentId: string): Promise<PaymentIntent> {
    // A challenge answered in the browser leaves the intent already succeeded, and Stripe
    // rejects a confirm on one of those: look first, confirm only if there is anything to do.
    const current = await this.read(intentId);
    if (current.status === "succeeded" || current.status === "requires_capture") return current;
    const res = await this.http.request({
      method: "POST",
      path: `${pathOf(intentId)}/confirm`,
      headers: { authorization: `Bearer ${this.secretKey}` },
      body: "",
    });
    return toIntent(res.status, res.body);
  }

  async capture(intentId: string, amountMinor?: number): Promise<PaymentIntent> {
    const form = new URLSearchParams();
    if (amountMinor !== undefined) form.set("amount_to_capture", String(amountMinor));
    const res = await this.post(
      `/v1/payment_intents/${intentId}/capture`,
      form,
      `capture:${intentId}`,
    );
    // taken before, and only the answer was lost
    const was = (res.body as StripeIntent | null)?.error?.payment_intent;
    if (res.status >= 400 && was?.id && was.status === "succeeded")
      return { intentId: was.id, status: "succeeded" };
    return toIntent(res.status, res.body);
  }

  async release(intentId: string): Promise<{ released: boolean; reason?: string }> {
    const res = await this.post(
      `/v1/payment_intents/${intentId}/cancel`,
      new URLSearchParams(),
      `release:${intentId}`,
    );
    const body = (res.body ?? {}) as StripeIntent;
    const status = body.status ?? body.error?.payment_intent?.status;
    // canceled already: the bank let go of it, or our first call did and its answer was lost
    if (status === "canceled") return { released: true };
    return {
      released: false,
      reason: body.error?.message ?? status ?? `stripe ${String(res.status)}`,
    };
  }

  async chargeKept(req: KeptCardCharge): Promise<PaymentIntent> {
    const form = new URLSearchParams({
      amount: String(req.amountMinor),
      currency: req.currency.toLowerCase(),
      customer: req.customerRef,
      payment_method: req.methodRef,
      // nobody is there to answer the bank: it says yes or no
      off_session: "true",
      confirm: "true",
      description: req.description,
    });
    for (const [k, v] of Object.entries(req.metadata)) form.set(`metadata[${k}]`, v);
    const res = await this.post("/v1/payment_intents", form, req.idempotencyKey);
    const body = (res.body ?? {}) as StripeIntent;
    if (res.status < 400 && body.id && body.status === "requires_action")
      return { intentId: body.id, status: "failed", failureReason: "authentication_required" };
    return toIntent(res.status, res.body);
  }

  async refund(
    intentId: string,
    amountMinor: number,
    idempotencyKey: string,
  ): Promise<{ refundId: string; status: "succeeded" | "failed" }> {
    const res = await this.post(
      "/v1/refunds",
      new URLSearchParams({ payment_intent: intentId, amount: String(amountMinor) }),
      idempotencyKey,
    );
    const o = (res.body ?? {}) as { id?: string; status?: string };
    return {
      refundId: o.id ?? "",
      status: res.status < 400 && o.id && o.status !== "failed" ? "succeeded" : "failed",
    };
  }
}

/** A payment, or a card that was only kept: Stripe tells them apart by the start of the id. */
const pathOf = (intentId: string): string =>
  `/v1/${intentId.startsWith("seti_") ? "setup_intents" : "payment_intents"}/${encodeURIComponent(intentId)}`;

interface StripeIntent {
  id?: string;
  status?: string;
  client_secret?: string;
  next_action?: { type?: string; redirect_to_url?: { url?: string } };
  metadata?: Record<string, string>;
  customer?: string | null;
  setup_future_usage?: string | null;
  /** The same on a SetupIntent. */
  usage?: string | null;
  /** The id, or the whole card when it was asked for with `expand`. */
  payment_method?:
    | string
    | null
    | {
        id: string;
        card?: { brand?: string; last4?: string; exp_month?: number; exp_year?: number };
      };
  last_payment_error?: StripeRefusal;
  last_setup_error?: StripeRefusal;
  error?: StripeRefusal & { payment_intent?: StripeIntent; setup_intent?: StripeIntent };
}

interface StripeRefusal {
  type?: string;
  code?: string;
  /** The bank's own reason, when it gave one. */
  decline_code?: string;
  message?: string;
}

/** The bank's code where there is one, which our screens say in the guest's language; else words. */
const refusal = (e: StripeRefusal | undefined): string | undefined =>
  e?.decline_code ?? (e?.type === "card_error" ? e.code : undefined) ?? e?.message ?? e?.code;

function toIntent(status: number, body: unknown): PaymentIntent {
  const o = (body ?? {}) as StripeIntent;
  // a declined confirm comes back as a 402 whose error carries the intent
  const pi = status >= 400 ? (o.error?.payment_intent ?? o.error?.setup_intent ?? o) : o;
  const failure =
    refusal(o.error) ?? refusal(pi.last_payment_error) ?? refusal(pi.last_setup_error);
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
  const kept = mapped === "succeeded" || mapped === "requires_capture" ? keptCard(pi) : null;
  return {
    intentId: pi.id,
    status: mapped,
    ...(kept ? { kept } : {}),
    ...(mapped === "requires_action" && next ? { nextAction: next } : {}),
    ...(mapped === "failed" ? { failureReason: failure ?? pi.status ?? "failed" } : {}),
  };
}

/** The card this kept: only once it is paid, or checked, does Stripe tie the card to the customer. */
function keptCard(pi: StripeIntent): KeptCard | null {
  const m = pi.payment_method;
  const kept = pi.setup_future_usage ?? pi.usage;
  if (kept !== "off_session" || !pi.customer || !m || typeof m === "string") return null;
  const { brand = "card", last4 = "", exp_month: month, exp_year: year } = m.card ?? {};
  return {
    customerRef: pi.customer,
    methodRef: m.id,
    label: last4 ? `${brand} •••• ${last4}` : brand,
    expiry: month && year ? `${String(month).padStart(2, "0")}/${String(year).slice(-2)}` : null,
  };
}
