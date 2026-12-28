import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { ListingPricing } from "../connectivity/port.js";
import { DEFAULT_PRICING } from "../pricing/defaults.js";
import { listingWithOurs, oursFromListing, sameListing, type StayPricing } from "./listing-fees.js";
import { stayFeeProblem, type StayFee } from "./stay-price.js";

const listing: ListingPricing = {
  currency: "EUR",
  defaultDailyPrice: 140,
  weekendPrice: 160,
  guestsIncluded: 2,
  pricePerExtraPerson: 0,
  fees: [
    {
      type: "PASS_THROUGH_RESORT_FEE",
      amountType: "flat",
      amount: 9,
      charge: "PER_GROUP",
      period: "PER_NIGHT",
      offline: true,
    },
    {
      type: "PASS_THROUGH_CLEANING_FEE",
      amountType: "flat",
      amount: 40,
      charge: "PER_GROUP",
      period: "PER_BOOKING",
    },
  ],
  rules: [
    { type: "STAYED_AT_LEAST_X_DAYS", days: 14, percent: 12 },
    { type: "STAYED_AT_LEAST_X_DAYS", days: 7, percent: 5 },
  ],
  taxes: [{ tax_type: "pass_through_tourist_tax", amount: 2 }],
};

const fee = (over: Partial<StayFee> & Pick<StayFee, "kind">): StayFee => ({
  id: over.id ?? over.kind,
  name: null,
  amountMinor: 6000,
  per: "stay",
  includedGuests: null,
  minNights: null,
  maxNights: null,
  ...over,
});
const ours = (fees: StayFee[], discounts: Partial<StayPricing["discounts"]> = {}): StayPricing => ({
  fees,
  discounts: { ...DEFAULT_PRICING.discounts, ...discounts },
});

