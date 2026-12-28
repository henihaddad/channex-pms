import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  holdExpiry,
  icsFor,
  promoDiscount,
  quote,
  searchOffers,
  accessRevealOpen,
  nightlyPrices,
} from "./search.js";
import type { InstalmentTerms } from "./payment-plans.js";
import type { GuaranteePolicy, Offer, PromoCode, SearchableRoomType } from "./types.js";

const day = (i: number) => `2026-06-${String(i).padStart(2, "0")}`;
const arbCell = fc.record({
  rate: fc.option(fc.integer({ min: 1000, max: 30000 }), { nil: undefined }),
  stopSell: fc.boolean(),
  closedToArrival: fc.boolean(),
  closedToDeparture: fc.boolean(),
  minStay: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
  maxStay: fc.option(fc.integer({ min: 1, max: 6 }), { nil: undefined }),
});
const arbRoomType = fc.record({
  cells: fc.array(arbCell, { minLength: 20, maxLength: 20 }),
  availability: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 20, maxLength: 20 }),
  holds: fc.array(
    fc.record({
      start: fc.integer({ min: 1, max: 18 }),
      nights: fc.integer({ min: 1, max: 3 }),
      rooms: fc.integer({ min: 1, max: 2 }),
      expired: fc.boolean(),
    }),
    { maxLength: 4 },
  ),
});
const arbQuery = fc.record({
  start: fc.integer({ min: 1, max: 15 }),
  nights: fc.integer({ min: 1, max: 5 }),
  adults: fc.integer({ min: 1, max: 4 }),
});

function build(rt: {
  cells: Array<{
    rate?: number | undefined;
    stopSell: boolean;
    closedToArrival: boolean;
    closedToDeparture: boolean;
    minStay?: number | undefined;
    maxStay?: number | undefined;
  }>;
  availability: number[];
  holds: Array<{ start: number; nights: number; rooms: number; expired: boolean }>;
}): { roomType: SearchableRoomType; held: Map<string, number> } {
  // BE-5: what a live hold takes is not for sale, what an expired one took is again
  const held = new Map<string, number>();
  for (const h of rt.holds.filter((x) => !x.expired))
    for (let n = h.start; n < h.start + h.nights; n++)
      held.set(day(n), (held.get(day(n)) ?? 0) + h.rooms);
  const availability = new Map<string, number>();
  for (let i = 1; i <= 20; i++)
    availability.set(day(i), Math.max(0, (rt.availability[i - 1] ?? 0) - (held.get(day(i)) ?? 0)));
  const cells = rt.cells.map((c, i) => ({
    ratePlanId: "rp",
    date: day(i + 1),
    values: {
      ...(c.rate !== undefined ? { rate: c.rate } : {}),
      stopSell: c.stopSell,
      closedToArrival: c.closedToArrival,
      closedToDeparture: c.closedToDeparture,
      ...(c.minStay ? { minStay: c.minStay } : {}),
      ...(c.maxStay ? { maxStay: c.maxStay } : {}),
    },
  }));
  return {
    roomType: {
      roomTypeId: "rt",
      title: "Room",
      maxOccupancy: 4,
      availability,
      ratePlans: [
        {
          ratePlanId: "rp",
          title: "Standard",
          currency: "EUR",
          directOnly: false,
          mealPlan: null,
          cells,
        },
      ],
    },
    held,
  };
}

