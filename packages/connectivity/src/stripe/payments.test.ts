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

  it("surfaces a decline as a recoverable failure carrying the bank's own reason", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    const refused = async (error: Record<string, string>) => {
      http.next = {
        status: 402,
        headers: {},
        body: {
          error: { ...error, payment_intent: { id: "pi_3", status: "requires_payment_method" } },
        },
      };
      const r = await p.createIntent(req);
      expect(r).toMatchObject({ intentId: "pi_3", status: "failed" });
      return r.failureReason;
    };
    const card = { type: "card_error", message: "Your card has insufficient funds." };
    expect(
      await refused({ ...card, code: "card_declined", decline_code: "insufficient_funds" }),
    ).toBe("insufficient_funds");
    expect(await refused({ ...card, code: "expired_card" })).toBe("expired_card");
    // not about the card: the words help whoever reads the log more than the code
    expect(
      await refused({
        type: "invalid_request_error",
        code: "amount_too_small",
        message: "Amount must be at least €0.50 eur",
      }),
    ).toBe("Amount must be at least €0.50 eur");

    // a later look finds the same on the intent
    http.next = {
      status: 200,
      headers: {},
      body: {
        id: "pi_3",
        status: "requires_payment_method",
        last_payment_error: { ...card, code: "card_declined", decline_code: "lost_card" },
      },
    };
    expect(await p.read("pi_3")).toMatchObject({ status: "failed", failureReason: "lost_card" });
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

  const body = (r: HttpRequest) => Object.fromEntries(new URLSearchParams(String(r.body)));

  it("keeps the card for later only when the guest said yes: a customer, the card on it", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    http.queue = [
      { status: 200, headers: {}, body: { id: "cus_1" } },
      {
        status: 200,
        headers: {},
        body: {
          id: "pi_1",
          status: "succeeded",
          customer: "cus_1",
          setup_future_usage: "off_session",
          payment_method: {
            id: "pm_1",
            card: { brand: "visa", last4: "4242", exp_month: 4, exp_year: 2029 },
          },
        },
      },
    ];
    const r = await p.createIntent({
      ...req,
      keepFor: { customerRef: null, name: "Ada Vale", email: "ada@example.com" },
    });
    expect(r).toEqual({
      intentId: "pi_1",
      status: "succeeded",
      kept: {
        customerRef: "cus_1",
        methodRef: "pm_1",
        brand: "visa",
        last4: "4242",
        expiry: "04/29",
      },
    });
    expect(http.requests[0]!.path).toBe("/v1/customers");
    expect(http.requests[0]!.headers?.["idempotency-key"]).toBe("hold:h1:customer");
    expect(body(http.requests[0]!)).toEqual({ name: "Ada Vale", email: "ada@example.com" });
    expect(body(http.requests[1]!)).toMatchObject({
      customer: "cus_1",
      setup_future_usage: "off_session",
      "expand[]": "payment_method",
    });

    // a guest we have a customer for gets no second one, and a plain payment keeps nothing
    http.requests = [];
    http.next = { status: 200, headers: {}, body: { id: "pi_2", status: "succeeded" } };
    await p.createIntent({ ...req, keepFor: { customerRef: "cus_9", name: "Ada", email: null } });
    expect(http.requests).toHaveLength(1);
    expect(body(http.requests[0]!)).toMatchObject({ customer: "cus_9" });
    await p.createIntent(req);
    expect(body(http.requests[1]!)).not.toHaveProperty("setup_future_usage");
    expect(body(http.requests[1]!)).not.toHaveProperty("customer");
  });

  it("checks and keeps a card with nothing to pay yet, through the bank's challenge too", async () => {
    const http = new FakeStripe();
    const card = { brand: "visa", last4: "4242", exp_month: 4, exp_year: 2031 };
    const kept = {
      id: "seti_1",
      status: "succeeded",
      usage: "off_session",
      customer: "cus_1",
      payment_method: { id: "pm_card_visa", card },
    };
    http.queue = [
      { status: 200, headers: {}, body: { id: "cus_1" } },
      { status: 200, headers: {}, body: kept },
    ];
    const p = new StripePaymentProvider(http, "sk_test_x");
    const nothing = {
      ...req,
      amountMinor: 0,
      keepFor: { customerRef: null, name: "Ana Silva", email: "ana@example.com" },
    };
    const label = {
      customerRef: "cus_1",
      methodRef: "pm_card_visa",
      brand: "visa",
      last4: "4242",
      expiry: "04/31",
    };
    expect(await p.createIntent(nothing)).toEqual({
      intentId: "seti_1",
      status: "succeeded",
      kept: label,
    });
    const setup = http.requests[1]!;
    expect(setup.path).toBe("/v1/setup_intents");
    expect(setup.headers?.["idempotency-key"]).toBe("hold:h1");
    const body = new URLSearchParams(String(setup.body));
    expect(body.get("customer")).toBe("cus_1");
    expect(body.get("payment_method")).toBe("pm_card_visa");
    expect(body.get("usage")).toBe("off_session");
    expect(body.get("confirm")).toBe("true");
    expect(body.get("automatic_payment_methods[allow_redirects]")).toBe("never");
    // nothing is taken, so nothing may look like an amount
    expect(body.has("amount")).toBe(false);

    // the bank wants to see the guest: the browser gets the secret, and coming back reads the setup
    http.queue = [
      { status: 200, headers: {}, body: { id: "cus_1" } },
      {
        status: 200,
        headers: {},
        body: { id: "seti_2", status: "requires_action", client_secret: "seti_2_secret_x" },
      },
      { status: 200, headers: {}, body: { ...kept, id: "seti_2" } },
    ];
    expect(await p.createIntent(nothing)).toEqual({
      intentId: "seti_2",
      status: "requires_action",
      nextAction: "seti_2_secret_x",
    });
    expect(await p.confirmIntent("seti_2")).toMatchObject({ status: "succeeded", kept: label });
    expect(http.requests.at(-1)!.path).toBe("/v1/setup_intents/seti_2?expand%5B%5D=payment_method");

    // a card the bank will not keep is a decline like any other
    http.queue = [
      { status: 200, headers: {}, body: { id: "cus_1" } },
      {
        status: 402,
        headers: {},
        body: {
          error: {
            type: "card_error",
            code: "card_declined",
            decline_code: "generic_decline",
            message: "Your card was declined.",
            setup_intent: { id: "seti_3", status: "requires_payment_method" },
          },
        },
      },
    ];
    expect(await p.createIntent(nothing)).toEqual({
      intentId: "seti_3",
      status: "failed",
      failureReason: "generic_decline",
    });
  });

  it("charges a kept card while the guest is away, and says so when the bank wants them there", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    const charge = {
      customerRef: "cus_1",
      methodRef: "pm_1",
      amountMinor: 70000,
      currency: "EUR",
      description: "The rest of your stay",
      idempotencyKey: "attempt:a1",
      metadata: { attempt_id: "a1" },
    };
    expect(await p.chargeKept(charge)).toEqual({ intentId: "pi_1", status: "succeeded" });
    expect(body(http.requests[0]!)).toEqual({
      amount: "70000",
      currency: "eur",
      customer: "cus_1",
      payment_method: "pm_1",
      off_session: "true",
      confirm: "true",
      description: "The rest of your stay",
      "metadata[attempt_id]": "a1",
    });
    expect(http.requests[0]!.headers?.["idempotency-key"]).toBe("attempt:a1");
    http.next = {
      status: 402,
      headers: {},
      body: {
        error: {
          type: "card_error",
          code: "authentication_required",
          decline_code: "authentication_required",
          message: "Your card was declined. This transaction requires authentication.",
          payment_intent: { id: "pi_7", status: "requires_payment_method" },
        },
      },
    };
    expect(await p.chargeKept(charge)).toMatchObject({
      intentId: "pi_7",
      status: "failed",
      failureReason: "authentication_required",
    });
    http.next = { status: 200, headers: {}, body: { id: "pi_8", status: "requires_action" } };
    expect(await p.chargeKept(charge)).toMatchObject({ intentId: "pi_8", status: "failed" });
  });

  it("lets go of a blocked amount, and takes the answer 'gone already' for a yes", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    http.next = { status: 200, headers: {}, body: { id: "pi_1", status: "canceled" } };
    expect(await p.release("pi_1")).toEqual({ released: true });
    expect(http.requests[0]).toMatchObject({
      method: "POST",
      path: "/v1/payment_intents/pi_1/cancel",
    });
    http.next = {
      status: 400,
      headers: {},
      body: {
        error: {
          code: "payment_intent_unexpected_state",
          message: "You cannot cancel this PaymentIntent because it has a status of canceled.",
          payment_intent: { id: "pi_1", status: "canceled" },
        },
      },
    };
    expect(await p.release("pi_1")).toEqual({ released: true });
    http.next.body = {
      error: { message: "already captured", payment_intent: { id: "pi_1", status: "succeeded" } },
    };
    expect(await p.release("pi_1")).toEqual({ released: false, reason: "already captured" });
  });

  it("takes part of a blocked amount once: a lost answer is not a second capture", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    expect(await p.capture("pi_1", 8000)).toEqual({ intentId: "pi_1", status: "succeeded" });
    expect(body(http.requests[0]!)).toEqual({ amount_to_capture: "8000" });
    expect(http.requests[0]!.headers?.["idempotency-key"]).toBe("capture:pi_1");
    http.next = {
      status: 400,
      headers: {},
      body: { error: { message: "x", payment_intent: { id: "pi_1", status: "succeeded" } } },
    };
    expect(await p.capture("pi_1", 8000)).toEqual({ intentId: "pi_1", status: "succeeded" });
    http.next.body = {
      error: { message: "expired", payment_intent: { id: "pi_1", status: "canceled" } },
    };
    expect(await p.capture("pi_1", 8000)).toMatchObject({
      status: "failed",
      failureReason: "expired",
    });
  });

  it("looks without touching, and finds a payment whose answer never arrived", async () => {
    const http = new FakeStripe();
    const p = new StripePaymentProvider(http, "sk_test_x");
    http.next = {
      status: 200,
      headers: {},
      body: { id: "pi_2", status: "requires_action", client_secret: "pi_2_secret" },
    };
    expect(await p.read("pi_2")).toEqual({
      intentId: "pi_2",
      status: "requires_action",
      nextAction: "pi_2_secret",
    });
    expect(http.requests.map((r) => r.method)).toEqual(["GET"]);

    http.requests = [];
    http.queue = [
      {
        status: 200,
        headers: {},
        body: { has_more: true, data: [{ id: "pi_a", metadata: { attempt_id: "other" } }] },
      },
      {
        status: 200,
        headers: {},
        body: { has_more: false, data: [{ id: "pi_b", metadata: { attempt_id: "a1" } }] },
      },
      { status: 200, headers: {}, body: { id: "pi_b", status: "succeeded" } },
    ];
    expect(await p.find("a1", "2027-01-10T10:00:00.000Z")).toEqual({
      intentId: "pi_b",
      status: "succeeded",
    });
    const first = new URL(`https://api.stripe.test${http.requests[0]!.path}`).searchParams;
    expect(first.get("created[gte]")).toBe(String(Date.parse("2027-01-10T09:59:00Z") / 1000));
    expect(
      new URL(`https://api.stripe.test${http.requests[1]!.path}`).searchParams.get(
        "starting_after",
      ),
    ).toBe("pi_a");
    http.next = { status: 200, headers: {}, body: { has_more: false, data: [] } };
    expect(await p.find("nobody", "2027-01-10T10:00:00.000Z")).toBeNull();
  });
});
