import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_PRICING, type PricingDiscounts } from "../pricing/defaults.js";
import {
  chargeFees,
  CITY_TAX,
  earnedDiscount,
  FEE_KINDS,
  FEE_UNITS,
  nightsForTotal,
  parseStayFees,
  priceStay,
  shareOf,
  stayCharges,
  type StayFee,
  type StayPriceInput,
} from "./stay-price.js";
import type { TaxRules } from "./types.js";

const fee = (o: Partial<StayFee> & Pick<StayFee, "id" | "kind">): StayFee => ({
  name: null,
  amountMinor: 5_000,
  per: "stay",
  includedGuests: null,
  minNights: null,
  maxNights: null,
  ...o,
});
const NO_TAX: TaxRules = { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null };
const discounts = (o: Partial<PricingDiscounts>): PricingDiscounts => ({
  ...DEFAULT_PRICING.discounts,
  ...o,
});
const base: StayPriceInput = {
  currency: "EUR",
  roomMinor: 40_000,
  nights: 4,
  party: { adults: 2, children: 0, pets: 0 },
  arrivalDate: "2026-07-10",
  bookedOn: "2026-06-01",
  fees: [],
  discounts: null,
  extras: [],
  taxes: NO_TAX,
};

describe("fees (BE-12)", () => {
  it("charges cleaning once, a pet fee per pet and an extra-guest fee per guest above the number included", () => {
    const fees = [
      fee({ id: "c", kind: "cleaning", amountMinor: 6_000 }),
      fee({ id: "p", kind: "pet", amountMinor: 1_500, per: "stay" }),
      fee({ id: "g", kind: "extra_guest", amountMinor: 1_000, per: "night", includedGuests: 2 }),
    ];
    expect(
      chargeFees(fees, { adults: 3, children: 1, pets: 2 }, 5).map((f) => [
        f.id,
        f.quantity,
        f.amountMinor,
      ]),
    ).toEqual([
      ["c", 1, 6_000],
      ["p", 2, 3_000],
      ["g", 10, 10_000],
    ]);
    // no pets, nobody above the number included: only the cleaning is left
    expect(chargeFees(fees, { adults: 2, children: 0, pets: 0 }, 5).map((f) => f.id)).toEqual([
      "c",
    ]);
  });

  it("charges a short stay its own cleaning fee: two fees with night limits, never both", () => {
    const fees = [
      fee({ id: "short", kind: "cleaning", amountMinor: 4_000, maxNights: 3 }),
      fee({ id: "long", kind: "cleaning", amountMinor: 7_000, minNights: 4 }),
    ];
    const party = { adults: 2, children: 0, pets: 0 };
    expect(chargeFees(fees, party, 3).map((f) => f.id)).toEqual(["short"]);
    expect(chargeFees(fees, party, 4).map((f) => f.id)).toEqual(["long"]);
  });

  it("leaves out a fee the host took off", () => {
    const fees = [
      fee({ id: "c", kind: "cleaning" }),
      fee({ id: "l", kind: "linen", per: "guest" }),
    ];
    const party = { adults: 2, children: 0, pets: 0 };
    expect(chargeFees(fees, party, 2, ["c"]).map((f) => f.id)).toEqual(["l"]);
  });

  it("reads stored fees defensively: what is not a fee is dropped, never guessed", () => {
    expect(parseStayFees(null)).toEqual([]);
    expect(parseStayFees("50")).toEqual([]);
    expect(
      parseStayFees([
        { id: "a", kind: "cleaning", amountMinor: 5_000 },
        { id: "a", kind: "pet", amountMinor: 1_000 }, // the same id twice
        { id: "b", kind: "cleaning", amountMinor: -1 },
        { id: "c", kind: "cleaning", amountMinor: 12.5 },
        { id: "d", kind: "resort", amountMinor: 100 },
        { id: "e", kind: "other", amountMinor: 100 }, // nobody would know what it is for
        { id: "f", kind: "cleaning", amountMinor: 100, minNights: 5, maxNights: 2 },
        { id: "g", kind: "extra_guest", amountMinor: 1_000, per: "guest" },
        { id: "h", kind: "other", name: "  Boat mooring ", amountMinor: 900, per: "night" },
      ]),
    ).toEqual([
      fee({ id: "a", kind: "cleaning" }),
      fee({ id: "g", kind: "extra_guest", amountMinor: 1_000, per: "night", includedGuests: 2 }),
      fee({ id: "h", kind: "other", name: "Boat mooring", amountMinor: 900, per: "night" }),
    ]);
  });
});

