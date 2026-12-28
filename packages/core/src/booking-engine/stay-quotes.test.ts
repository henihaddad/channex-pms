import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { LocalDate } from "../shared/local-date.js";
import {
  goodUntil,
  guaranteeFor,
  quoteReminderDue,
  quoteStanding,
  searchOffers,
  siteStay,
  stayQuote,
  type PayNow,
  type SearchableRoomType,
} from "./index.js";

type Values = SearchableRoomType["ratePlans"][number]["cells"][number]["values"];
const day = (n: number) => LocalDate.parse("2027-07-10").plusDays(n).toString();

/** A room with the given nights, one entry per night from 10 July on. */
function room(nights: Array<Values & { left?: number }>, maxOccupancy = 4): SearchableRoomType {
  return {
    roomTypeId: "rt",
    title: "Villa",
    maxOccupancy,
    availability: new Map(nights.map((n, i) => [day(i), n.left ?? 1])),
    ratePlans: [
      {
        ratePlanId: "rp",
        title: "Standard",
        currency: "EUR",
        directOnly: false,
        mealPlan: null,
        cells: nights.map(({ left: _left, ...values }, i) => ({
          ratePlanId: "rp",
          date: day(i),
          values,
        })),
      },
    ],
  };
}
const stay = (nights: number, adults = 2, children = 0) => ({
  arrivalDate: day(0),
  departureDate: day(nights),
  adults,
  children,
});
const look = (r: SearchableRoomType, s = stay(2)) => siteStay(r, r.ratePlans[0]!, s);

describe("what the booking site says about a stay (spec 10 §10.5b)", () => {
  it("names every rule in the way, so that the host knows what they are setting aside", () => {
    expect(look(room([{ rate: 100 }, { rate: 120 }]))).toEqual({
      nights: 2,
      nightly: { [day(0)]: 100, [day(1)]: 120 },
      free: true,
      refusals: [],
    });
    expect(
      look(
        room([
          { rate: 100, minStayArrival: 3, closedToArrival: true },
          { rate: 120, maxStay: 1, closedToDeparture: true, stopSell: true },
        ]),
        stay(2, 4, 1),
      ).refusals,
    ).toEqual([
      { code: "guests", n: 4 },
      { code: "min_stay", n: 3 },
      { code: "max_stay", n: 1 },
      { code: "arrival" },
      { code: "departure" },
      { code: "closed" },
    ]);
  });

  it("knows a taken night from one that is only closed, and prices a night without a price like the others", () => {
    const r = look(room([{ rate: 100 }, { rate: 200, left: 0 }, {}]), stay(3));
    expect(r.free).toBe(false);
    expect(r.refusals).toEqual([{ code: "taken" }, { code: "price" }]);
    expect(r.nightly).toEqual({ [day(0)]: 100, [day(1)]: 200, [day(2)]: 150 });
    expect(siteStay(room([{ rate: 100 }]), null, stay(1)).nightly).toEqual({ [day(0)]: 0 });
  });

  it("agrees with the search: nothing in the way means it is sold there, at the same price", () => {
    const night = fc.record(
      {
        rate: fc.integer({ min: 1, max: 90_000 }),
        minStayArrival: fc.integer({ min: 0, max: 4 }),
        minStayThrough: fc.integer({ min: 0, max: 4 }),
        minStay: fc.integer({ min: 0, max: 4 }),
        maxStay: fc.integer({ min: 0, max: 5 }),
        closedToArrival: fc.boolean(),
        closedToDeparture: fc.boolean(),
        stopSell: fc.boolean(),
        left: fc.integer({ min: 0, max: 2 }),
      },
      { requiredKeys: [] },
    );
    fc.assert(
      fc.property(
        fc.array(night, { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 1, max: 5 }),
        (nights, adults) => {
          const r = room(nights);
          const s = stay(nights.length, adults);
          const site = look(r, s);
          const [offer] = searchOffers("p", [r], { ...s, childAges: [], promoCode: null });
          expect(site.refusals.length === 0).toBe(offer !== undefined);
          if (offer) expect(site.nightly).toEqual(offer.nightly);
          expect(Object.keys(site.nightly)).toHaveLength(nights.length);
        },
      ),
    );
  });
});

