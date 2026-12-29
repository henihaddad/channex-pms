import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  afterMidnight,
  bookingTerms,
  cancellingSteps,
  comesEarly,
  roomTerms,
  timeOfDay,
  toldWhenBooking,
  whereFrom,
  wishLines,
} from "./told.js";

// texts as Channex documents them (docs: Bookings Collection)
const BOOKING_COM =
  "You have a booker that would like free parking. (based on availability)\nYou have a booker that would prefer a quiet room. (based on availability)";
const AIRBNB =
  "Listing Base Price: 300.00\nTotal Paid Amount: 0.00\nTransient Occupancy Tax Paid Amount: 0.00\nListing Security Price: 100.00\nListing Cancellation Payout: 249.60\nListing Cancellation Host Fee: 50.40\nOccupancy Tax Amount Paid To Host: 0.00\n";

describe("what the guest told the channel when booking", () => {
  it("Booking.com: a wish per line, and when they arrive", () => {
    expect(toldWhenBooking({ notes: BOOKING_COM, arrival_hour: "10:00", rooms: [] })).toEqual({
      arrivalHour: "10:00",
      wishes: [
        "You have a booker that would like free parking. (based on availability)",
        "You have a booker that would prefer a quiet room. (based on availability)",
      ],
    });
  });

  it("Booking.com: a remark that stands on a room counts as well", () => {
    const rooms = [{ meta: { room_remarks: ["Twin beds please", { id: 5 }, "-"] } }];
    expect(toldWhenBooking({ notes: "Early check-in", rooms })).toEqual({
      wishes: ["Early check-in", "Twin beds please"],
    });
  });

  it("Expedia: the same wish is said once, bed and smoking go together", () => {
    const meta = {
      ...{ bed_preferences: "1 Double Bed", free_text: "Room with View please" },
      smoking_preferences: "Non-Smoking",
    };
    expect(
      toldWhenBooking({ notes: "Room with View please", rooms: [{ meta }, { meta }] }),
    ).toEqual({ wishes: ["Room with View please", "1 Double Bed · Non-Smoking"] });
  });

  it("Airbnb: its accounts are nobody's wish", () => {
    expect(toldWhenBooking({ notes: AIRBNB, arrival_hour: null, rooms: [{ meta: null }] })).toEqual(
      {},
    );
    expect(wishLines(`${AIRBNB}A cot please`)).toEqual(["A cot please"]);
    // a guest who writes about money is a guest
    expect(wishLines("Price agreed by phone: 300 for two nights")).toHaveLength(1);
  });

  it("says nothing when there is nothing, whatever the channel puts there instead", () => {
    for (const nothing of [null, undefined, "", " ", ".", "-\n--", 5, {}, []])
      expect(toldWhenBooking({ notes: nothing, arrival_hour: nothing, rooms: nothing })).toEqual(
        {},
      );
  });

  it("a card number typed into a wish is masked", () => {
    expect(wishLines("late arrival, charge 4111 1111 1111 1111 12/27")).toEqual([
      "late arrival, charge **** 1111 12/27",
    ]);
  });

  it("an arrival time is a time of day, or none", () => {
    expect(["10:00", "7:30", "23:59", "00:00", "18:00:00"].map((t) => timeOfDay(t))).toEqual([
      ...["10:00", "07:30", "23:59", "00:00", "18:00"],
    ]);
    for (const none of ["24:00", "10", "10:60", "late", "", null, undefined, 10])
      expect(timeOfDay(none)).toBeNull();
  });

  it("after midnight is late, not early", () => {
    expect(["23:59", "00:00", "04:59", "05:00"].map(afterMidnight)).toEqual([
      ...[false, true, true, false],
    ]);
    expect(["00:30", "09:00", "15:00", "21:00"].map((h) => comesEarly(h, "15:00"))).toEqual([
      ...[false, true, false, false],
    ]);
  });
});

describe("where they are from", () => {
  it("the address and the company the stay is for", () => {
    const company = {
      ...{ title: "Company Name", number: "1123331", number_type: "VAT" },
      type: "Registration Number",
    };
    expect(
      whereFrom({ address: "10 Downing Street", zip: "SW1A 2AA", city: "London", company }),
    ).toEqual({
      address: { line: "10 Downing Street", postcode: "SW1A 2AA", city: "London" },
      company: { name: "Company Name", number: "1123331", numberKind: "VAT" },
    });
  });
  it("an empty field is not an address", () => {
    expect(whereFrom({ address: null, zip: null, city: ".", company: null })).toEqual({});
    expect(whereFrom({ city: "Porto", company: { title: "", number: "5" } })).toEqual({
      address: { city: "Porto" },
    });
  });
});

