import { describe, expect, it } from "vitest";
import { cardName } from "./card-name.js";

describe("the name of a card", () => {
  it("writes networks as they write themselves", () => {
    expect(cardName("visa", "**** 4242")).toBe("Visa •••• 4242");
    expect(cardName("amex", "**** 0005")).toBe("American Express •••• 0005");
    expect(cardName("MC", null)).toBe("Mastercard");
    expect(cardName("VI", "411111******1111")).toBe("Visa 411111••••••1111");
  });
  it("keeps a network it does not know, and always says something", () => {
    expect(cardName("elo", "**** 1")).toBe("Elo •••• 1");
    expect(cardName(null, "**** 7")).toBe("•••• 7");
    expect(cardName("", "")).toBe("Card");
  });
});