describe("one discount per stay, the largest (BE-13)", () => {
  const all = discounts({
    weeklyBps: 1_000,
    monthlyBps: 2_500,
    earlyBirdBps: 1_500,
    earlyBirdDays: 60,
    lastMinuteBps: 2_000,
    lastMinuteDays: 3,
  });

  it.each([
    [2, 30, null],
    [7, 30, { kind: "weekly", bps: 1_000 }],
    [7, 60, { kind: "early_bird", bps: 1_500 }],
    [28, 90, { kind: "monthly", bps: 2_500 }],
    [2, 3, { kind: "last_minute", bps: 2_000 }],
    [2, 4, null],
    [2, -1, null], // written down after the guest arrived: not a last-minute sale
  ] as const)("%i nights booked %i days ahead", (nights, lead, expected) => {
    expect(earnedDiscount(all, nights, lead)).toEqual(expected);
  });

  it("takes the larger of the stay's discount and the guest's code, and says when the code lost", () => {
    const week = { ...base, nights: 7, roomMinor: 70_000, discounts: all };
    const better = priceStay({
      ...week,
      code: { code: "SPRING20", amountMinor: 14_000, bps: 2_000 },
    });
    expect(better.discount).toEqual({
      kind: "code",
      bps: 2_000,
      code: "SPRING20",
      amountMinor: 14_000,
    });
    expect(better.codeBeaten).toBe(false);
    const worse = priceStay({ ...week, code: { code: "FIVE", amountMinor: 3_500, bps: 500 } });
    expect(worse.discount).toMatchObject({ kind: "weekly", amountMinor: 7_000 });
    expect(worse.codeBeaten).toBe(true);
    // a tie keeps the code: a single-use one is not spent for nothing
    const tie = priceStay({ ...week, code: { code: "TEN", amountMinor: 7_000, bps: 1_000 } });
    expect(tie.discount?.kind).toBe("weekly");
    expect(tie.codeBeaten).toBe(true);
  });
});

