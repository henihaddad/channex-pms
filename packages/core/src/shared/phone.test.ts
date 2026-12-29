import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { callingCode, onlyCallingCode, phoneDigits, phoneText } from "./phone.js";

const COUNTRIES = [
  "PT",
  "FR",
  "MA",
  "DZ",
  "TN",
  "GB",
  "DE",
  "ES",
  "BR",
  "US",
  "MX",
  "AE",
  "IT",
  "CI",
];

describe("a telephone number for a chat", () => {
  it("is digits with the country's code, however it was typed", () => {
    for (const typed of [
      "+351 912 345 678",
      "00351912345678",
      "+351 (0) 912-345-678",
      "\u2066+351 912 345 678\u2069",
      " +351.912.345.678 ",
    ])
      expect(phoneDigits(typed)).toBe("351912345678");
  });

  it("leaves out the zero that is only dialled at home, and keeps the one that is not", () => {
    expect(phoneDigits("+33 06 12 34 56 78")).toBe("33612345678");
    expect(phoneDigits("+44 07700 900123")).toBe("447700900123");
    expect(phoneDigits("+39 06 6982 1234")).toBe("390669821234");
    expect(phoneDigits("+225 07 01 02 03 04")).toBe("2250701020304");
  });

  it("is refused where nobody could be reached", () => {
    for (const typed of [
      "912 345 678",
      "",
      "+",
      "+351",
      "+351 12",
      "+999 123 456 789",
      "+1 call me",
      `+351${"9".repeat(13)}`,
    ])
      expect(phoneDigits(typed), typed).toBeNull();
    expect(["", "+351 ", "+", "+1"].every(onlyCallingCode)).toBe(true);
    expect(["+351 9", "912"].some(onlyCallingCode)).toBe(false);
  });

  it("knows the country's code, and no code begins with another", () => {
    expect([callingCode("PT"), callingCode("tn"), callingCode("ZZ")]).toEqual(["351", "216", null]);
    const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
    const codes = letters.flatMap((a) =>
      letters.map((b) => callingCode(a + b)).filter((c) => c !== null),
    );
    const all = [...new Set(codes)];
    expect(all.length).toBeGreaterThan(190);
    for (const a of all) expect(all.filter((b) => b !== a && b.startsWith(a))).toEqual([]);
  });

  it("reads back what it writes", () => {
    expect(phoneText("351912345678")).toBe("+351 912 345 678");
    expect(phoneText("14155552671")).toBe("+1 415 555 2671");
    fc.assert(
      fc.property(
        fc.constantFrom(...COUNTRIES),
        fc.stringMatching(/^[1-9]\d{5,10}$/),
        (country, number) => {
          const digits = `${callingCode(country)!}${number}`;
          expect(phoneDigits(phoneText(digits))).toBe(digits);
          expect(phoneDigits(`00${digits}`)).toBe(digits);
        },
      ),
    );
  });
});