describe("on which terms a room was sold", () => {
  const promotion = { id: "71591484", title: "genius rate" };
  const meta = {
    ...{ room_type_code: "3636404", rate_plan_code: 117855, room_remarks: [] },
    meal_plan: "Breakfast is included in the room rate.",
    promotion: [{ from_name: "genius rate", promotion_id: "71591484" }],
    days_breakdown: [{ date: "2020-11-13", promotion }, { date: "2020-11-14" }],
    cancel_penalties: [
      { amount: "76.50", currency: "GBP", from: "2020-11-12T00:00:00" },
      { amount: "0.00", currency: "GBP", from: "2020-11-09T17:32:51" },
    ],
  };

  it("meals, promotions and what cancelling costs", () => {
    expect(roomTerms(meta, "GBP")).toEqual({
      ...{ roomTypeCode: "3636404", ratePlanCode: "117855" },
      mealPlan: "Breakfast is included in the room rate.",
      promotions: ["genius rate"],
      cancelling: [
        { from: "2020-11-09", amountMinor: 0 },
        { from: "2020-11-12", amountMinor: 7_650 },
      ],
    });
  });

  it("an amount in another currency, or none at all, is left out", () => {
    expect(roomTerms(meta, "EUR").cancelling).toBeUndefined();
    for (const odd of [null, undefined, "x", [], { cancel_penalties: [{ from: "soon" }, null] }])
      expect(roomTerms(odd, "EUR")).toEqual({});
  });

  it("cancelling is free until the day before it costs something", () => {
    expect(cancellingSteps([{ meta: roomTerms(meta, "GBP") }])).toEqual([
      { from: "2020-11-09", until: "2020-11-11", amountMinor: 0 },
      { from: "2020-11-12", until: null, amountMinor: 7_650 },
    ]);
    // one room without terms: the sum would be too low
    expect(cancellingSteps([{ meta: roomTerms(meta, "GBP") }, {}])).toEqual([]);
    expect(cancellingSteps([])).toEqual([]);
  });

  it("a booking of several rooms says each thing once", () => {
    const pays = "Hotel Collects Payment From Expedia Virtual Card";
    const room = { meta: { ...roomTerms(meta, "GBP"), paymentInstruction: pays } };
    expect(
      bookingTerms([room, { ...room, meta: { ...room.meta, mealPlan: "Half board" } }]),
    ).toEqual({
      meals: ["Breakfast is included in the room rate.", "Half board"],
      ...{ promotions: ["genius rate"], paymentInstructions: [pays] },
      cancelling: [
        { from: "2020-11-09", until: "2020-11-11", amountMinor: 0 },
        { from: "2020-11-12", until: null, amountMinor: 15_300 },
      ],
    });
    expect(bookingTerms([{}, {}])).toEqual({
      ...{ meals: [], promotions: [], paymentInstructions: [], cancelling: [] },
    });
  });

  it("several rooms: on every day the sum of what each costs that day", () => {
    const day = fc.integer({ min: 1, max: 28 }).map((d) => `2027-03-${String(d).padStart(2, "0")}`);
    const steps = fc.uniqueArray(day, { minLength: 1, maxLength: 4 }).chain((days) =>
      fc
        .array(fc.integer({ min: 0, max: 50_000 }), {
          minLength: days.length,
          maxLength: days.length,
        })
        .map((amounts) =>
          [...days]
            .sort((a, b) => (a < b ? -1 : 1))
            .map((from, i) => ({
              ...{ from, amountMinor: amounts[i]! },
            })),
        ),
    );
    const on = (terms: Array<{ from: string; amountMinor: number }>, d: string) =>
      terms.findLast((s) => s.from <= d)?.amountMinor ?? 0;
    fc.assert(
      fc.property(fc.array(steps, { minLength: 1, maxLength: 3 }), day, (rooms, d) => {
        const all = cancellingSteps(rooms.map((cancelling) => ({ meta: { cancelling } })));
        expect(on(all, d)).toBe(rooms.reduce((sum, r) => sum + on(r, d), 0));
        // each step ends the day before the next begins, and changes something
        all.forEach((step, i) => {
          const next = all[i + 1];
          expect(step.until === null).toBe(next === undefined);
          if (next) {
            expect(step.until! < next.from).toBe(true);
            expect(step.amountMinor).not.toBe(next.amountMinor);
          }
        });
      }),
    );
  });
});
