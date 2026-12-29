import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  holdExpiry,
  icsFor,
  promoDiscount,
  quote,
  readQuote,
  searchOffers,
  accessRevealOpen,
  nightlyPrices,
  type QuotedPlan,
  type QuoteInput,
} from "./search.js";
import type { PlanPart } from "./payment-plans.js";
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
  const held = new Map<string, number>();
  for (const h of rt.holds)
    if (!h.expired)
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
      bookedOn: "2026-05-01",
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
        "2026-05-01",
      ).problem,
    ).toEqual({ kind: "too_short", minNights: 5 });
    expect(
      promoDiscount(
        { ...promo, singleUse: true, uses: 1 },
        offer,
        { arrivalDate: "2026-06-01", departureDate: "2026-06-04" },
        "2026-05-01",
      ),
    ).toEqual({ discountMinor: 0, problem: { kind: "used_up" } });
    expect(
      quote({
        offer,
        adults: 2,
        children: 0,
        extras: [],
        promo: null,
        taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null },
        guarantee: { kind: "pay_at_property" },
        bookedOn: "2026-05-01",
        arrivalDate: "2026-06-01",
        departureDate: "2026-06-04",
      }).dueNowMinor,
    ).toBe(0);
  });

  describe("what is due when (PAY-6)", () => {
    const offer: Offer = {
      propertyId: "p",
      roomTypeId: "rt",
      roomTypeTitle: "R",
      ratePlanId: "rp",
      ratePlanTitle: "S",
      currency: "EUR",
      nights: 5,
      nightly: {},
      roomMinor: 50_000,
      available: 1,
      directOnly: false,
      mealPlan: null,
    };
    const half: PlanPart = {
      id: "a",
      trigger: "confirmation",
      offsetDays: 0,
      amount: { kind: "percent", percentBps: 5000 },
    };
    const before: PlanPart = {
      id: "b",
      trigger: "before_arrival",
      offsetDays: 30,
      amount: { kind: "remainder" },
    };
    const door: PlanPart = { ...before, id: "c", offsetDays: 0 };
    const deposit = { amountMinor: 20_000, opensDaysBefore: 3, returnDaysAfter: 2 };
    const plan = (parts: PlanPart[], over: Partial<QuotedPlan> = {}): QuotedPlan => ({
      name: "Direct",
      parts,
      keepCard: true,
      deposit: null,
      currency: null,
      ...over,
    });
    const input: QuoteInput = {
      offer,
      adults: 2,
      children: 0,
      extras: [],
      promo: null,
      taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null },
      guarantee: { kind: "deposit_percent", percentBps: 3000 },
      fees: [
        {
          id: "c",
          kind: "cleaning",
          name: null,
          amountMinor: 10_000,
          per: "stay",
          includedGuests: null,
          minNights: null,
          maxNights: null,
        },
      ],
      plan: plan([half, before]),
      bookedOn: "2026-05-01",
      arrivalDate: "2026-08-01",
      departureDate: "2026-08-06",
    };

    it("a plan decides alone, and the guarantee only where no plan covers the stay", () => {
      const q = quote({ ...input, guarantee: { kind: "deposit_percent", percentBps: 8000 } });
      expect(q.totalMinor).toBe(60_000);
      expect(q).toMatchObject({ dueNowMinor: 30_000, dueNow: "part", onSiteMinor: 0 });
      expect(q.later).toEqual([{ dueOn: "2026-07-02", amountMinor: 30_000 }]);
      expect(quote({ ...input, plan: null })).toMatchObject({
        dueNowMinor: 18_000,
        dueNow: "part",
        later: [],
        onSiteMinor: 42_000,
        keepCard: false,
      });
      expect(quote({ ...input, plan: null, guarantee: { kind: "prepay" } }).dueNow).toBe("full");
      // a plan in dinars says nothing about a price in euros
      const other = quote({ ...input, plan: plan([half, before], { currency: "TND", deposit }) });
      expect(other).toMatchObject({ dueNowMinor: 18_000, later: [], deposit: null });
      // booked inside the thirty days: everything is due now
      expect(quote({ ...input, bookedOn: "2026-07-20" })).toMatchObject({
        dueNowMinor: 60_000,
        dueNow: "full",
        later: [],
        keepCard: false,
      });
    });

    it("leaves for the property what no payment asks for before, the one at the door included", () => {
      const nothing: GuaranteePolicy = { kind: "pay_at_property" };
      const q = quote({ ...input, plan: null, guarantee: nothing });
      expect([q.dueNowMinor, q.dueNow, q.onSiteMinor]).toEqual([0, "pay_at_property", 60_000]);
      for (const parts of [[half], [half, door]])
        expect(quote({ ...input, plan: plan(parts) })).toMatchObject({
          dueNowMinor: 30_000,
          later: [],
          onSiteMinor: 30_000,
        });
      // not even from somebody who books on the day they arrive
      const today = { ...input, plan: plan([door], { keepCard: false }), bookedOn: "2026-08-01" };
      expect(quote(today)).toMatchObject({ dueNowMinor: 0, onSiteMinor: 60_000 });
    });

    it("keeps a card for what comes later, or as the guarantee, when the plan says so", () => {
      expect(quote(input).keepCard).toBe(true);
      expect(quote({ ...input, plan: plan([before]) })).toMatchObject({
        dueNowMinor: 0,
        dueNow: "pay_at_property",
        keepCard: true,
      });
      expect(quote({ ...input, plan: plan([door]) })).toMatchObject({
        dueNow: "card_on_file",
        keepCard: true,
      });
      const without = plan([half, before], { keepCard: false });
      expect(quote({ ...input, plan: without }).keepCard).toBe(false);
      const card = quote({ ...input, plan: null, guarantee: { kind: "card_on_file" } });
      expect(card).toMatchObject({ dueNow: "card_on_file", keepCard: true });
    });

    it("books without a card where none can be charged, and says what is settled by hand", () => {
      const q = quote({ ...input, canCharge: false, plan: plan([half, before], { deposit }) });
      expect(q).toMatchObject({
        dueNowMinor: 0,
        byHandMinor: 30_000,
        later: [{ dueOn: "2026-07-02", amountMinor: 30_000 }],
        onSiteMinor: 0,
        keepCard: false,
        deposit,
      });
    });

    it("asks for a deposit beside the price, never as a part of it", () => {
      const q = quote({ ...input, plan: plan([half, before], { deposit, currency: "EUR" }) });
      expect(q).toMatchObject({ totalMinor: 60_000, dueNowMinor: 30_000, deposit });
      // a plan that is nothing but a deposit leaves the payments to the guarantee
      const only = quote({ ...input, plan: plan([], { deposit, currency: "EUR" }) });
      expect(only).toMatchObject({ dueNowMinor: 18_000, onSiteMinor: 42_000, deposit });
    });

    it("is always the whole price, whatever the plan", () => {
      const part = fc.record({
        id: fc.constant("p"),
        trigger: fc.constantFrom("confirmation", "before_arrival", "after_arrival"),
        offsetDays: fc.integer({ min: 0, max: 120 }),
        amount: fc.oneof(
          fc.record({
            kind: fc.constant("percent"),
            percentBps: fc.integer({ min: 1, max: 6_000 }),
          }),
          fc.record({
            kind: fc.constant("fixed"),
            amountMinor: fc.integer({ min: 1, max: 40_000 }),
          }),
          fc.constant({ kind: "remainder" }),
        ),
      }) as fc.Arbitrary<PlanPart>;
      fc.assert(
        fc.property(fc.array(part, { maxLength: 5 }), fc.boolean(), (parts, canCharge) => {
          const q = quote({ ...input, plan: plan(parts), canCharge });
          const later = q.later.reduce((n, l) => n + l.amountMinor, 0);
          expect(q.dueNowMinor + q.byHandMinor + later + q.onSiteMinor).toBe(q.totalMinor);
          expect(q.onSiteMinor).toBeGreaterThanOrEqual(0);
          expect(q.later.every((l) => l.dueOn > input.bookedOn && l.amountMinor > 0)).toBe(true);
        }),
        { numRuns: 200 },
      );
    });

    it("completes a quote stored before the newer fields existed", () => {
      const old = { currency: "EUR", nights: 2, roomMinor: 20_000, discountMinor: 2_000 };
      const q = readQuote({ ...old, promoCode: "X", totalMinor: 18_000, dueNowMinor: 5_000 });
      expect(q).toMatchObject({ fees: [], later: [], onSiteMinor: 13_000, dueNow: "part" });
      expect(q).toMatchObject({ keepCard: false, byHandMinor: 0, deposit: null });
      expect(q.discount).toEqual({ kind: "code", bps: null, code: "X", amountMinor: 2_000 });
      expect(readQuote(quote(input))).toEqual(quote(input));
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
      bookingId: "b1",
      now: "2026-05-02T09:30:15.250Z",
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
    // a later version of the same entry replaces it in the guest's calendar
    expect(ics).toContain("DTSTAMP:20260502T093015Z\r\nSEQUENCE:29628570\r\n");
    // names, a reference and a link: nothing to translate
    expect(ics).toContain("SUMMARY:Sea View\r\n");
    expect(ics).toContain("DESCRIPTION:ABC123\\nhttps://x/guest/t\r\n");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});
