import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BookingServiceLine, BookingTaxLine } from "../connectivity/port.js";
import { keptMinor, priceMakeup } from "./price-makeup.js";

const service = (name: string, amount: number, isInclusive = false): BookingServiceLine => ({
  name,
  amount,
  isInclusive,
});
const tax = (name: string, amount: number, isInclusive: boolean, withheldByOta = false) =>
  ({ name, amount, isInclusive, withheldByOta }) satisfies BookingTaxLine;
const total = (xs: Array<{ amountMinor: number }>) => xs.reduce((a, x) => a + x.amountMinor, 0);

describe("how a channel's total is put together", () => {
  it("adds what was booked with the nights (the documented 200 + 20 breakfast)", () => {
    const m = priceMakeup({
      totalMinor: 22000,
      nightsMinor: 20000,
      services: [service("Breakfast", 2000)],
      taxes: [],
    });
    expect(m.services).toEqual([{ name: "Breakfast", amountMinor: 2000 }]);
    expect(m.otherMinor).toBe(0);
  });

  it("does not add a tax that is in the price (the documented 153.00 with 7.29 of VAT inside)", () => {
    const m = priceMakeup({
      totalMinor: 15300,
      nightsMinor: 15300,
      services: [],
      taxes: [tax("VAT (5%)", 729, true)],
    });
    expect(m).toMatchObject({ taxes: [], within: [{ amountMinor: 729 }], otherMinor: 0 });
  });

  it("tells a tax the guest still owes here from one the total holds", () => {
    const city = [tax("City tax", 400, false)];
    const price = { nightsMinor: 10000, services: [], taxes: city };
    expect(priceMakeup({ ...price, totalMinor: 10000 })).toMatchObject({
      taxes: [],
      beside: [{ name: "City tax", amountMinor: 400 }],
    });
    expect(priceMakeup({ ...price, totalMinor: 10400 })).toMatchObject({
      taxes: [{ name: "City tax", amountMinor: 400 }],
      beside: [],
      otherMinor: 0,
    });
  });

  it("takes a withheld tax off our money only when it is in our price", () => {
    const taxes = [tax("Sales tax", 900, true, true), tax("City tax", 2304, false, true)];
    const m = priceMakeup({ totalMinor: 20000, nightsMinor: 20000, services: [], taxes });
    expect(m.kept).toEqual([{ name: "Sales tax", amountMinor: 900 }]);
    expect(m.keptBeside).toEqual([{ name: "City tax", amountMinor: 2304 }]);
    expect(keptMinor(taxes)).toBe(900);
  });

  it("always explains the whole total", () => {
    const amount = fc.integer({ min: 0, max: 50_000 });
    fc.assert(
      fc.property(
        amount,
        amount,
        fc.array(fc.tuple(amount, fc.boolean()), { maxLength: 4 }),
        fc.array(fc.tuple(amount, fc.boolean(), fc.boolean()), { maxLength: 4 }),
        (totalMinor, nightsMinor, services, taxes) => {
          const m = priceMakeup({
            totalMinor,
            nightsMinor,
            services: services.map(([a, inside], i) => service(`s${String(i)}`, a, inside)),
            taxes: taxes.map(([a, inside, held], i) => tax(`t${String(i)}`, a, inside, held)),
          });
          expect(nightsMinor + total(m.services) + total(m.taxes) + m.otherMinor).toBe(totalMinor);
        },
      ),
    );
  });
});
