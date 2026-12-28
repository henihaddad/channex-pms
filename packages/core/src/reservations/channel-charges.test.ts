import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { BookingTaxLine } from "../connectivity/port.js";
import { channelCharges } from "./channel-charges.js";

const none = {
  extrasMinor: 0,
  cleaningMinor: 0,
  taxOnTopMinor: 0,
  taxInPriceMinor: 0,
  withheldMinor: 0,
  channelPaysMinor: 0,
};
const tax = (name: string, amount: number, over: Partial<BookingTaxLine> = {}): BookingTaxLine => ({
  name,
  amount,
  isInclusive: false,
  ...over,
});

describe("what a channel reports beside the price of the nights", () => {
  it("is nothing when nothing is reported", () => {
    expect(channelCharges(null)).toEqual(none);
    expect(channelCharges({})).toEqual(none);
    expect(channelCharges({ services: [], taxes: [] })).toEqual(none);
  });

  it("tells our extras from a tax, and a tax we pay from one the channel pays", () => {
    // docs: Bookings Collection, the examples of Taxes and Collected Taxes
    expect(
      channelCharges({
        services: [
          { name: "Parking", amount: 1_500, isInclusive: false, type: "Parking" },
          { name: "Cleaning fee", amount: 5_000, isInclusive: false },
        ],
        taxes: [
          tax("VAT (5%)", 729, { isInclusive: true, type: "tax" }),
          tax("City tax", 400, { type: "city_tax" }),
          tax("Additional Guest Fee", 2_957, { type: "fee" }),
          tax("CITY_TAX (Withheld Tax) (7.20%)", 2_304, { withheldByOta: true, type: "City Tax" }),
          tax("Withholding tax", 900, { withheldByOta: true, isInclusive: true }),
        ],
      }),
    ).toEqual({
      extrasMinor: 9_457,
      cleaningMinor: 5_000,
      taxOnTopMinor: 400,
      taxInPriceMinor: 729,
      withheldMinor: 900,
      channelPaysMinor: 2_304,
    });
  });

  it("finds the cleaning wherever a channel puts it, unless the price of the nights holds it", () => {
    const cleaning = (isInclusive: boolean) =>
      channelCharges({ taxes: [tax("CLEANING_FEE", 4_000, { type: "fee", isInclusive })] })
        .cleaningMinor;
    expect(cleaning(false)).toBe(4_000);
    expect(cleaning(true)).toBe(0);
    // reported without a type, as some channels do
    expect(channelCharges({ taxes: [tax("Cleaning fee", 3_000)] }).cleaningMinor).toBe(3_000);
  });

  it("puts every tax in one place, and none in two", () => {
    const line = fc.record({
      name: fc.constantFrom("VAT", "City tax", "Service charge"),
      amount: fc.integer({ min: 0, max: 1_000_000 }),
      isInclusive: fc.boolean(),
      withheldByOta: fc.boolean(),
      type: fc.constantFrom("tax", "city_tax"),
    });
    fc.assert(
      fc.property(fc.array(line, { maxLength: 8 }), (taxes) => {
        const c = channelCharges({ taxes });
        expect(c.taxOnTopMinor + c.taxInPriceMinor + c.withheldMinor + c.channelPaysMinor).toBe(
          taxes.reduce((a, t) => a + t.amount, 0),
        );
        expect(c.extrasMinor).toBe(0);
      }),
    );
  });
});