describe("the host's own price (spec 10 §10.5b)", () => {
  const base = {
    currency: "EUR",
    adults: 2,
    children: 0,
    extras: [],
    taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null },
    guarantee: { kind: "deposit_percent", percentBps: 3000 },
  } as const;

  it("spreads over the nights by what each is worth, and adds extras and taxes as everywhere", () => {
    const breakfast = { id: "b", name: "Breakfast", priceMinor: 1000, per: "person" } as const;
    const q = stayQuote({
      ...base,
      nightly: { [day(0)]: 100_00, [day(1)]: 300_00 },
      nightsMinor: 360_00,
      extras: [
        { extra: breakfast, quantity: 1, free: true },
        {
          extra: { id: "t", name: "Transfer", priceMinor: 40_00, per: "stay" },
          quantity: 1,
          free: false,
        },
      ],
      taxes: { vatBps: 600, cityTaxPerPersonNightMinor: 200, cityTaxMaxNights: null },
    });
    expect(q.nightly).toEqual({ [day(0)]: 90_00, [day(1)]: 270_00 });
    expect(q.extras.map((x) => [x.name, x.amountMinor])).toEqual([
      ["Breakfast", 0],
      ["Transfer", 40_00],
    ]);
    expect(q.vatMinor).toBe(24_00);
    expect(q.cityTaxMinor).toBe(8_00);
    expect(q.totalMinor).toBe(432_00);
    expect(q.dueNowMinor).toBe(129_60);
    expect(q.due).toBe("deposit");
  });

  it("always adds up, whatever the price and the nights", () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat({ max: 90_000 }), { minLength: 1, maxLength: 30 }),
        fc.nat({ max: 5_000_000 }),
        fc.constantFrom<PayNow>("listing", "nothing", "all", { percentBps: 5000 }),
        (rates, nightsMinor, payNow) => {
          const q = stayQuote({
            ...base,
            nightly: Object.fromEntries(rates.map((r, i) => [day(i), r])),
            nightsMinor,
            guarantee: guaranteeFor(payNow, { kind: "pay_at_property" }),
          });
          expect(Object.values(q.nightly!).reduce((a, b) => a + b, 0)).toBe(nightsMinor);
          expect(Object.values(q.nightly!).every((n) => n >= 0)).toBe(true);
          expect(q.nights).toBe(rates.length);
          expect(q.totalMinor).toBe(nightsMinor);
          expect(q.dueNowMinor).toBe(
            payNow === "all"
              ? nightsMinor
              : typeof payNow === "object"
                ? Math.round(nightsMinor / 2)
                : 0,
          );
        },
      ),
    );
  });
});

describe("how long a quote is good for (spec 10 §10.5b)", () => {
  it("ends with a day at the listing, and never later than the day of arrival", () => {
    // Lisbon is an hour ahead of UTC in summer
    const at = { arrivalDate: "2027-07-10", timezone: "Europe/Lisbon" };
    expect(goodUntil("2027-06-01T10:00:00Z", 3, at)).toBe("2027-06-04T22:59:00.000Z");
    expect(goodUntil("2027-06-01T10:00:00Z", 0, at)).toBe("2027-06-01T22:59:00.000Z");
    // it is the second of June there already
    expect(goodUntil("2027-06-01T23:30:00Z", 0, at)).toBe("2027-06-02T22:59:00.000Z");
    expect(goodUntil("2027-07-09T10:00:00Z", 7, at)).toBe("2027-07-10T22:59:00.000Z");
  });

  it("is gone when somebody else has a night, ended when its time is up, and settled for good", () => {
    const open = { state: "open", validUntil: "2027-06-04T10:00:00Z" } as const;
    const now = "2027-06-04T09:59:59Z";
    expect(quoteStanding(open, true, now)).toBe("open");
    expect(quoteStanding(open, false, now)).toBe("gone");
    expect(quoteStanding(open, true, "2027-06-04T10:00:00Z")).toBe("ended");
    expect(quoteStanding({ ...open, state: "accepted" }, false, now)).toBe("accepted");
    expect(quoteStanding({ ...open, state: "withdrawn" }, true, now)).toBe("withdrawn");
  });

  it("reminds once, in the last day, and only when there was time to think", () => {
    const q = {
      validUntil: "2027-06-04T10:00:00Z",
      sentAt: "2027-06-01T10:00:00Z",
      remindedAt: null,
      remind: true,
    };
    expect(quoteReminderDue(q, "2027-06-03T09:00:00Z")).toBe(false);
    expect(quoteReminderDue(q, "2027-06-03T10:00:00Z")).toBe(true);
    expect(quoteReminderDue(q, "2027-06-04T08:00:00Z")).toBe(false);
    expect(quoteReminderDue({ ...q, remind: false }, "2027-06-03T12:00:00Z")).toBe(false);
    expect(quoteReminderDue({ ...q, sentAt: null }, "2027-06-03T12:00:00Z")).toBe(false);
    expect(
      quoteReminderDue({ ...q, remindedAt: "2027-06-03T10:00:00Z" }, "2027-06-03T12:00:00Z"),
    ).toBe(false);
    expect(quoteReminderDue({ ...q, sentAt: "2027-06-03T11:00:00Z" }, "2027-06-03T12:00:00Z")).toBe(
      false,
    );
  });
});
