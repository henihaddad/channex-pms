import { describe, expect, it } from "vitest";
import type { HttpRequest, HttpResponse, HttpTransport } from "../transport/http.js";
import { StripePaymentProvider } from "./payments.js";

class FakeStripe implements HttpTransport {
  requests: HttpRequest[] = [];
  next: HttpResponse = { status: 200, headers: {}, body: { id: "pi_1", status: "succeeded" } };
  /** Scripted replies, consumed in order; `next` answers once the script runs out. */
  queue: HttpResponse[] = [];
  async request(req: HttpRequest): Promise<HttpResponse> {
    this.requests.push(req);
    return this.queue.shift() ?? this.next;
  }
}
const req = {
  amountMinor: 24000,
  currency: "EUR",
  paymentMethodToken: "pm_card_visa",
  capture: "automatic" as const,
  description: "Stay at Owner Flat",
  idempotencyKey: "hold:h1",
  metadata: { hold_id: "h1", property_id: "p1" },
};

describe("StripePaymentProvider", () => {
  it("creates and confirms an intent with the token, never a PAN, under the idempotency key", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.createIntent(req)).toEqual({ intentId: "pi_1", status: "succeeded" });
    const r = http.requests[0]!;
    expect(r.method).toBe("POST");
    expect(r.path).toBe("/v1/payment_intents");
    expect(r.headers?.["idempotency-key"]).toBe("hold:h1");
    expect(String(r.body)).toContain("amount=24000&currency=eur&payment_method=pm_card_visa");
    expect(String(r.body)).toContain("confirm=true");
    expect(String(r.body)).toContain("metadata%5Bhold_id%5D=h1");
    expect(String(r.body)).not.toMatch(/\d{13,19}/);
  });

  it("maps SCA to requires_action with the next step, then confirms", async () => {
    const http = new FakeStripe();
    http.next = {
      status: 200,
      headers: {},
      body: {
        id: "pi_2",
        status: "requires_action",
        next_action: { type: "use_stripe_sdk" },
      },
    };
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.createIntent(req)).toEqual({
      intentId: "pi_2",
      status: "requires_action",
      nextAction: "use_stripe_sdk",
    });
    // the challenge is still open: look, then confirm
    http.queue = [
      { status: 200, headers: {}, body: { id: "pi_2", status: "requires_action" } },
      { status: 200, headers: {}, body: { id: "pi_2", status: "succeeded" } },
    ];
    expect(await p.confirmIntent("pi_2")).toEqual({ intentId: "pi_2", status: "succeeded" });
    expect(http.requests[1]!.method).toBe("GET");
    expect(http.requests[2]!.path).toBe("/v1/payment_intents/pi_2/confirm");
    // reading alone changes nothing: the guest may be with their bank right now
    http.next = { status: 200, headers: {}, body: { id: "pi_2", status: "requires_action" } };
    expect((await p.read("pi_2")).status).toBe("requires_action");
    expect(http.requests).toHaveLength(4);
    expect(http.requests[3]).toMatchObject({
      method: "GET",
      path: "/v1/payment_intents/pi_2?expand%5B%5D=payment_method",
    });
  });

  it("does not re-confirm an intent the browser already carried through the challenge", async () => {
    const http = new FakeStripe();
    http.next = { status: 200, headers: {}, body: { id: "pi_4", status: "succeeded" } };
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.confirmIntent("pi_4")).toEqual({ intentId: "pi_4", status: "succeeded" });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]!.method).toBe("GET");
  });

  it("hands the client secret to the browser as the next step when Stripe returns one", async () => {
    const http = new FakeStripe();
    http.next = {
      status: 200,
      headers: {},
      body: {
        id: "pi_5",
        status: "requires_action",
        client_secret: "pi_5_secret_abc",
        next_action: { type: "use_stripe_sdk" },
      },
    };
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.createIntent(req)).toEqual({
      intentId: "pi_5",
      status: "requires_action",
      nextAction: "pi_5_secret_abc",
    });
  });

  it("surfaces a decline as a recoverable failure carrying Stripe's reason", async () => {
    const http = new FakeStripe();
    http.next = {
      status: 402,
      headers: {},
      body: {
        error: {
          type: "card_error",
          code: "card_declined",
          decline_code: "insufficient_funds",
          message: "Your card has insufficient funds.",
          payment_intent: { id: "pi_3", status: "requires_payment_method" },
        },
      },
    };
    const p = new StripePaymentProvider(http, "sk_test_x");
    // the bank's own code where it gave one: our pages say it in the guest's language
    expect(await p.createIntent(req)).toEqual({
      intentId: "pi_3",
      status: "failed",
      failureReason: "insufficient_funds",
    });
    http.next.body = { error: { type: "invalid_request_error", message: "No such token." } };
    http.next.status = 400;
    expect(await p.createIntent(req)).toEqual({
      intentId: "",
      status: "failed",
      failureReason: "No such token.",
    });
  });

  it("never reads trouble at Stripe as a refusal: nobody knows what became of it", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    const { metadata, currency, description } = req;
    for (const status of [409, 424, 429, 500, 503]) {
      http.next = { status, headers: {}, body: { error: { message: "Something went wrong" } } };
      for (const ask of [
        () => p.createIntent(req),
        () => p.createIntent({ ...req, keepFor: { name: "Ana", email: "ana@example.com" } }),
        () => p.read("pi_1"),
        () => p.capture("pi_1"),
        () => p.release("pi_1"),
        () => p.refund("pi_1", 100, "k"),
        () =>
          p.chargeSaved("cus_9:pm_9", {
            ...{ amountMinor: 100, currency, description, metadata },
            ...{ capture: "automatic", idempotencyKey: "k" },
          }),
      ])
        await expect(ask()).rejects.toThrow(`stripe ${String(status)}`);
    }
    // whoever stands in front of the page is not kept waiting for ever
    expect(http.requests.every((r) => r.timeoutMs === 25_000)).toBe(true);
  });

  it("finds a payment whose answer was lost by the try in its metadata, page after page", async () => {
    const http = new FakeStripe();
    http.queue = [
      {
        status: 200,
        headers: {},
        body: { data: [{ id: "pi_7", metadata: { attempt_id: "other" } }], has_more: true },
      },
      {
        status: 200,
        headers: {},
        body: { data: [{ id: "pi_8", metadata: { attempt_id: "a1" } }], has_more: false },
      },
      { status: 200, headers: {}, body: { id: "pi_8", status: "succeeded" } },
    ];
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.find("a1", "2026-07-01T10:00:00Z")).toEqual({
      intentId: "pi_8",
      status: "succeeded",
    });
    const asked = (i: number) => new URL(http.requests[i]!.path, "https://api.stripe.com");
    expect(asked(0).pathname).toBe("/v1/payment_intents");
    const from = Date.parse("2026-07-01T10:00:00Z") / 1000 - 60;
    expect(Object.fromEntries(asked(0).searchParams)).toEqual({
      "created[gte]": String(from),
      "created[lte]": String(from + 3600),
      limit: "100",
    });
    expect(asked(1).searchParams.get("starting_after")).toBe("pi_7");
    http.next = { status: 200, headers: {}, body: { data: [], has_more: false } };
    // a card that was only kept is another list of theirs
    expect(await p.find("a2", "2026-07-01T10:00:00Z", true)).toBeNull();
    expect(asked(3).pathname).toBe("/v1/setup_intents");
  });

  it("refunds by intent with an idempotency key and manual capture captures", async () => {
    const http = new FakeStripe();
    http.next = { status: 200, headers: {}, body: { id: "re_1", status: "succeeded" } };
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.refund("pi_1", 5000, "refund:b1:1")).toEqual({
      refundId: "re_1",
      status: "succeeded",
    });
    expect(String(http.requests[0]!.body)).toBe("payment_intent=pi_1&amount=5000");
    expect(http.requests[0]!.headers?.["idempotency-key"]).toBe("refund:b1:1");
    http.next = { status: 200, headers: {}, body: { id: "pi_1", status: "succeeded" } };
    expect(await p.capture("pi_1", 24000)).toEqual({ intentId: "pi_1", status: "succeeded" });
    expect(http.requests[1]!.path).toBe("/v1/payment_intents/pi_1/capture");
    expect(http.requests[1]!.body).toBe("amount_to_capture=24000");
    // the first answer was lost: Stripe says it was taken before, which is what was asked for
    http.next = {
      status: 400,
      headers: {},
      body: {
        error: {
          code: "payment_intent_unexpected_state",
          payment_intent: { id: "pi_1", status: "succeeded" },
        },
      },
    };
    expect(await p.capture("pi_1", 24000)).toEqual({ intentId: "pi_1", status: "succeeded" });
  });

  it("says why a refund was refused, and takes one that waits for our balance as done", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    const answers = async (status: number, body: unknown) => {
      http.next = { status, headers: {}, body };
      return p.refund("pi_1", 5000, "k");
    };
    expect(await answers(200, { id: "re_1", status: "pending" })).toEqual({
      refundId: "re_1",
      status: "succeeded",
    });
    expect(await answers(200, { id: "re_2", status: "canceled" })).toEqual({
      refundId: "re_2",
      status: "failed",
      reason: "stripe 200",
    });
    expect(
      await answers(200, { id: "re_3", status: "failed", failure_reason: "lost_or_stolen_card" }),
    ).toMatchObject({ status: "failed", reason: "lost_or_stolen_card" });
    expect(
      await answers(400, { error: { code: "charge_disputed", message: "charged back" } }),
    ).toEqual({ refundId: "", status: "failed", reason: "charge_disputed" });
    expect(await answers(400, { error: { message: "No such payment_intent" } })).toMatchObject({
      reason: "No such payment_intent",
    });
  });

  it("tells of refunds the bank sent back since, page after page", async () => {
    const http = new FakeStripe();
    const page = (data: unknown[], more: boolean) => ({
      status: 200,
      headers: {},
      body: { object: "list", data, has_more: more },
    });
    http.queue = [
      page(
        [
          { id: "re_4", status: "succeeded" },
          { id: "re_3", status: "failed", failure_reason: "expired_or_canceled_card" },
        ],
        true,
      ),
      page(
        [
          { id: "re_2", status: "pending" },
          { id: "re_1", status: "canceled" },
        ],
        false,
      ),
    ];
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.refundsReturned("2026-07-01T10:00:00Z")).toEqual([
      { refundId: "re_3", reason: "expired_or_canceled_card" },
      { refundId: "re_1", reason: "canceled" },
    ]);
    expect(http.requests.map((r) => [r.method, r.path])).toEqual([
      ["GET", "/v1/refunds?created%5Bgte%5D=1782900000&limit=100"],
      ["GET", "/v1/refunds?created%5Bgte%5D=1782900000&limit=100&starting_after=re_3"],
    ]);
    http.next = { status: 401, headers: {}, body: {} };
    await expect(p.refundsReturned("2026-07-01T10:00:00Z")).rejects.toThrow("stripe 401");
  });

  it("lets go of a held amount by cancelling its intent", async () => {
    const http = new FakeStripe();
    http.next = { status: 200, headers: {}, body: { id: "pi_1", status: "canceled" } };
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.release("pi_1")).toEqual({ released: true });
    expect(http.requests[0]).toMatchObject({
      method: "POST",
      path: "/v1/payment_intents/pi_1/cancel",
    });
    // it is gone already: the bank let go of it, or we did and never heard
    http.next = {
      status: 400,
      headers: {},
      body: { error: { payment_intent: { id: "pi_1", status: "canceled" } } },
    };
    expect(await p.release("pi_1")).toEqual({ released: true });
    http.next = {
      status: 400,
      headers: {},
      body: { error: { payment_intent: { id: "pi_1", status: "succeeded" } } },
    };
    expect(await p.release("pi_1")).toEqual({ released: false, reason: "succeeded" });
    http.next = { status: 200, headers: {}, body: { id: "seti_1", status: "canceled" } };
    await p.release("seti_1");
    expect(http.requests.at(-1)!.path).toBe("/v1/setup_intents/seti_1/cancel");
  });

  it("keeps the card for later amounts: a customer first, then an intent set up for off-session use", async () => {
    const http = new FakeStripe();
    http.queue = [
      { status: 200, headers: {}, body: { id: "cus_9" } },
      {
        status: 200,
        headers: {},
        body: {
          id: "pi_9",
          status: "succeeded",
          customer: "cus_9",
          payment_method: {
            id: "pm_9",
            card: { brand: "visa", last4: "4242", exp_month: 4, exp_year: 2031 },
          },
          setup_future_usage: "off_session",
        },
      },
    ];
    const p = new StripePaymentProvider(http, "sk_test_x");
    // which card it is comes along, so that a guest is told the right one later
    expect(
      await p.createIntent({ ...req, keepFor: { name: "Ana Sousa", email: "ana@example.com" } }),
    ).toEqual({
      intentId: "pi_9",
      status: "succeeded",
      savedCard: "cus_9:pm_9",
      card: { brand: "visa", last4: "4242", expiry: "04/31" },
    });
    expect(http.requests[0]!.path).toBe("/v1/customers");
    expect(http.requests[0]!.headers?.["idempotency-key"]).toBe("hold:h1:customer");
    expect(String(http.requests[0]!.body)).toBe("name=Ana+Sousa&email=ana%40example.com");
    expect(String(http.requests[1]!.body)).toContain("customer=cus_9");
    expect(String(http.requests[1]!.body)).toContain("setup_future_usage=off_session");
    expect(String(http.requests[1]!.body)).toContain("expand%5B%5D=payment_method");
  });

  it("keeps a card without charging it through a setup intent, and confirms that one by its own path", async () => {
    const http = new FakeStripe();
    http.queue = [
      { status: 200, headers: {}, body: { id: "cus_9" } },
      {
        status: 200,
        headers: {},
        body: { id: "seti_1", status: "requires_action", client_secret: "seti_1_secret_x" },
      },
      {
        status: 200,
        headers: {},
        body: {
          id: "seti_1",
          status: "succeeded",
          customer: "cus_9",
          payment_method: "pm_9",
          usage: "off_session",
        },
      },
    ];
    const p = new StripePaymentProvider(http, "sk_test_x");
    const kept = await p.keepCard({
      paymentMethodToken: "pm_9",
      idempotencyKey: "hold:h1",
      metadata: { hold_id: "h1" },
      keepFor: { name: "Ana Sousa", email: "ana@example.com" },
    });
    expect(kept).toEqual({
      intentId: "seti_1",
      status: "requires_action",
      nextAction: "seti_1_secret_x",
    });
    expect(http.requests[1]!.path).toBe("/v1/setup_intents");
    expect(String(http.requests[1]!.body)).not.toContain("amount");
    expect(await p.confirmIntent("seti_1")).toEqual({
      intentId: "seti_1",
      status: "succeeded",
      savedCard: "cus_9:pm_9",
    });
    expect(http.requests[2]!.path).toBe("/v1/setup_intents/seti_1?expand%5B%5D=payment_method");
  });

  it("charges a kept card off-session, and calls a bank's challenge a refusal", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    const charge = {
      amountMinor: 31_500,
      currency: "EUR",
      capture: "automatic" as const,
      description: "Balance",
      idempotencyKey: "attempt:a1",
      metadata: { attempt_id: "a1", schedule_id: "s1" },
    };
    expect(await p.chargeSaved("cus_9:pm_9", charge)).toEqual({
      intentId: "pi_1",
      status: "succeeded",
    });
    const body = String(http.requests[0]!.body);
    for (const part of [
      "customer=cus_9",
      "payment_method=pm_9",
      "off_session=true",
      "amount=31500",
      "capture_method=automatic",
    ])
      expect(body).toContain(part);
    http.next = {
      status: 402,
      headers: {},
      body: {
        error: {
          type: "card_error",
          code: "authentication_required",
          message: "The card was declined: authentication required",
          payment_intent: { id: "pi_2", status: "requires_payment_method" },
        },
      },
    };
    const second = { ...charge, idempotencyKey: "attempt:a2" };
    const challenged = { intentId: "pi_2", status: "failed" };
    expect(await p.chargeSaved("cus_9:pm_9", second)).toEqual({
      ...challenged,
      failureReason: "authentication_required",
    });
    http.next = { status: 200, headers: {}, body: { id: "pi_2", status: "requires_action" } };
    expect(await p.chargeSaved("cus_9:pm_9", second)).toEqual({
      ...challenged,
      failureReason: "authentication_required",
    });
    // a deposit is held on the same card, not taken from it
    http.next = { status: 200, headers: {}, body: { id: "pi_3", status: "requires_capture" } };
    expect(await p.chargeSaved("cus_9:pm_9", { ...charge, capture: "manual" })).toEqual({
      intentId: "pi_3",
      status: "requires_capture",
    });
    expect(String(http.requests.at(-1)!.body)).toContain("capture_method=manual");
  });
});