describe("the whole price (BE-1)", () => {
  const extras = [
    { extra: { id: "b", name: "Breakfast", priceMinor: 800, per: "night" as const }, quantity: 1 },
  ];
  const fees = [fee({ id: "c", kind: "cleaning", amountMinor: 6_000 })];

  it("adds VAT on the nights, fees and extras, and the city tax per adult and night up to its cap", () => {
    const p = priceStay({
      ...base,
      nights: 9,
      roomMinor: 90_000,
      party: { adults: 2, children: 1, pets: 0 },
      fees,
      extras,
      taxes: { vatBps: 600, cityTaxPerPersonNightMinor: 400, cityTaxMaxNights: 7 },
    });
    expect(p.extrasMinor).toBe(7_200);
    expect(p.vatMinor).toBe(6_192); // 6 % of 103 200
    expect(p.cityTaxMinor).toBe(2 * 7 * 400);
    expect(p.totalMinor).toBe(90_000 + 6_000 + 7_200 + 6_192 + 5_600);
  });

  it("shows VAT that is already in the price without adding it", () => {
    const p = priceStay({ ...base, fees, taxes: { ...NO_TAX, vatBps: 600, vatIncluded: true } });
    expect(p.totalMinor).toBe(46_000);
    expect(p.vatMinor).toBe(2_604); // 46 000 × 6 / 106
    expect(p.chargesMinor).toBe(6_000);
  });

  const feeArb: fc.Arbitrary<StayFee> = fc.record({
    id: fc.uuid(),
    kind: fc.constantFrom(...FEE_KINDS),
    name: fc.constant(null),
    amountMinor: fc.integer({ min: 1, max: 50_000 }),
    per: fc.constantFrom(...FEE_UNITS),
    includedGuests: fc.option(fc.integer({ min: 1, max: 6 })),
    minNights: fc.option(fc.integer({ min: 1, max: 10 })),
    maxNights: fc.option(fc.integer({ min: 1, max: 40 })),
  });
  const bpsArb = fc.option(fc.integer({ min: 0, max: 9_000 }));
  const inputArb: fc.Arbitrary<StayPriceInput> = fc.record({
    currency: fc.constantFrom("EUR", "JPY", "TND"),
    roomMinor: fc.integer({ min: 0, max: 5_000_000 }),
    nights: fc.integer({ min: 1, max: 40 }),
    party: fc.record({
      adults: fc.integer({ min: 1, max: 8 }),
      children: fc.integer({ min: 0, max: 4 }),
      pets: fc.integer({ min: 0, max: 3 }),
    }),
    arrivalDate: fc.constant("2026-07-10"),
    bookedOn: fc.constantFrom("2026-07-09", "2026-06-20", "2026-01-02"),
    fees: fc.array(feeArb, { maxLength: 6 }),
    discounts: fc.option(
      fc.record({
        weeklyBps: bpsArb,
        monthlyBps: bpsArb,
        earlyBirdBps: bpsArb,
        earlyBirdDays: fc.integer({ min: 1, max: 120 }),
        lastMinuteBps: bpsArb,
        lastMinuteDays: fc.integer({ min: 1, max: 14 }),
      }),
    ),
    code: fc.option(
      fc.record({
        code: fc.constant("CODE"),
        amountMinor: fc.integer({ min: 0, max: 6_000_000 }),
        bps: fc.constant(null),
      }),
    ),
    extras: fc.array(
      fc.record({
        extra: fc.record({
          id: fc.uuid(),
          name: fc.constant("Breakfast"),
          priceMinor: fc.integer({ min: 0, max: 5_000 }),
          per: fc.constantFrom("stay" as const, "night" as const, "person" as const),
        }),
        quantity: fc.integer({ min: 0, max: 3 }),
      }),
      { maxLength: 3 },
    ),
    taxes: fc.record({
      vatBps: fc.integer({ min: 0, max: 2_500 }),
      vatIncluded: fc.boolean(),
      cityTaxPerPersonNightMinor: fc.integer({ min: 0, max: 1_000 }),
      cityTaxMaxNights: fc.option(fc.integer({ min: 1, max: 14 })),
    }),
  });

  it("always adds up, in whole minor units, and never goes below zero", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const p = priceStay(input);
        const off = p.discount?.amountMinor ?? 0;
        expect(off).toBeGreaterThanOrEqual(0);
        expect(off).toBeLessThanOrEqual(input.roomMinor);
        expect(p.totalMinor).toBe(
          input.roomMinor -
            off +
            p.fees.reduce((n, f) => n + f.amountMinor, 0) +
            p.extras.reduce((n, e) => n + e.amountMinor, 0) +
            (p.vatIncluded ? 0 : p.vatMinor) +
            p.cityTaxMinor,
        );
        expect(Number.isSafeInteger(p.totalMinor)).toBe(true);
        expect(p.totalMinor).toBeGreaterThanOrEqual(0);
        for (const f of p.fees) expect(f.amountMinor).toBe(f.unitMinor * f.quantity);
      }),
    );
  });

  it("never gives less than any discount the stay or the code would have earned alone", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const off = priceStay(input).discount?.amountMinor ?? 0;
        const alone = [
          priceStay({ ...input, code: null }).discount?.amountMinor ?? 0,
          priceStay({ ...input, discounts: null }).discount?.amountMinor ?? 0,
        ];
        expect(off).toBe(Math.max(...alone));
      }),
    );
  });

  it("taking a fee off never makes a stay dearer", () => {
    fc.assert(
      fc.property(inputArb, fc.nat(), (input, n) => {
        fc.pre(input.fees.length > 0);
        const waived = [input.fees[n % input.fees.length]!.id];
        expect(priceStay({ ...input, waived }).totalMinor).toBeLessThanOrEqual(
          priceStay(input).totalMinor,
        );
      }),
    );
  });

  it("charges the same on nights already discounted, so a stay can be priced again after a change", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const p = priceStay(input);
        const again = stayCharges({
          ...input,
          nightsMinor: input.roomMinor - (p.discount?.amountMinor ?? 0),
        });
        expect(again.chargesMinor).toBe(p.chargesMinor);
      }),
    );
  });

  it("a share is exact to the minor unit and never more than the amount", () => {
    expect(shareOf(999, 1_500, "EUR")).toBe(150);
    expect(shareOf(10_000, 3_333, "EUR")).toBe(3_333);
    expect(shareOf(5, 10_000, "EUR")).toBe(5);
  });

  it("leaves the city tax off for a guest who is exempt", () => {
    const taxes = { ...NO_TAX, cityTaxPerPersonNightMinor: 200 };
    expect(priceStay({ ...base, taxes }).cityTaxMinor).toBe(1_600);
    expect(priceStay({ ...base, taxes, waived: [CITY_TAX] }).cityTaxMinor).toBe(0);
  });

  it("finds the price of the nights inside a total agreed on the phone", () => {
    const input = {
      ...base,
      fees: [fee({ id: "c", kind: "cleaning", amountMinor: 6_000 })],
      taxes: { ...NO_TAX, cityTaxPerPersonNightMinor: 200 },
    };
    // 500 in all: 60 of cleaning, 16 of city tax, the rest is the nights
    expect(nightsForTotal(input, 50_000)).toBe(42_400);
    // the charges alone come to 76: 70 cannot be the total
    expect(nightsForTotal(input, 7_000)).toBeNull();
    expect(nightsForTotal(input, 7_600)).toBe(0);
  });

  it("a total given back is the total asked for, to the minor unit where VAT is added on top", () => {
    fc.assert(
      fc.property(inputArb, fc.nat(5_000_000), (input, extra) => {
        const whole = (nightsMinor: number) =>
          nightsMinor + stayCharges({ ...input, nightsMinor }).chargesMinor;
        const total = whole(0) + extra;
        const nights = nightsForTotal(input, total)!;
        const onTop = input.taxes.vatBps > 0 && input.taxes.vatIncluded !== true;
        expect(nights).toBeGreaterThanOrEqual(0);
        expect(Math.abs(whole(nights) - total)).toBeLessThanOrEqual(onTop ? 1 : 0);
        // and one that a price of the nights does give is met exactly
        expect(whole(nightsForTotal(input, whole(extra))!)).toBe(whole(extra));
      }),
    );
  });
});
