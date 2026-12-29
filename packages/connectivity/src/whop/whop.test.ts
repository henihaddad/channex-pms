import { describe, expect, it } from "vitest";
import { FakeBillingProvider, FakePaymentProvider, type InvoiceDraft } from "@pms/core";
import type { HttpRequest, HttpResponse, HttpTransport } from "../transport/http.js";
import { fromWhopAmount, toWhopAmount, WhopClient, WhopError } from "./client.js";
import { WhopBillingProvider } from "./billing.js";
import { WhopPaymentProvider } from "./payments.js";
import { selectMoneyProviders, whopKeyFrom } from "../money-providers.js";

/** Scripted Whop: answers by "METHOD path", in order; records every request. */
class FakeWhop implements HttpTransport {
  requests: HttpRequest[] = [];
  routes = new Map<string, HttpResponse[]>();
  on(key: string, ...bodies: Array<unknown>): this {
    this.routes.set(key, [
      ...(this.routes.get(key) ?? []),
      ...bodies.map((body) => ({ status: 200, headers: {}, body })),
    ]);
    return this;
  }
  fail(key: string, status: number, message: string): this {
    this.routes.set(key, [{ status, headers: {}, body: { error: { message, type: "x" } } }]);
    return this;
  }
  async request(req: HttpRequest): Promise<HttpResponse> {
    this.requests.push(req);
    const key = `${req.method} ${req.path}`;
    const queue = this.routes.get(key);
    if (!queue?.length) throw new Error(`unscripted ${key}`);
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (!next) throw new Error(`unscripted ${key}`);
    return next;
  }
  sent(key: string): HttpRequest[] {
    return this.requests.filter((r) => `${r.method} ${r.path}` === key);
  }
}

const client = (http: FakeWhop) =>
  new WhopClient(http, () => Promise.resolve("whop_key_test"), "biz_ota");
const noWait = { sleep: () => Promise.resolve() };

const draft: InvoiceDraft = {
  currency: "EUR",
  period: { from: "2026-11-01", to: "2026-12-01" },
  peakUnits: 3,
  lines: [],
  subtotalMinor: 3000,
  vat: { rateBps: 2300, amountMinor: 690, reverseCharge: false, note: "" },
  totalMinor: 3690,
};

