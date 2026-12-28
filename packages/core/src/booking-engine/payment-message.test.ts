import { describe, expect, it } from "vitest";
import { GUEST_LANGUAGES, guestMoney } from "../messaging/guest-words.js";
import {
  chargeNoticeMessage,
  depositBackMessage,
  depositMessage,
  payNowMessage,
  receiptMessage,
} from "./payment-message.js";

const stay = {
  language: "en",
  firstName: "Ada",
  place: "Harbour Loft",
  arrivalDate: "2027-06-04",
  departureDate: "2027-06-11",
  amountMinor: 31_250,
  currency: "EUR",
  link: "https://pms.example/guest?token=abc&to=pay",
};

describe("what a guest reads about money (spec 10 §10.4d)", () => {
  it("asks plainly the first time: how much, for what, where", () => {
    expect(payNowMessage({ ...stay, since: null })).toBe(
      "Hi Ada,\n\n" +
        "This is about your stay at Harbour Loft from Friday 4 June to Friday 11 June. €312.50 is due now.\n\n" +
        "You can pay here, it takes a minute:\nhttps://pms.example/guest?token=abc&to=pay",
    );
  });

  it("does not call it due when somebody asks before the day that was agreed", () => {
    const m = payNowMessage({ ...stay, since: null, early: true });
    expect(m).toContain("There is €312.50 left to pay.");
    expect(m).not.toContain("due");
  });

  it("says since when, the next time, and that messages can cross", () => {
    const m = payNowMessage({ ...stay, since: "2027-05-05" });
    expect(m).toContain("€312.50 has been due since Wednesday 5 May and has not reached us yet.");
    expect(m).toContain("If you have paid in the meantime");
  });

  it("names the card the bank refused", () => {
    expect(
      payNowMessage({ ...stay, since: "2027-05-05", refusedCard: "visa •••• 4242" }),
    ).toContain("Your bank did not accept the payment of €312.50 from your card visa •••• 4242.");
  });

  it("tells the guest before their card is charged", () => {
    const m = chargeNoticeMessage({ ...stay, on: "2027-05-05", card: "visa •••• 4242" });
    expect(m).toContain(
      "On Wednesday 5 May we will take €312.50 from your card visa •••• 4242, as agreed when you booked. You do not have to do anything.",
    );
    // a sentence that begins with the day still begins with a capital
    expect(
      chargeNoticeMessage({ ...stay, language: "it", on: "2027-05-05", card: "visa •••• 4242" }),
    ).toContain("Mercoledì 5 maggio addebiteremo");
  });

  it("says whether a deposit is blocked or taken, and when it is given back", () => {
    const m = (how: "hold" | "charge", returnDaysAfter: number) =>
      depositMessage({ ...stay, how, returnDaysAfter });
    expect(m("hold", 2)).toContain(
      "a deposit of €312.50 against damage. The amount is only blocked on your card, not taken. You get it back 2 days after you leave.",
    );
    expect(m("charge", 1)).toContain(
      "The amount is taken from your card and given back. You get it back the day after you leave.",
    );
    expect(m("hold", 0)).toContain("You get it back on the day you leave.");
  });

  it("thanks for a payment the guest did not make by hand, and says when a deposit is back", () => {
    expect(receiptMessage({ ...stay, card: "visa •••• 4242" })).toContain(
      "We have received €312.50 from your card visa •••• 4242. Thank you.",
    );
    const { link: _link, ...rest } = stay;
    expect(depositBackMessage({ ...rest, how: "hold" })).toContain(
      "The €312.50 we blocked on your card as a deposit is available again.",
    );
    expect(depositBackMessage({ ...rest, how: "charge" })).toContain(
      "Your deposit of €312.50 is on its way back to your card.",
    );
    for (const language of GUEST_LANGUAGES)
      for (const how of ["hold", "charge"] as const) {
        const m = depositBackMessage({ ...rest, language, how });
        expect(m).toContain("Harbour Loft");
        expect(m).toContain(guestMoney(language, stay.amountMinor, stay.currency));
        expect(m).not.toMatch(/\b(undefined|null|NaN)\b|\{|\}| {2}/);
      }
  });

  it("has every sentence in every language, with the link and the place in each", () => {
    for (const language of GUEST_LANGUAGES) {
      const all = [
        payNowMessage({ ...stay, language, since: null }),
        payNowMessage({ ...stay, language, since: null, early: true }),
        payNowMessage({ ...stay, language, since: "2027-05-05" }),
        payNowMessage({ ...stay, language, since: null, refusedCard: "visa •••• 4242" }),
        chargeNoticeMessage({ ...stay, language, on: "2027-05-05", card: "visa •••• 4242" }),
        ...[0, 1, 2, 5, 14].map((returnDaysAfter) =>
          depositMessage({ ...stay, language, how: "hold", returnDaysAfter }),
        ),
        receiptMessage({ ...stay, language, card: "visa •••• 4242" }),
      ];
      expect(new Set(all).size).toBe(all.length);
      for (const m of all) {
        expect(m).toContain(stay.link);
        expect(m).toContain("Harbour Loft");
        expect(m).toContain(guestMoney(language, stay.amountMinor, stay.currency));
        expect(m).not.toMatch(/\b(undefined|null|NaN)\b|\{|\}| {2}/);
      }
    }
  });

  it("writes money with the decimals its currency has", () => {
    const plain = (s: string) => s.replace(/[\u00a0\u202f\u200f\u200e]/g, " ").trim();
    expect(guestMoney("en", 45_900, "TND")).toMatch(/^TND.45\.900$/);
    expect(plain(guestMoney("fr", 131_250, "EUR"))).toBe("1 312,50 €");
    expect(guestMoney("en", 1_312, "JPY")).toBe("JP¥1,312");
    expect(guestMoney("en", 30_000, "EUR")).toBe("€300");
  });
});
