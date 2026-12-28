import { describe, expect, it } from "vitest";
import { cardRefusal } from "./payment-port.js";

// the codes: https://docs.stripe.com/declines/codes
describe("why a card was refused (spec 10 §10.4d)", () => {
  it.each([
    ["insufficient_funds", "funds"],
    ["withdrawal_count_limit_exceeded", "funds"],
    ["expired_card", "expired"],
    ["invalid_expiry_year", "expired"],
    ["incorrect_cvc", "details"],
    ["invalid_number", "details"],
    ["authentication_required", "check"],
    ["The provided PaymentMethod has failed authentication.", "check"],
    ["issuer_not_available", "later"],
    ["processing_error", "later"],
    ["generic_decline", "other"],
    ["card_declined", "other"],
    ["online payment is not available", "other"],
  ])("%s is %s", (reason, kind) => {
    expect(cardRefusal(reason)).toBe(kind);
  });

  it("never tells whoever holds a lost or stolen card, or a fraudster, that we know", () => {
    for (const code of ["lost_card", "stolen_card", "pickup_card", "fraudulent"])
      expect(cardRefusal(code)).toBe("other");
  });
});
