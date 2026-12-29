import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { maskCardNumbers } from "./card-number.js";

describe("a card number somebody typed", () => {
  it.each([
    ["my card is 4111 1111 1111 1111, thanks", "my card is **** 1111, thanks"],
    ["5555-5555-5555-4444", "**** 4444"],
    ["amex 3782 822463 10005 exp 11/27", "amex **** 0005 exp 11/27"],
    ["4111 1111 1111 1111 11/27 123", "**** 1111 11/27 123"],
    ["room 2 4111-1111-1111-1111", "room 2 **** 1111"],
    ["two: 4242424242424242 and 4111111111111111", "two: **** 4242 and **** 1111"],
  ])("is masked: %s", (text, masked) => {
    expect(maskCardNumbers(text)).toBe(masked);
  });

  it.each([
    "call me on +49 170 1234567 or 0049 1520 1234567",
    "booking 4123456789012345", // no check digit
    "code 94111111111111111 of the airline", // a longer number with a card's digits inside
    "2026-11-14 to 2026-11-17, 2 adults",
    "716305c4-561a-4561-a187-7f5b8aeb5920",
    "",
  ])("and nothing else is: %s", (text) => {
    expect(maskCardNumbers(text)).toBe(text);
  });

  it("never lets a valid number through, however it is grouped", () => {
    const sixteen = fc.constantFrom("4", "51", "55", "22", "35").chain((start) =>
      fc
        .array(fc.integer({ min: 0, max: 9 }), {
          minLength: 15 - start.length,
          maxLength: 15 - start.length,
        })
        .map((rest) => withCheckDigit(start + rest.join(""))),
    );
    // a digit on its own before it would be read as the first of the number
    const gaps = fc.array(fc.constantFrom("", " ", "-"), { minLength: 15, maxLength: 15 });
    fc.assert(
      fc.property(sixteen, gaps, (card, between) => {
        const typed = [...card].map((d, i) => d + (between[i] ?? "")).join("");
        expect(maskCardNumbers(`x ${typed} y`)).toBe(`x **** ${card.slice(-4)} y`);
      }),
    );
  });
});

function withCheckDigit(fifteen: string): string {
  for (let d = 0; d < 10; d++) {
    const card = `${fifteen}${String(d)}`;
    const sum = [...card].reverse().reduce((a, c, i) => {
      const n = Number(c) * (i % 2 === 1 ? 2 : 1);
      return a + (n > 9 ? n - 9 : n);
    }, 0);
    if (sum % 10 === 0) return card;
  }
  throw new Error("no check digit");
}