describe("our fees on Airbnb (spec 10 §10.2b)", () => {
  it("replaces what we manage and leaves the rest of the listing alone", () => {
    const { next, left } = listingWithOurs(
      listing,
      ours(
        [
          fee({ kind: "cleaning" }),
          fee({ kind: "pet", amountMinor: 1500, per: "night" }),
          fee({ kind: "linen", amountMinor: 800, per: "guest" }),
          fee({ kind: "extra_guest", amountMinor: 1200, per: "night", includedGuests: 4 }),
        ],
        { weeklyBps: 1000, monthlyBps: 2050, earlyBirdBps: 700, lastMinuteBps: 1500 },
      ),
    );
    expect(left).toEqual([]);
    expect(next).toMatchObject({
      defaultDailyPrice: 140,
      weekendPrice: 160,
      guestsIncluded: 4,
      pricePerExtraPerson: 12,
      taxes: listing.taxes,
    });
    expect(next.fees.map((f) => [f.type, f.amount, f.charge, f.period])).toEqual([
      ["PASS_THROUGH_RESORT_FEE", 9, "PER_GROUP", "PER_NIGHT"],
      ["PASS_THROUGH_CLEANING_FEE", 60, "PER_GROUP", "PER_BOOKING"],
      ["PASS_THROUGH_PET_FEE", 15, "PER_PET", "PER_NIGHT"],
      ["PASS_THROUGH_LINEN_FEE", 8, "PER_PERSON", "PER_BOOKING"],
    ]);
    expect(next.fees[0]).toMatchObject({ offline: true });
    expect(next.rules).toEqual([
      { type: "STAYED_AT_LEAST_X_DAYS", days: 14, percent: 12 },
      { type: "STAYED_AT_LEAST_X_DAYS", days: 7, percent: 10 },
      { type: "STAYED_AT_LEAST_X_DAYS", days: 28, percent: 20.5 },
      { type: "BOOKED_BEYOND_AT_LEAST_X_DAYS", days: 90, percent: 7 },
      { type: "BOOKED_WITHIN_AT_MOST_X_DAYS", days: 3, percent: 15 },
    ]);
  });

  it("takes a fee off the listing once it is gone here", () => {
    const { next } = listingWithOurs({ ...listing, pricePerExtraPerson: 10 }, ours([]));
    expect(next.fees.map((f) => f.type)).toEqual(["PASS_THROUGH_RESORT_FEE"]);
    expect(next.pricePerExtraPerson).toBe(0);
    // the discount after two weeks is Airbnb's own: we have none like it, so it is not ours to end
    expect(next.rules).toEqual([{ type: "STAYED_AT_LEAST_X_DAYS", days: 14, percent: 12 }]);
  });

  it("knows Airbnb's cheaper cleaning for one or two nights", () => {
    const { next, left } = listingWithOurs(
      listing,
      ours([
        fee({ kind: "cleaning", id: "long", minNights: 3 }),
        fee({ kind: "cleaning", id: "short", amountMinor: 3500, maxNights: 2 }),
      ]),
    );
    expect(left).toEqual([]);
    expect(next.fees.map((f) => [f.type, f.amount])).toEqual([
      ["PASS_THROUGH_RESORT_FEE", 9],
      ["PASS_THROUGH_CLEANING_FEE", 60],
      ["PASS_THROUGH_SHORT_TERM_CLEANING_FEE", 35],
    ]);
  });

  it("says what Airbnb cannot charge, instead of charging something close", () => {
    const why = (f: StayFee) => listingWithOurs(listing, ours([f])).left.map((l) => l.why);
    expect(why(fee({ kind: "other", name: "Parking" }))).toEqual(["own_name"]);
    expect(why(fee({ kind: "cleaning", amountMinor: 4550 }))).toEqual(["decimals"]);
    expect(why(fee({ kind: "cleaning", minNights: 3 }))).toEqual(["some_stays"]);
    expect(why(fee({ kind: "cleaning", per: "guest" }))).toEqual(["per"]);
    expect(why(fee({ kind: "pet", maxNights: 6 }))).toEqual(["some_stays"]);
    expect(why(fee({ kind: "extra_guest", per: "stay", includedGuests: 2 }))).toEqual(["per"]);
    // two cleaning fees that add up here would replace each other there
    expect(
      listingWithOurs(
        listing,
        ours([
          fee({ kind: "cleaning", id: "all" }),
          fee({ kind: "cleaning", id: "short", maxNights: 2 }),
        ]),
      ).left,
    ).toEqual([{ id: "all", why: "some_stays" }]);
    expect(
      listingWithOurs(
        listing,
        ours([fee({ kind: "linen", id: "a" }), fee({ kind: "linen", id: "b" })]),
      ).left,
    ).toEqual([{ id: "b", why: "second" }]);
    expect(
      listingWithOurs(listing, ours([], { earlyBirdBps: 500, earlyBirdDays: 45 })).left,
    ).toEqual([{ id: "early_bird", why: "months" }]);
  });

  it("reads a listing in our terms", () => {
    expect(
      oursFromListing({
        ...listing,
        pricePerExtraPerson: 12,
        guestsIncluded: 3,
        fees: [
          ...listing.fees,
          {
            type: "PASS_THROUGH_SHORT_TERM_CLEANING_FEE",
            amountType: "flat",
            amount: 25,
            charge: "PER_GROUP",
            period: "PER_BOOKING",
          },
        ],
      }),
    ).toEqual({
      fees: [
        fee({ kind: "cleaning", amountMinor: 4000, minNights: 3 }),
        fee({ kind: "cleaning", id: "cleaning_short", amountMinor: 2500, maxNights: 2 }),
        fee({ kind: "extra_guest", amountMinor: 1200, per: "night", includedGuests: 3 }),
      ],
      discounts: { ...DEFAULT_PRICING.discounts, weeklyBps: 500 },
    });
    // yen have no cents
    expect(oursFromListing({ ...listing, currency: "JPY" }).fees.map((f) => f.amountMinor)).toEqual(
      [40],
    );
  });

  it("comes back the same from Airbnb, whatever could be sent (property)", () => {
    const amount = fc.integer({ min: 1, max: 900 }).map((n) => n * 100);
    const share = fc.option(fc.integer({ min: 1, max: 9000 }), { nil: null });
    fc.assert(
      fc.property(
        fc.record({
          cleaning: fc.option(amount, { nil: null }),
          short: fc.option(amount, { nil: null }),
          linen: fc.option(fc.record({ amount, per: fc.constantFrom("stay", "guest") }), {
            nil: null,
          }),
          pet: fc.option(fc.record({ amount, per: fc.constantFrom("stay", "night") }), {
            nil: null,
          }),
          extra: fc.option(fc.record({ amount, included: fc.integer({ min: 1, max: 12 }) }), {
            nil: null,
          }),
          weeklyBps: share,
          monthlyBps: share,
          earlyBirdBps: share,
          lastMinuteBps: share,
        }),
        (x) => {
          const fees: StayFee[] = [
            ...(x.cleaning === null
              ? []
              : [
                  fee({
                    kind: "cleaning",
                    amountMinor: x.cleaning,
                    minNights: x.short === null ? null : 3,
                  }),
                ]),
            ...(x.short === null
              ? []
              : [
                  fee({
                    kind: "cleaning",
                    id: "cleaning_short",
                    amountMinor: x.short,
                    maxNights: 2,
                  }),
                ]),
            ...(x.linen
              ? [
                  fee({
                    kind: "linen",
                    amountMinor: x.linen.amount,
                    per: x.linen.per,
                  }),
                ]
              : []),
            ...(x.pet ? [fee({ kind: "pet", amountMinor: x.pet.amount, per: x.pet.per })] : []),
            ...(x.extra
              ? [
                  fee({
                    kind: "extra_guest",
                    amountMinor: x.extra.amount,
                    per: "night",
                    includedGuests: x.extra.included,
                  }),
                ]
              : []),
          ];
          const { weeklyBps, monthlyBps, earlyBirdBps, lastMinuteBps } = x;
          const own = ours(fees, { weeklyBps, monthlyBps, earlyBirdBps, lastMinuteBps });
          const { next, left } = listingWithOurs(listing, own);
          expect(left).toEqual([]);
          expect(oursFromListing(next)).toEqual(own);
          // sending the same thing twice changes nothing
          expect(sameListing(listingWithOurs(next, own).next, next)).toBe(true);
        },
      ),
    );
  });

  it("compares what is charged, not how it is listed", () => {
    expect(sameListing(listing, { ...listing, fees: [...listing.fees].reverse() })).toBe(true);
    expect(sameListing(listing, { ...listing, guestsIncluded: 4 })).toBe(true);
    expect(sameListing(listing, { ...listing, pricePerExtraPerson: 5 })).toBe(false);
  });
});

describe("a fee as it was typed", () => {
  it("names what is wrong with it", () => {
    expect(stayFeeProblem(fee({ kind: "cleaning" }))).toBeNull();
    expect(stayFeeProblem(fee({ kind: "cleaning", amountMinor: 0 }))).toBe("amount");
    expect(stayFeeProblem(fee({ kind: "other", name: "  " }))).toBe("name");
    expect(stayFeeProblem(fee({ kind: "cleaning", minNights: 5, maxNights: 3 }))).toBe("nights");
  });
});
