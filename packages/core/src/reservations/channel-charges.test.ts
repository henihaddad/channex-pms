import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { BookingServiceLine, BookingTaxLine } from "../connectivity/port.js";
import { channelCharges, priceMakeup } from "./channel-charges.js";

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

describe("how a channel's total is put together", () => {
  const service = (name: string, amount: number, isInclusive = false): BookingServiceLine => ({
    name,
    amount,
    isInclusive,
  });
  const makeup = (
    totalMinor: number,
    nightsMinor: number,
    reported: { services?: BookingServiceLine[]; taxes?: BookingTaxLine[] } = {},
  ) => priceMakeup({ totalMinor, nightsMinor }, reported);

  it("adds what was booked with the nights (the documented 200 + 20 breakfast)", () => {
    const m = makeup(22000, 20000, { services: [service("Breakfast", 2000)] });
    expect(m.services).toEqual([{ name: "Breakfast", amountMinor: 2000 }]);
    expect(m.otherMinor).toBe(0);
  });

  it("does not add a tax that is in the price (the documented 153.00 with 7.29 of VAT inside)", () => {
    expect(
      makeup(15300, 15300, { taxes: [tax("VAT (5%)", 729, { isInclusive: true, type: "tax" })] }),
    ).toMatchObject({
      taxes: [],
      within: [{ name: "VAT (5%)", amountMinor: 729 }],
      otherMinor: 0,
    });
  });

  it("tells a tax the guest still owes here from one the total holds", () => {
    const taxes = [tax("City tax", 400, { type: "city_tax" })];
    expect(makeup(10000, 10000, { taxes })).toMatchObject({
      taxes: [],
      beside: [{ name: "City tax", amountMinor: 400 }],
    });
    expect(makeup(10400, 10000, { taxes })).toMatchObject({
      taxes: [{ name: "City tax", amountMinor: 400 }],
      beside: [],
      otherMinor: 0,
    });
  });

  it("puts a tax the channel keeps and one it pays itself apart", () => {
    const m = makeup(20000, 20000, {
      taxes: [
        tax("Sales tax", 900, { isInclusive: true, withheldByOta: true }),
        tax("City tax", 2304, { withheldByOta: true }),
      ],
    });
    expect(m.kept).toEqual([{ name: "Sales tax", amountMinor: 900 }]);
    expect(m.paidThere).toEqual([{ name: "City tax", amountMinor: 2304 }]);
  });

  it("says what the price holds without asking for it, and adds lines of one name up", () => {
    const m = makeup(35000, 20000, {
      services: [service("Breakfast", 0), service("Sauna", 1500, true), service("Bed", 5000)],
      taxes: [
        tax("Cleaning fee", 5000, { type: "fee" }),
        tax("Cleaning fee", 5000, { type: "fee" }),
        tax("Linen", 800, { type: "fee", isInclusive: true }),
      ],
    });
    expect(m.services).toEqual([
      { name: "Bed", amountMinor: 5000 },
      { name: "Cleaning fee", amountMinor: 10000 },
    ]);
    expect(m.within).toEqual([
      { name: "Breakfast", amountMinor: 0 },
      { name: "Sauna", amountMinor: 1500 },
      { name: "Linen", amountMinor: 800 },
    ]);
    expect(m.otherMinor).toBe(0);
  });

  it("always explains the whole total, and names every line once", () => {
    const amount = fc.integer({ min: 0, max: 50_000 });
    const sum = (xs: Array<{ amountMinor: number }>) => xs.reduce((a, x) => a + x.amountMinor, 0);
    fc.assert(
      fc.property(
        amount,
        amount,
        fc.array(fc.tuple(amount, fc.boolean()), { maxLength: 4 }),
        fc.array(fc.tuple(amount, fc.boolean(), fc.boolean()), { maxLength: 4 }),
        (totalMinor, nightsMinor, services, taxes) => {
          const m = makeup(totalMinor, nightsMinor, {
            services: services.map(([a, inside], i) => service(`s${String(i)}`, a, inside)),
            taxes: taxes.map(([a, isInclusive, withheldByOta], i) =>
              tax(`t${String(i)}`, a, { isInclusive, withheldByOta }),
            ),
          });
          expect(nightsMinor + sum(m.services) + sum(m.taxes) + m.otherMinor).toBe(totalMinor);
          const names = [m.services, m.taxes, m.within, m.beside, m.kept, m.paidThere]
            .flat()
            .map((x) => x.name);
          expect(new Set(names).size).toBe(names.length);
        },
      ),
    );
  });
});
