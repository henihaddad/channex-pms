import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PRICING,
  FEE_KINDS,
  FEE_UNITS_OF,
  OTA_CHANNELS,
  type OtaChannel,
  type StayFee,
} from "@pms/core";
import {
  changedMarkups,
  changedParts,
  draftOf,
  RANGES,
  readDraft,
  withFee,
  withoutFee,
  withRange,
  type Draft,
} from "./draft";
import type { Charges } from "./types";

const fee = (over: Partial<StayFee> & Pick<StayFee, "kind">): StayFee => ({
  id: over.kind,
  name: null,
  amountMinor: 6000,
  per: FEE_UNITS_OF[over.kind][0]!,
  includedGuests: over.kind === "extra_guest" ? 2 : null,
  minNights: null,
  maxNights: null,
  ...over,
});
const none: Charges = {
  fees: [],
  discounts: DEFAULT_PRICING.discounts,
  taxes: {
    vatBps: 0,
    vatIncluded: false,
    cityTaxPerPersonNightMinor: 0,
    cityTaxMaxNights: null,
  },
};
const draft = (over: Partial<Draft> = {}): Draft => ({ ...draftOf(none, "EUR", "en"), ...over });

describe("fees as they are typed", () => {
  it("shows what is stored and reads the same back, in every currency and language", () => {
    const nights = fc.option(fc.integer({ min: 1, max: 365 }), { nil: null });
    const share = fc.option(fc.integer({ min: 1, max: 9000 }), { nil: null });
    const stored = fc.record({
      fees: fc.uniqueArray(
        fc
          .record({
            kind: fc.constantFrom(...FEE_KINDS),
            amountMinor: fc.integer({ min: 1, max: 5_000_000 }),
            unit: fc.nat(3),
            includedGuests: fc.integer({ min: 1, max: 12 }),
            a: nights,
            b: nights,
          })
          .map(({ kind, amountMinor, unit, includedGuests, a, b }): StayFee => {
            const units = FEE_UNITS_OF[kind];
            const [minNights, maxNights] =
              a !== null && b !== null ? [Math.min(a, b), Math.max(a, b)] : [a, b];
            return {
              id: kind,
              kind,
              name: kind === "other" ? "Boat" : null,
              amountMinor,
              per: units[unit % units.length]!,
              includedGuests: kind === "extra_guest" ? includedGuests : null,
              minNights,
              maxNights,
            };
          }),
        { selector: (f) => f.id, maxLength: 5 },
      ),
      discounts: fc.record({
        weeklyBps: share,
        monthlyBps: share,
        earlyBirdBps: share,
        earlyBirdDays: fc.constantFrom(30, 60, 90),
        lastMinuteBps: share,
        lastMinuteDays: fc.constantFrom(1, 3, 7),
      }),
      taxes: fc
        .record({
          vatBps: fc.integer({ min: 0, max: 3000 }),
          vatIncluded: fc.boolean(),
          cityTaxPerPersonNightMinor: fc.integer({ min: 0, max: 2000 }),
          cityTaxMaxNights: nights,
        })
        .map((t) => ({ ...t, vatIncluded: t.vatBps > 0 && t.vatIncluded })),
    });
    fc.assert(
      fc.property(
        stored,
        fc.constantFrom("EUR", "JPY", "TND"),
        fc.constantFrom("en", "fr"),
        (charges, currency, locale) => {
          const back = readDraft(draftOf(charges, currency, locale), currency);
          expect([...back.troubles]).toEqual([]);
          expect(back.charges).toEqual(charges);
          expect(changedParts(charges, back.charges)).toEqual({});
        },
      ),
    );
  });

  it("shows each channel's markup and reads the same back", () => {
    fc.assert(
      fc.property(
        fc.record({
          airbnb: fc.integer({ min: 0, max: 10_000 }),
          booking_com: fc.integer({ min: 0, max: 10_000 }),
          vrbo: fc.integer({ min: 0, max: 10_000 }),
          expedia: fc.integer({ min: 0, max: 10_000 }),
        }),
        fc.constantFrom("en", "fr", "ar"),
        (set, locale) => {
          const adds = OTA_CHANNELS.map((channel) => ({ channel, markupBps: set[channel] }));
          const back = readDraft(draftOf({ ...none, adds }, "EUR", locale), "EUR");
          expect([...back.troubles]).toEqual([]);
          expect(changedMarkups(adds, back.markupBps)).toEqual([]);
        },
      ),
    );
  });

  it("reads a markup as hosts write it and names the channels that change", () => {
    const adds: Array<{ channel: OtaChannel; markupBps: number }> = [
      { channel: "airbnb", markupBps: 310 },
      { channel: "booking_com", markupBps: 1770 },
    ];
    const typed = readDraft(
      draft({ markup: { airbnb: "3.10", booking_com: "+18,5 %", vrbo: "", expedia: "120" } }),
      "EUR",
    );
    expect(typed.markupBps).toEqual({ airbnb: 310, booking_com: 1850 });
    expect(Object.fromEntries(typed.troubles)).toEqual({ "markup-expedia": "markup" });
    expect(changedMarkups(adds, typed.markupBps)).toEqual(["booking_com"]);
    // emptied: the channel is to add nothing any more
    expect(changedMarkups(adds, { booking_com: 1770 })).toEqual(["airbnb"]);
  });

  it("names what cannot be read and leaves it out of the example", () => {
    const typed = readDraft(
      draft({
        fees: [
          ...draftOf({ ...none, fees: [fee({ kind: "cleaning" })] }, "EUR", "en").fees,
          { ...withFee([], "pet").fees[0]!, amount: "12-15" },
          { ...withFee([], "other").fees[0]!, amount: "20" },
          { ...withFee([], "linen").fees[0]!, amount: "8", range: "between", min: "9", max: "3" },
        ],
        weekly: "ten",
        monthly: "95",
        early: "0",
        vat: "6,5",
        cityTax: "4.5.6",
        cityNights: "0",
      }),
      "EUR",
    );
    expect(typed.charges.fees.map((f) => f.kind)).toEqual(["cleaning"]);
    expect(Object.fromEntries(typed.troubles)).toEqual({
      "fee:pet": "amount",
      "fee:other": "name",
      "fee:linen": "nights",
      weekly: "percent",
      monthly: "percent",
      cityTax: "amount",
      cityNights: "nights",
    });
    expect(typed.charges.discounts).toMatchObject({ weeklyBps: null, earlyBirdBps: null });
    expect(typed.charges.taxes.vatBps).toBe(650);
  });

  it("reads figures as an Arabic keyboard types them", () => {
    const { charges, troubles } = readDraft(
      draft({
        fees: [{ ...withFee([], "cleaning").fees[0]!, amount: "٦٠٫٥" }],
        weekly: "١٠",
        cityNights: "٧",
      }),
      "EUR",
    );
    expect([...troubles]).toEqual([]);
    expect(charges.fees[0]!.amountMinor).toBe(6050);
    expect(charges.discounts.weeklyBps).toBe(1000);
    expect(charges.taxes.cityTaxMaxNights).toBe(7);
  });

  it("asks for the nights of a fee that is only for some stays", () => {
    const f = { ...withFee([], "cleaning").fees[0]!, amount: "30", range: "to" as const };
    expect(readDraft(draft({ fees: [f] }), "EUR").troubles.get("fee:cleaning")).toBe("nights");
    expect(readDraft(draft({ fees: [{ ...f, max: "2" }] }), "EUR").charges.fees[0]!.maxNights).toBe(
      2,
    );
  });

  it("gives a second cleaning fee the short stays, and gives them back when it goes", () => {
    const one = draftOf({ ...none, fees: [fee({ kind: "cleaning" })] }, "EUR", "en").fees;
    const two = withFee(one, "cleaning");
    expect(two.id).toBe("cleaning_2");
    expect(two.fees.map((f) => [f.range, f.min, f.max])).toEqual([
      ["from", "3", ""],
      ["to", "", "2"],
    ]);
    expect(withoutFee(two.fees, "cleaning_2")).toEqual(one);
    expect(withoutFee(two.fees, "cleaning")).toMatchObject([{ id: "cleaning_2", range: "every" }]);
    // ranges a host chose are left alone
    const own = two.fees.map((f) => (f.range === "to" ? { ...f, max: "4" } : f));
    expect(withoutFee(own, "cleaning_2")).toMatchObject([{ range: "from", min: "3" }]);
  });

  it("fills in the nights of a range, so choosing one is never a mistake to correct", () => {
    const [one] = draftOf({ ...none, fees: [fee({ kind: "linen" })] }, "EUR", "en").fees;
    for (const first of RANGES)
      for (const second of RANGES) {
        const there = { ...one!, ...withRange(one!, first) };
        const back = { ...there, ...withRange(there, second) };
        expect(readDraft(draft({ fees: [back] }), "EUR").troubles.size).toBe(0);
      }
    expect(withRange({ ...one!, min: "7", max: "2" }, "between")).toEqual({
      range: "between",
      min: "7",
      max: "10",
    });
  });

  it("says which parts a save has to send", () => {
    const after: Charges = {
      ...none,
      fees: [fee({ kind: "pet" })],
      taxes: { ...none.taxes, cityTaxPerPersonNightMinor: 400 },
    };
    expect(Object.keys(changedParts(none, after))).toEqual(["fees", "taxes"]);
    // "in the price" says nothing while there is no VAT
    expect(changedParts(none, { ...none, taxes: { ...none.taxes, vatIncluded: true } })).toEqual(
      {},
    );
  });
});
