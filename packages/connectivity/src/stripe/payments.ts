import type {
  CardFace,
  KeepCardRequest,
  PaymentIntent,
  PaymentIntentRequest,
  PaymentIntentStatus,
  PaymentProvider,
  RefundAnswer,
  SavedCardCharge,
} from "@pms/core";
import type { HttpRequest, HttpResponse, HttpTransport } from "../transport/http.js";

/** A guest waits for this answer in front of the page; a bank that is slow answers well within it. */
const ANSWER_MS = 25_000;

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
      form.append("expand[]", "payment_method");
    }
    return intentOf(
      await this.post("/v1/payment_intents", withMetadata(form, req.metadata), req.idempotencyKey),
    );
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
      "expand[]": "payment_method",
    });
    return intentOf(
      await this.post("/v1/setup_intents", withMetadata(form, req.metadata), req.idempotencyKey),
    );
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
      capture_method: req.capture === "manual" ? "manual" : "automatic",
      description: req.description,
    });
    const r = intentOf(
      await this.post("/v1/payment_intents", withMetadata(form, req.metadata), req.idempotencyKey),
    );
    // nobody is there to answer a challenge: it is a refusal, and the guest pays on their page
    return r.status === "requires_action"
      ? { intentId: r.intentId, status: "failed", failureReason: "authentication_required" }
      : r;
  }

  /** A customer of our account for this guest: Stripe reuses a card only through one. */
  private async customer(
    who: { name: string; email: string },
    idempotencyKey: string,
  ): Promise<{ id: string; why: "" } | { id: null; why: string }> {
    const res = await this.post(
      "/v1/customers",
      new URLSearchParams({ name: who.name, email: who.email }),
      `${idempotencyKey}:customer`,
    );
    const o = (res.body ?? {}) as { id?: string; error?: { message?: string } };
    return res.status < 400 && o.id
      ? { id: o.id, why: "" }
      : { id: null, why: o.error?.message ?? `stripe ${String(res.status)}` };
  }

  async confirmIntent(intentId: string): Promise<PaymentIntent> {
    // A challenge answered in the browser leaves the intent already succeeded, and Stripe
    // rejects a confirm on one of those: look first, confirm only if there is anything to do.
    const current = await this.read(intentId);
    if (current.status !== "requires_action") return current;
    return intentOf(await this.post(`${pathOf(intentId)}/confirm`, new URLSearchParams()));
  }

  async read(intentId: string): Promise<PaymentIntent> {
    return intentOf(await this.get(`${pathOf(intentId)}?expand%5B%5D=payment_method`));
  }

  /** The list and not the search: a search answers up to a minute late, the list never does. */
  async find(attemptId: string, sinceIso: string, kept = false): Promise<PaymentIntent | null> {
    const since = Math.floor(Date.parse(sinceIso) / 1000) - 60;
    let after = "";
    for (let page = 0; page < 10; page++) {
      const query = new URLSearchParams({
        "created[gte]": String(since),
        "created[lte]": String(since + 3600),
        limit: "100",
        ...(after ? { starting_after: after } : {}),
      });
      const res = await this.get(
        `/v1/${kept ? "setup_intents" : "payment_intents"}?${query.toString()}`,
      );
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

  async capture(intentId: string, amountMinor?: number): Promise<PaymentIntent> {
    const form = new URLSearchParams();
    if (amountMinor !== undefined) form.set("amount_to_capture", String(amountMinor));
    const res = await this.post(`${pathOf(intentId)}/capture`, form);
    // taken before, and only the answer to that was lost
    const was = (res.body as StripeIntent | null)?.error?.payment_intent;
    if (res.status >= 400 && was?.id && was.status === "succeeded")
      return { intentId: was.id, status: "succeeded" };
    return intentOf(res);
  }

  async release(intentId: string): Promise<{ released: boolean; reason?: string }> {
    const res = await this.post(`${pathOf(intentId)}/cancel`, new URLSearchParams());
    const o = (res.body ?? {}) as StripeIntent;
    const status = o.status ?? o.error?.payment_intent?.status ?? o.error?.setup_intent?.status;
    // canceled already: the bank let go of it, or our first call did and its answer was lost
    if (status === "canceled") return { released: true };
    return {
      released: false,
      reason: status ?? o.error?.message ?? `stripe ${String(res.status)}`,
    };
  }

  /**
   * One that is `pending` counts as done: it waits until our balance covers it, or for the bank, and
   * `refundsReturned` tells of those that never arrive.
   */
  async refund(
    intentId: string,
    amountMinor: number,
    idempotencyKey: string,
  ): Promise<RefundAnswer> {
    const res = await this.post(
      "/v1/refunds",
      new URLSearchParams({ payment_intent: intentId, amount: String(amountMinor) }),
      idempotencyKey,
    );
    const o = (res.body ?? {}) as StripeRefund & {
      error?: { code?: string; message?: string };
    };
    if (res.status < 400 && o.id && !cameToNothing(o))
      return { refundId: o.id, status: "succeeded" };
    return {
      refundId: o.id ?? "",
      status: "failed",
      reason:
        o.failure_reason ?? o.error?.code ?? o.error?.message ?? `stripe ${String(res.status)}`,
    };
  }

  /**
   * A refund that cannot go through fails up to a month later, or after 45 days when the account
   * never had the money for it; Stripe puts the amount back and leaves the rest to us.
   */
  async refundsReturned(sinceIso: string): Promise<Array<{ refundId: string; reason: string }>> {
    const out: Array<{ refundId: string; reason: string }> = [];
    let after = "";
    for (;;) {
      const query = new URLSearchParams({
        "created[gte]": String(Math.floor(Date.parse(sinceIso) / 1000)),
        limit: "100",
        ...(after ? { starting_after: after } : {}),
      });
      const res = await this.get(`/v1/refunds?${query.toString()}`);
      const list = (res.body ?? {}) as { data?: StripeRefund[]; has_more?: boolean };
      if (res.status >= 400 || !list.data) throw new Error(`stripe ${String(res.status)}`);
      for (const r of list.data)
        if (r.id && cameToNothing(r))
          out.push({ refundId: r.id, reason: r.failure_reason ?? r.status ?? "failed" });
      const last = list.data.at(-1)?.id;
      if (!list.has_more || !last) return out;
      after = last;
    }
  }

  private post(
    path: string,
    form: URLSearchParams,
    idempotencyKey?: string,
  ): Promise<HttpResponse> {
    return this.ask({
      method: "POST",
      path,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      body: form.toString(),
    });
  }

  private get(path: string): Promise<HttpResponse> {
    return this.ask({ method: "GET", path });
  }

  /** What Stripe decided. Trouble of theirs decides nothing: it is thrown, never read as a refusal. */
  private async ask(req: HttpRequest): Promise<HttpResponse> {
    const res = await this.http.request({
      ...req,
      headers: { authorization: `Bearer ${this.secretKey}`, ...req.headers },
      timeoutMs: ANSWER_MS,
    });
    if (res.status >= 500 || UNDECIDED.has(res.status))
      throw new Error(`stripe ${String(res.status)}: no decision`);
    return res;
  }
}

/**
 * Below 500 as well there are answers that decide nothing: the same request is still running
 * (409), somebody Stripe asked did not answer (424), too many questions at once (429).
 */
const UNDECIDED: ReadonlySet<number> = new Set([409, 424, 429]);

interface StripeRefund {
  id?: string;
  status?: string;
  failure_reason?: string;
}
const cameToNothing = (r: StripeRefund): boolean =>
  r.status === "failed" || r.status === "canceled";

/** A payment, or a card that was only kept: Stripe tells them apart by the start of the id. */
const pathOf = (intentId: string): string =>
  `/v1/${intentId.startsWith("seti_") ? "setup_intents" : "payment_intents"}/${encodeURIComponent(intentId)}`;

const refused = (why: string): PaymentIntent => ({
  intentId: "",
  status: "failed",
  failureReason: why,
});

function withMetadata(form: URLSearchParams, metadata: Record<string, string>): URLSearchParams {
  for (const [k, v] of Object.entries(metadata)) form.set(`metadata[${k}]`, v);
  return form;
}

interface StripeRefusal {
  type?: string;
  code?: string;
  /** The bank's own reason, when it gave one. */
  decline_code?: string;
  message?: string;
}

interface StripeCard {
  id: string;
  card?: { brand?: string; last4?: string; exp_month?: number; exp_year?: number };
}

interface StripeIntent {
  id?: string;
  status?: string;
  client_secret?: string;
  metadata?: Record<string, string>;
  customer?: string | null;
  /** The id, or the whole card when it was asked for with `expand`. */
  payment_method?: string | StripeCard | null;
  setup_future_usage?: string | null;
  usage?: string | null;
  next_action?: { type?: string; redirect_to_url?: { url?: string } };
  last_payment_error?: StripeRefusal;
  last_setup_error?: StripeRefusal;
  error?: StripeRefusal & { payment_intent?: StripeIntent; setup_intent?: StripeIntent };
}

/** The bank's code where there is one, which our pages say in the reader's language; else words. */
const refusal = (e: StripeRefusal | undefined): string | undefined =>
  e?.decline_code ?? (e?.type === "card_error" ? e.code : undefined) ?? e?.message ?? e?.code;

const STATUS: Record<string, PaymentIntentStatus> = {
  succeeded: "succeeded",
  requires_capture: "requires_capture",
  requires_action: "requires_action",
  requires_confirmation: "requires_action",
  processing: "requires_action",
};

function intentOf({ status, body }: HttpResponse): PaymentIntent {
  const o = (body ?? {}) as StripeIntent;
  // a declined confirm comes back as a 402 whose error carries the intent
  const pi = status >= 400 ? (o.error?.payment_intent ?? o.error?.setup_intent ?? o) : o;
  const why = refusal(o.error) ?? refusal(pi.last_payment_error) ?? refusal(pi.last_setup_error);
  if (status >= 400 || !pi.id)
    return {
      intentId: pi.id ?? "",
      status: "failed",
      failureReason: why ?? `stripe ${String(status)}`,
    };
  const mapped = STATUS[pi.status ?? ""] ?? "failed";
  // the client secret is what Stripe.js needs to run the challenge in place; the redirect
  // url or the action type is the fallback when Stripe did not hand one back
  const next = pi.client_secret ?? pi.next_action?.redirect_to_url?.url ?? pi.next_action?.type;
  return {
    intentId: pi.id,
    status: mapped,
    ...(mapped === "requires_action" && next ? { nextAction: next } : {}),
    ...(mapped === "failed" ? { failureReason: why ?? pi.status ?? "failed" } : {}),
    ...(mapped === "succeeded" || mapped === "requires_capture" ? keptCard(pi) : {}),
  };
}

/** The card this kept: only once it is paid, or checked, does Stripe tie the card to the customer. */
function keptCard(pi: StripeIntent): Pick<PaymentIntent, "savedCard" | "card"> {
  const m = pi.payment_method;
  if ((pi.setup_future_usage ?? pi.usage) !== "off_session" || !pi.customer || !m) return {};
  const card = typeof m === "string" ? null : faceOf(m);
  return {
    savedCard: `${pi.customer}:${typeof m === "string" ? m : m.id}`,
    ...(card ? { card } : {}),
  };
}

function faceOf({ card }: StripeCard): CardFace | null {
  if (!card?.last4) return null;
  const { brand = "card", last4, exp_month: month, exp_year: year } = card;
  return {
    brand,
    last4,
    expiry: month && year ? `${String(month).padStart(2, "0")}/${String(year).slice(-2)}` : null,
  };
}