describe("direct search (BE-2, BE-4, BE-5)", () => {
  it("never returns a stay that violates a restriction or lands on a booked or held night (spec 15 M7 exit)", () => {
    fc.assert(
      fc.property(arbRoomType, arbQuery, (rt, q) => {
        const { roomType, held } = build(rt);
        const arrival = day(q.start);
        const departure = day(q.start + q.nights);
        const offers = searchOffers("p", [roomType], {
          arrivalDate: arrival,
          departureDate: departure,
          adults: q.adults,
          children: 0,
        });
        for (const o of offers) {
          for (let i = q.start; i < q.start + q.nights; i++) {
            const cell = rt.cells[i - 1]!;
            expect(cell.rate).toBeDefined();
            expect(cell.stopSell).toBe(false);
            if (cell.maxStay) expect(cell.maxStay).toBeGreaterThanOrEqual(q.nights);
            // rooms left after bookings and live holds
            expect((rt.availability[i - 1] ?? 0) - (held.get(day(i)) ?? 0)).toBeGreaterThanOrEqual(
              1,
            );
          }
          expect(rt.cells[q.start - 1]!.closedToArrival).toBe(false);
          expect(rt.cells[q.start + q.nights - 2]!.closedToDeparture).toBe(false);
          const minStay = rt.cells[q.start - 1]!.minStay ?? 0;
          expect(minStay).toBeLessThanOrEqual(q.nights);
          expect(o.roomMinor).toBe(Object.values(o.nightly).reduce((a, b) => a + b, 0));
          expect(Object.keys(o.nightly)).toHaveLength(q.nights);
        }
      }),
      { numRuns: 500 },
    );
  });

  it("occupancy pricing uses the per-occupancy rate when the plan has one; a party over the maximum is not offered", () => {
    const cells = [1, 2].map((i) => ({
      ratePlanId: "rp",
      date: day(i),
      values: { rate: 10000, rates: { 1: 8000, 2: 10000, 3: 12000 } },
    }));
    const rt: SearchableRoomType = {
      roomTypeId: "rt",
      title: "Suite",
      maxOccupancy: 3,
      availability: new Map([
        [day(1), 2],
        [day(2), 2],
      ]),
      ratePlans: [
        {
          ratePlanId: "rp",
          title: "Std",
          currency: "EUR",
          directOnly: true,
          mealPlan: "breakfast",
          cells,
        },
      ],
    };
    const q = { arrivalDate: day(1), departureDate: day(3), children: 0 };
    expect(searchOffers("p", [rt], { ...q, adults: 1 })[0]!.roomMinor).toBe(16000);
    expect(searchOffers("p", [rt], { ...q, adults: 3 })[0]!.roomMinor).toBe(24000);
    expect(searchOffers("p", [rt], { ...q, adults: 4 })).toHaveLength(0);
  });

  it("prices each night at the lowest sellable rate; taken or stop-sold nights have none", () => {
    const plan = (id: string, rates: Array<number | undefined>, stop: number[] = []) => ({
      ratePlanId: id,
      title: id,
      currency: "EUR",
      directOnly: false,
      mealPlan: null,
      cells: rates.map((rate, i) => ({
        ratePlanId: id,
        date: day(i + 1),
        values: { ...(rate === undefined ? {} : { rate }), stopSell: stop.includes(i + 1) },
      })),
    });
    const rt: SearchableRoomType = {
      roomTypeId: "rt",
      title: "Loft",
      maxOccupancy: 2,
      availability: new Map([
        [day(1), 1],
        [day(2), 0],
        [day(3), 1],
        [day(4), 1],
      ]),
      ratePlans: [
        plan("std", [11000, 12000, 13000, undefined]),
        plan("nr", [9900, 9000, 15000, 8000], [4]),
      ],
    };
    const dates = [1, 2, 3, 4, 5].map(day);
    expect([...nightlyPrices([rt], dates, 2).values()]).toEqual([9900, null, 13000, null, null]);
    // a party the room cannot sleep sees no price at all
    expect([...nightlyPrices([rt], dates, 3).values()].every((v) => v === null)).toBe(true);
  });

  it("quotes itemise room, extras, discount, VAT and city tax and state what is due now (BE-1)", () => {
    const offer: Offer = {
      propertyId: "p",
      roomTypeId: "rt",
      roomTypeTitle: "R",
      ratePlanId: "rp",
      ratePlanTitle: "S",
      currency: "EUR",
      nights: 3,
      nightly: { a: 10000, b: 10000, c: 10000 },
      roomMinor: 30000,
      available: 1,
      directOnly: false,
      mealPlan: null,
    };
    const promo: PromoCode = {
      code: "SUMMER10",
      kind: "percent",
      value: 10,
      validFrom: null,
      validTo: null,
      stayFrom: null,
      stayTo: null,
      minNights: 2,
      maxUses: null,
      uses: 0,
      singleUse: false,
      active: true,
      propertyId: null,
    };
    const qte = quote({
      offer,
      adults: 2,
      children: 1,
      extras: [
        { extra: { id: "b", name: "Breakfast", priceMinor: 1000, per: "person" }, quantity: 1 },
        { extra: { id: "p", name: "Parking", priceMinor: 1500, per: "night" }, quantity: 1 },
      ],
      promo,
      taxes: { vatBps: 1000, cityTaxPerPersonNightMinor: 200, cityTaxMaxNights: 7 },
      guarantee: { kind: "deposit_percent", percentBps: 3000 },
      nowIso: "2026-05-01T00:00:00Z",
      arrivalDate: "2026-06-01",
      departureDate: "2026-06-04",
    });
    expect(qte.extrasMinor).toBe(3000 + 4500);
    expect(qte.discountMinor).toBe(3000);
    const taxable = 30000 - 3000 + 7500;
    expect(qte.vatMinor).toBe(Math.round(taxable * 0.1));
    expect(qte.cityTaxMinor).toBe(200 * 2 * 3);
    expect(qte.totalMinor).toBe(taxable + qte.vatMinor + qte.cityTaxMinor);
    expect(qte.dueNowMinor).toBe(Math.round(qte.totalMinor * 0.3));
    expect(qte.promoCode).toBe("SUMMER10");
    expect(
      promoDiscount(
        { ...promo, minNights: 5 },
        offer,
        { arrivalDate: "2026-06-01", departureDate: "2026-06-04" },
        "2026-05-01T00:00:00Z",
      ).problem,
    ).toBe("min_nights");
    expect(
      promoDiscount(
        { ...promo, singleUse: true, uses: 1 },
        offer,
        { arrivalDate: "2026-06-01", departureDate: "2026-06-04" },
        "2026-05-01T00:00:00Z",
      ),
    ).toEqual({ discountMinor: 0, problem: "used_up" });
    expect(
      quote({
        offer,
        adults: 2,
        children: 0,
        extras: [],
        promo: null,
        taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null },
        guarantee: { kind: "pay_at_property" },
        nowIso: "2026-05-01T00:00:00Z",
        arrivalDate: "2026-06-01",
        departureDate: "2026-06-04",
      }).dueNowMinor,
    ).toBe(0);
  });

  it("the payment plan decides what is due now when there is one (§10.4c)", () => {
    const offer = {
      propertyId: "p",
      roomTypeId: "rt",
      roomTypeTitle: "Room",
      ratePlanId: "rp",
      ratePlanTitle: "Flexible",
      currency: "EUR",
      nights: 2,
      nightly: { a: 10000, b: 10000 },
      roomMinor: 20000,
      available: 1,
      directOnly: false,
      mealPlan: null,
    };
    const deposit: InstalmentTerms = {
      trigger: "confirmation",
      offsetDays: 0,
      amount: { kind: "percent", percentBps: 2500 },
    };
    const before: InstalmentTerms = {
      trigger: "before_arrival",
      offsetDays: 14,
      amount: { kind: "remainder" },
    };
    let keepCard = true;
    let canKeep = true;
    let guarantee: GuaranteePolicy = { kind: "prepay" };
    let currency = "EUR";
    const damage = { amountMinor: 20000, opensDaysBefore: 3, returnDaysAfter: 2 };
    const q = (parts: InstalmentTerms[] | null, nowIso = "2026-05-01T00:00:00Z", today?: string) =>
      quote({
        offer,
        adults: 2,
        children: 0,
        extras: [],
        promo: null,
        taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null },
        guarantee,
        plan: parts && { id: "1", name: "Direct", parts, keepCard, deposit: damage, currency },
        canKeep,
        nowIso,
        ...(today ? { today } : {}),
        arrivalDate: "2026-06-01",
        departureDate: "2026-06-03",
      });
    expect(q([deposit, before])).toMatchObject({ dueNowMinor: 5000, dueNowKind: "deposit" });
    expect(q([deposit, before]).plan!.map((i) => [i.dueOn, i.amountMinor])).toEqual([
      ["2026-05-01", 5000],
      ["2026-05-18", 15000],
    ]);
    expect(q([before])).toMatchObject({ dueNowMinor: 0, dueNowKind: "later" });
    // booked inside the fortnight: everything is due now
    expect(q([deposit, before], "2026-05-25T00:00:00Z")).toMatchObject({
      dueNowMinor: 20000,
      dueNowKind: "prepay",
    });
    // it is the 18th already where the property is, while it is still the 17th in Greenwich
    expect(q([before], "2026-05-17T23:30:00Z", "2026-05-18")).toMatchObject({
      dueNowMinor: 20000,
    });
    // no plan for this booking leaves it to the property's own guarantee
    expect(q(null)).toMatchObject({
      dueNowMinor: 20000,
      dueNowKind: "prepay",
      plan: [],
      keepCard: false,
      deposit: null,
    });
    // without a card processor the plan stands, and nothing is charged at the checkout
    expect(
      quote({
        offer,
        adults: 2,
        children: 0,
        extras: [],
        promo: null,
        taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null },
        guarantee: { kind: "prepay" },
        plan: {
          id: "1",
          name: "Direct",
          parts: [deposit, before],
          keepCard,
          deposit: null,
          currency: null,
        },
        canCharge: false,
        canKeep,
        nowIso: "2026-05-01T00:00:00Z",
        arrivalDate: "2026-06-01",
        departureDate: "2026-06-03",
      }),
    ).toMatchObject({
      dueNowMinor: 0,
      dueNowKind: "later",
      byHand: true,
      keepCard: false,
      plan: [{ amountMinor: 5000 }, { amountMinor: 15000 }],
    });
    // the damage deposit is told, and never part of the price
    expect(q([deposit, before])).toMatchObject({ totalMinor: 20000, deposit: damage });
    // the card is kept whenever something is taken from it later, also when today is free
    expect(q([deposit, before]).keepCard).toBe(true);
    expect(q([before])).toMatchObject({ dueNowMinor: 0, keepCard: true });
    expect(q([deposit, before], "2026-05-25T00:00:00Z").keepCard).toBe(false);
    keepCard = false;
    expect(q([deposit, before]).keepCard).toBe(false);
    // a card as the guarantee: taken where it can be kept, and never promised where it cannot
    guarantee = { kind: "card_on_file" };
    expect(q(null)).toMatchObject({ dueNowMinor: 0, dueNowKind: "card_on_file", keepCard: true });
    canKeep = false;
    expect(q(null)).toMatchObject({
      dueNowMinor: 0,
      dueNowKind: "pay_at_property",
      keepCard: false,
    });
    keepCard = true;
    expect(q([deposit, before]).keepCard).toBe(false);
    // paid at the door: nothing is taken online, not even from somebody who books that same day,
    // and the card is only the guarantee
    const door = { ...before, offsetDays: 0 };
    canKeep = true;
    for (const nowIso of ["2026-05-01T00:00:00Z", "2026-06-01T09:00:00Z"])
      expect(q([door], nowIso)).toMatchObject({
        dueNowMinor: 0,
        dueNowKind: "card_on_file",
        keepCard: true,
      });
    expect(q([deposit, door])).toMatchObject({ dueNowMinor: 5000, keepCard: true });
    // the same when the plan does not mention the rest at all
    expect(q([deposit])).toMatchObject({ dueNowMinor: 5000, keepCard: true });
    keepCard = false;
    expect(q([door])).toMatchObject({ dueNowKind: "pay_at_property", keepCard: false });
    // a plan with amounts in dinars says nothing about a price in euros: the guarantee decides
    currency = "TND";
    canKeep = false;
    expect(q([deposit, before])).toMatchObject({
      dueNowMinor: 0,
      dueNowKind: "pay_at_property",
      plan: [],
      deposit: null,
    });
  });

  it("holds expire after 15 minutes; the access code reveals inside its window; the .ics is well-formed", () => {
    expect(holdExpiry("2026-06-01T10:00:00.000Z")).toBe("2026-06-01T10:15:00.000Z");
    expect(
      accessRevealOpen("2026-06-01T10:00:00Z", "2026-06-01T15:00:00Z", "2026-06-04T11:00:00Z", 24),
    ).toBe(true);
    expect(
      accessRevealOpen("2026-05-30T10:00:00Z", "2026-06-01T15:00:00Z", "2026-06-04T11:00:00Z", 24),
    ).toBe(false);
    expect(
      accessRevealOpen("2026-06-05T10:00:00Z", "2026-06-01T15:00:00Z", "2026-06-04T11:00:00Z", 24),
    ).toBe(false);
    const ics = icsFor({
      uid: "b1@pms",
      propertyTitle: "Sea View",
      address: "Rua A, Lisboa",
      arrivalDate: "2026-06-01",
      departureDate: "2026-06-04",
      checkInTime: "15:00",
      checkOutTime: "11:00",
      reference: "ABC123",
      portalUrl: "https://x/guest/t",
    });
    expect(ics).toContain("DTSTART:20260601T150000");
    expect(ics).toContain("DTEND:20260604T110000");
    expect(ics).toContain("LOCATION:Rua A\\, Lisboa");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});