describe("Whop client", () => {
  it("sends the key as a Bearer token, pins the API version and passes the idempotency key", async () => {
    const http = new FakeWhop().on("GET /accounts/me", { id: "biz_1" });
    const c = new WhopClient(http, () => Promise.resolve("k_live"));
    expect(await c.accountId()).toBe("biz_1");
    expect(await c.accountId()).toBe("biz_1");
    expect(http.requests).toHaveLength(1);
    const h = http.requests[0]!.headers!;
    expect(h.authorization).toBe("Bearer k_live");
    expect(h["api-version-date"]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    http.on("POST /payments", { id: "pay_1" });
    await c.call("POST", "/payments", { body: {}, idempotencyKey: "invoice:o1:2026-11-01" });
    expect(http.sent("POST /payments")[0]!.headers!["idempotency-key"]).toBe(
      "invoice:o1:2026-11-01",
    );
  });

  it("raises Whop's own error message", async () => {
    const http = new FakeWhop().fail("GET /accounts/me", 401, "Invalid API key");
    await expect(new WhopClient(http, () => Promise.resolve("bad")).accountId()).rejects.toEqual(
      new WhopError(401, "Invalid API key"),
    );
  });

  it("converts minor units to Whop's decimal prices and back, exactly", () => {
    expect(toWhopAmount(3690, "EUR")).toBe(36.9);
    expect(toWhopAmount(12000, "EUR")).toBe(120);
    expect(toWhopAmount(1, "EUR")).toBe(0.01);
    expect(toWhopAmount(5000, "JPY")).toBe(5000);
    expect(fromWhopAmount("36.90", "EUR")).toBe(3690);
    expect(fromWhopAmount(0.1 + 0.2, "EUR")).toBe(30);
  });
});

describe("WhopBillingProvider", () => {
  it("names a customer per organization until a card is saved, and knows its own references", async () => {
    const p = new WhopBillingProvider(client(new FakeWhop()));
    expect(await p.ensureCustomer({ orgId: "o1", customerRef: null })).toEqual({
      customerRef: "whop:o1",
    });
    expect(await p.ensureCustomer({ orgId: "o1", customerRef: "cus_stripe" })).toEqual({
      customerRef: "whop:o1",
    });
    expect(p.recognizes("mber_1")).toBe(true);
    expect(p.recognizes("whop:o1")).toBe(true);
    expect(p.recognizes("cus_Abc")).toBe(false);
  });

  it("sets a card up on a setup-mode checkout tagged with the organization", async () => {
    const http = new FakeWhop().on("POST /checkout_configurations", {
      id: "ch_1",
      purchase_url: "https://whop.com/checkout/x/?session=ch_1",
    });
    const p = new WhopBillingProvider(client(http));
    expect(
      await p.startCardSetup("whop:o1", {
        orgId: "o1",
        returnUrl: "https://app.otabridge.com/settings/billing?card=saved",
        currency: "EUR",
      }),
    ).toEqual({ redirectUrl: "https://whop.com/checkout/x/?session=ch_1" });
    expect(http.sent("POST /checkout_configurations")[0]!.body).toEqual({
      account_id: "biz_ota",
      mode: "setup",
      currency: "eur",
      metadata: { org_id: "o1", purpose: "billing_card" },
      redirect_url: "https://app.otabridge.com/settings/billing?card=saved",
    });
  });

  it("attaches the newest card saved for this organization, never another one's", async () => {
    const http = new FakeWhop()
      .on("GET /setup_intents", {
        data: [
          {
            id: "sint_other",
            checkout_configuration_id: "ch_other",
            member_id: "mber_other",
            payment_method_id: "payt_other",
          },
          {
            id: "sint_mine",
            checkout_configuration_id: "ch_mine",
            member_id: "mber_me",
            payment_method_id: "payt_me",
            payment_instrument: { card: { brand: "visa", last4: "4242" } },
          },
        ],
      })
      .on("GET /checkout_configurations/ch_other", {
        metadata: { org_id: "o2", purpose: "billing_card" },
      })
      .on("GET /checkout_configurations/ch_mine", {
        metadata: { org_id: "o1", purpose: "billing_card" },
      });
    const p = new WhopBillingProvider(client(http));
    expect(await p.attachPaymentMethod("whop:o1", "hosted", { orgId: "o1" })).toEqual({
      customerRef: "mber_me",
      methodRef: "payt_me",
      brand: "visa",
      last4: "4242",
    });
    const q = http.sent("GET /setup_intents")[0]!.query!;
    expect(q.account_id).toBe("biz_ota");
    expect(q.status).toBe("succeeded");
    await expect(
      new WhopBillingProvider(
        client(new FakeWhop().on("GET /setup_intents", { data: [] })),
      ).attachPaymentMethod("whop:o9", "hosted", { orgId: "o9" }),
    ).rejects.toThrow(/No card/);
  });

  it("charges our invoice draft off-session to the saved method, then reads it until it rests", async () => {
    const http = new FakeWhop()
      .on("POST /payments", { id: "pay_9" })
      .on(
        "GET /payments/pay_9/status",
        { id: "pay_9", status: "processing" },
        { id: "pay_9", status: "succeeded" },
      );
    const p = new WhopBillingProvider(client(http), noWait);
    expect(
      await p.charge({
        customerRef: "mber_me",
        paymentMethodRef: "payt_me",
        draft,
        idempotencyKey: "invoice:o1:2026-11-01",
        description: "OTAbridge 2026-11-01 → 2026-11-30",
      }),
    ).toEqual({ invoiceRef: "pay_9", state: "paid", pdfUrl: null });
    const r = http.sent("POST /payments")[0]!;
    expect(r.headers!["idempotency-key"]).toBe("invoice:o1:2026-11-01");
    expect(r.body).toEqual({
      account_id: "biz_ota",
      member_id: "mber_me",
      payment_method_id: "payt_me",
      off_session: true,
      variant: {
        title: "OTAbridge 2026-11-01 → 2026-11-30",
        initial_price: 36.9,
        currency: "eur",
        billing_type: "one_time",
        visibility: "hidden",
      },
      metadata: { invoice: "invoice:o1:2026-11-01" },
    });
  });

  it("leaves a declined invoice open with Whop's reason, and charges nothing without a card", async () => {
    const http = new FakeWhop()
      .on("POST /payments", { id: "pay_x" })
      .on("GET /payments/pay_x/status", {
        id: "pay_x",
        status: "requires_confirmation",
        last_payment_error: { message: "Your card was declined." },
      });
    const p = new WhopBillingProvider(client(http), noWait);
    const base = { draft, idempotencyKey: "k", description: "d" };
    expect(
      await p.charge({ ...base, customerRef: "mber_me", paymentMethodRef: "payt_me" }),
    ).toEqual({
      invoiceRef: "pay_x",
      state: "open",
      pdfUrl: null,
      failureReason: "Your card was declined.",
    });
    expect(await p.charge({ ...base, customerRef: "whop:o1", paymentMethodRef: null })).toEqual({
      invoiceRef: "",
      state: "open",
      pdfUrl: null,
      failureReason: "no_payment_method",
    });
  });
});

describe("WhopPaymentProvider", () => {
  const req = {
    amountMinor: 24000,
    currency: "EUR",
    paymentMethodToken: "",
    capture: "automatic" as const,
    description: "Stay 2026-12-10 → 2026-12-13",
    idempotencyKey: "hold:h1:k1",
    metadata: { hold_id: "h1", property_id: "p1" },
    returnUrl: "https://app.otabridge.com/book/p1/checkout/h1?paid=1",
  };

  it("sends the guest to a one-time checkout for exactly the amount due", async () => {
    const http = new FakeWhop().on("POST /checkout_configurations", {
      id: "ch_h1",
      purchase_url: "https://whop.com/checkout/plan_h1/?session=ch_h1",
    });
    const p = new WhopPaymentProvider(client(http));
    expect(p.checkout).toBe("redirect");
    expect(await p.createIntent(req)).toEqual({
      intentId: "ch_h1",
      status: "requires_action",
      nextAction: "https://whop.com/checkout/plan_h1/?session=ch_h1",
    });
    const r = http.sent("POST /checkout_configurations")[0]!;
    expect(r.headers!["idempotency-key"]).toBe("hold:h1:k1");
    expect(r.body).toEqual({
      account_id: "biz_ota",
      mode: "payment",
      redirect_url: "https://app.otabridge.com/book/p1/checkout/h1?paid=1",
      metadata: { hold_id: "h1", property_id: "p1" },
      variant: {
        title: "Stay 2026-12-10 → 2026-12-13",
        initial_price: 240,
        currency: "eur",
        billing_type: "one_time",
        visibility: "hidden",
        force_create_new_plan: true,
      },
    });
  });

  it("reads the outcome through the checkout's own price: paid, still paying, declined, not yet", async () => {
    const ch = { purchase_url: "https://whop.com/checkout/plan_h1/", variant: { id: "plan_h1" } };
    const confirm = (payments: unknown[]) =>
      new WhopPaymentProvider(
        client(
          new FakeWhop()
            .on("GET /checkout_configurations/ch_h1", ch)
            .on("GET /payments", { data: payments }),
        ),
      ).confirmIntent("ch_h1");
    expect(await confirm([{ id: "pay_1", status: "paid", currency: "eur" }])).toEqual({
      intentId: "pay_1",
      status: "succeeded",
    });
    expect(await confirm([{ id: "pay_2", status: "pending", currency: "eur" }])).toEqual({
      intentId: "ch_h1",
      status: "requires_action",
    });
    expect(
      await confirm([
        {
          id: "pay_3",
          status: "open",
          substatus: "failed",
          currency: "eur",
          decline_code: "insufficient_funds",
          failure_message: "Insufficient funds",
        },
      ]),
    ).toEqual({
      intentId: "ch_h1",
      status: "failed",
      failureReason: "insufficient_funds",
      // the page takes another card
      nextAction: "https://whop.com/checkout/plan_h1/",
    });
    expect(await confirm([])).toEqual({
      intentId: "ch_h1",
      status: "requires_action",
      nextAction: "https://whop.com/checkout/plan_h1/",
    });
  });

  it("refunds a paid payment in its own currency, under the idempotency key", async () => {
    const http = new FakeWhop()
      .on("GET /payments/pay_1", { id: "pay_1", status: "paid", currency: "eur" })
      .on("POST /payments/pay_1/refund", { id: "pay_1" });
    const p = new WhopPaymentProvider(client(http));
    expect(await p.refund("pay_1", 12050, "refund:b1")).toEqual({
      refundId: "pay_1",
      status: "succeeded",
    });
    const r = http.sent("POST /payments/pay_1/refund")[0]!;
    expect(r.body).toEqual({ partial_amount: 120.5 });
    expect(r.headers!["idempotency-key"]).toBe("refund:b1");
    expect(await p.refund("ch_unpaid", 100, "k")).toMatchObject({ status: "failed" });
  });

  it("tells a refusal from silence", async () => {
    const http = new FakeWhop().fail("POST /checkout_configurations", 400, "price too low");
    const p = new WhopPaymentProvider(client(http));
    expect(await p.createIntent(req)).toEqual({
      intentId: "",
      status: "failed",
      failureReason: "price too low",
    });
    for (const status of [409, 429, 500, 503]) {
      http.fail("POST /checkout_configurations", status, "busy");
      await expect(p.createIntent(req)).rejects.toThrow("busy");
    }
    http.on("GET /payments/pay_1", { id: "pay_1", status: "paid", currency: "eur" });
    http.fail("POST /payments/pay_1/refund", 400, "partial_amount is not a number");
    expect(await p.refund("pay_1", 12050, "k")).toEqual({
      refundId: "",
      status: "failed",
      reason: "partial_amount is not a number",
    });
    http.fail("POST /payments/pay_1/refund", 502, "bad gateway");
    await expect(p.refund("pay_1", 12050, "k")).rejects.toThrow("bad gateway");
    expect(http.requests.every((r) => r.timeoutMs === 25_000)).toBe(true);
  });
});

describe("selectMoneyProviders", () => {
  it("prefers Whop, then Stripe; production never gets the fakes", () => {
    const whop = selectMoneyProviders({
      whopKey: whopKeyFrom("k"),
      stripeKey: null,
      allowFakes: false,
    });
    expect([whop.processor, whop.billing.kind, whop.payments.kind]).toEqual([
      "whop",
      "whop",
      "whop",
    ]);
    expect(whop.payouts.kind).toBe("unconfigured");
    const none = selectMoneyProviders({ whopKey: null, stripeKey: null, allowFakes: false });
    expect([none.billing.kind, none.payments.kind, none.payouts.kind]).toEqual([
      "unconfigured",
      "unconfigured",
      "unconfigured",
    ]);
    const dev = selectMoneyProviders({ whopKey: null, stripeKey: null, allowFakes: true });
    expect(dev.billing).toBeInstanceOf(FakeBillingProvider);
    expect(dev.payments).toBeInstanceOf(FakePaymentProvider);
  });

  it("reads the Whop key from a Secrets Store binding or a plain variable", async () => {
    expect(whopKeyFrom(undefined)).toBeNull();
    expect(whopKeyFrom("")).toBeNull();
    expect(await whopKeyFrom("plain")!()).toBe("plain");
    expect(await whopKeyFrom({ get: () => Promise.resolve("from-store") })!()).toBe("from-store");
  });

  it("declines a guest payment instead of pretending it succeeded when nothing is configured", async () => {
    const none = selectMoneyProviders({ whopKey: null, stripeKey: null, allowFakes: false });
    const intent = await none.payments.createIntent({
      amountMinor: 100,
      currency: "EUR",
      paymentMethodToken: "tok_visa",
      capture: "automatic",
      description: "d",
      idempotencyKey: "k",
      metadata: {},
    });
    expect(intent.status).toBe("failed");
    const payout = await none.payouts.createTransfer({
      payoutId: "po1",
      ownerId: "o",
      destinationRef: "acct",
      amountMinor: 100,
      currency: "EUR",
      description: "d",
      idempotencyKey: "k",
    });
    expect(payout.state).toBe("failed");
  });
});
