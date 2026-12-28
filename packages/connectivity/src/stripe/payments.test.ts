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
          code: "card_declined",
          message: "Your card was declined.",
          payment_intent: { id: "pi_3", status: "requires_payment_method" },
        },
      },
    };
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.createIntent(req)).toEqual({
      intentId: "pi_3",
      status: "failed",
      failureReason: "Your card was declined.",
    });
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
    http.next = { status: 400, headers: {}, body: { error: { message: "already captured" } } };
    expect(await p.release("pi_1")).toEqual({ released: false });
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
          payment_method: "pm_9",
          setup_future_usage: "off_session",
        },
      },
    ];
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(
      await p.createIntent({ ...req, keepFor: { name: "Ana Sousa", email: "ana@example.com" } }),
    ).toEqual({ intentId: "pi_9", status: "succeeded", savedCard: "cus_9:pm_9" });
    expect(http.requests[0]!.path).toBe("/v1/customers");
    expect(http.requests[0]!.headers?.["idempotency-key"]).toBe("hold:h1:customer");
    expect(String(http.requests[0]!.body)).toBe("name=Ana+Sousa&email=ana%40example.com");
    expect(String(http.requests[1]!.body)).toContain("customer=cus_9");
    expect(String(http.requests[1]!.body)).toContain("setup_future_usage=off_session");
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
    expect(http.requests[2]!.path).toBe("/v1/setup_intents/seti_1");
  });

  it("charges a kept card off-session, and calls a bank's challenge a refusal", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    const charge = {
      amountMinor: 31_500,
      currency: "EUR",
      description: "Balance",
      idempotencyKey: "schedule:s1:0",
      metadata: { schedule_id: "s1" },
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
    ])
      expect(body).toContain(part);
    http.next = {
      status: 402,
      headers: {},
      body: {
        error: {
          code: "authentication_required",
          message: "The card was declined: authentication required",
          payment_intent: { id: "pi_2", status: "requires_payment_method" },
        },
      },
    };
    expect(
      await p.chargeSaved("cus_9:pm_9", { ...charge, idempotencyKey: "schedule:s1:1" }),
    ).toEqual({
      intentId: "pi_2",
      status: "failed",
      failureReason: "The card was declined: authentication required",
    });
  });
});
