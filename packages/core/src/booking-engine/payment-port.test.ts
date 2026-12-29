import { describe, expect, it } from "vitest";
import { cardRefusal, FakePaymentProvider } from "./payment-port.js";

// the codes: https://docs.stripe.com/declines/codes, and PaymentDeclineCodes of Whop's API
describe("why a card was refused (spec 10 §10.4)", () => {
  it.each([
    ["insufficient_funds", "funds"],
    ["withdrawal_count_limit_exceeded", "funds"],
    ["card_velocity_exceeded", "funds"],
    ["expired_card", "expired"],
    ["invalid_expiry_year", "expired"],
    ["incorrect_cvc", "details"],
    ["invalid_number", "details"],
    ["invalid_card_number", "details"],
    ["authentication_required", "check"],
    ["three_d_secure_failed", "check"],
    ["The provided PaymentMethod has failed authentication.", "check"],
    ["issuer_not_available", "later"],
    ["issuer_unavailable", "later"],
    ["processing_error", "later"],
    ["generic_decline", "other"],
    ["card_declined", "other"],
    ["online payment is not available", "other"],
  ])("%s is %s", (reason, kind) => {
    expect(cardRefusal(reason)).toBe(kind);
  });

  it("never tells whoever holds a lost or stolen card, or a fraudster, that we know", () => {
    for (const code of [
      "lost_card",
      "stolen_card",
      "pickup_card",
      "fraudulent",
      "suspected_fraud",
      "three_d_secure_reported_lost_or_stolen",
    ])
      expect(cardRefusal(code)).toBe("other");
  });
});

describe("the provider of the tests loses answers the way a real one does", () => {
  const req = {
    amountMinor: 5_000,
    currency: "EUR",
    paymentMethodToken: "tok_visa",
    capture: "manual" as const,
    description: "Deposit",
    idempotencyKey: "attempt:a1",
    metadata: { attempt_id: "a1" },
  };

  it("does the work and says nothing; asked again with the same key it is the same payment", async () => {
    const p = new FakePaymentProvider();
    p.loseAnswers = 1;
    await expect(p.createIntent(req)).rejects.toThrow("no answer");
    const again = await p.createIntent(req);
    expect(again).toMatchObject({ status: "requires_capture" });
    expect(p.intents.size).toBe(1);
    expect(await p.find("a1")).toEqual(again);
    p.unreachable = 1;
    await expect(p.createIntent({ ...req, idempotencyKey: "k2" })).rejects.toThrow("reached");
    expect(p.intents.size).toBe(1);
  });

  it("takes a part of what is held once, and lets go of it once", async () => {
    const p = new FakePaymentProvider();
    const { intentId } = await p.createIntent(req);
    await p.capture(intentId, 1_200);
    await p.capture(intentId, 1_200);
    expect(p.captures).toEqual([{ intentId, amountMinor: 1_200 }]);
    expect(await p.release(intentId)).toEqual({ released: false, reason: "succeeded" });
    const other = await p.createIntent({ ...req, idempotencyKey: "k3" });
    expect(await p.release(other.intentId)).toEqual({ released: true });
    expect(await p.release(other.intentId)).toEqual({ released: true });
    expect((await p.read(other.intentId)).status).toBe("failed");
  });

  it("knows what the sample company holds, after a restart as well, and nothing else it never saw", async () => {
    const p = new FakePaymentProvider();
    expect(await p.release("sample:one")).toEqual({ released: true });
    expect(await p.release("sample:one")).toEqual({ released: true });
    expect(await p.capture("sample:two", 1_200)).toMatchObject({ status: "succeeded" });
    expect(p.captures).toEqual([{ intentId: "sample:two", amountMinor: 1_200 }]);
    expect((await p.release("sample:two")).released).toBe(false);
    expect((await p.release("pi_other")).released).toBe(false);
  });
});
