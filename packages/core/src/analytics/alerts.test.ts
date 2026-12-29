import { describe, expect, it } from "vitest";
import { NOBODY_KNOWS } from "../operations/refund.js";
import { calendarUnreadable, doubleBooked, moneyNotBack } from "./alerts.js";

const LINK = { linkId: "l1", site: "Vrbo" };
const clash = (over: Partial<Parameters<typeof doubleBooked>[0]> = {}) =>
  doubleBooked({
    kind: "stays",
    key: "k",
    bookingId: "b2",
    propertyId: "p1",
    propertyTitle: "Casa Sol",
    bookings: ["b1", "b2"],
    guestsElsewhere: 0,
    calendar: null,
    nights: ["2027-02-12", "2027-02-13"],
    ...over,
  });

describe("two guests for the same nights (spec 06 §6.2b)", () => {
  it("leads to the stay that has to move, and counts everybody who has the nights", () => {
    const a = clash();
    expect(a).toMatchObject({ type: "double_booking", link: "/reservations/b2/move", key: "k" });
    expect(a.params).toEqual({
      place: "Casa Sol",
      stays: 2,
      dates: "2027-02-12,2027-02-13",
      bookings: "b1,b2",
    });
  });

  it("names the site that has the other guest, for only that site can let them go", () => {
    const a = clash({ bookings: ["b2"], guestsElsewhere: 1, calendar: LINK });
    expect(a.link).toBe("/reservations/b2/move");
    expect(a.params).toMatchObject({ stays: 2, bookings: "b2", site: "Vrbo", calendar: "l1" });
    expect(a.detail).toContain("Vrbo");
  });

  it("leads to the calendar when both guests are on other sites: nobody here can be moved", () => {
    const a = clash({ bookingId: null, bookings: [], guestsElsewhere: 2, calendar: LINK });
    expect(a.link).toBe("/channels/calendars/l1");
    expect(a.params).toMatchObject({ stays: 2, bookings: "" });
  });
});

describe("a calendar nobody can read (spec 06 §6.7a, LINK-6)", () => {
  it("is one alert for each calendar, whatever it is called this week", () => {
    const place = { propertyId: "p1", propertyTitle: "Casa Sol" };
    expect(calendarUnreadable({ ...LINK, ...place })).toMatchObject({
      type: "calendar_unreadable",
      key: "l1",
      severity: "warning",
      link: "/channels/calendars/l1",
      params: { place: "Casa Sol", site: "Vrbo" },
    });
  });
});

describe("money that did not go back to a guest (spec 10 PAY-9)", () => {
  const stuck = (over: Partial<Parameters<typeof moneyNotBack>[0]> = {}) =>
    moneyNotBack({
      key: "refund:y1",
      bookingId: "b1",
      propertyId: "p1",
      propertyTitle: "Casa Sol",
      amountMinor: 12_050,
      currency: "EUR",
      why: "charge_disputed",
      again: false,
      ...over,
    });

  it("leads to the stay it belongs to, and says in one word why", () => {
    const a = stuck();
    expect(a).toMatchObject({ key: "refund:y1", severity: "critical", link: "/reservations/b1" });
    expect(a.title).toBe("Casa Sol: €120.50 did not go back to a guest");
    expect(a.params).toEqual({
      place: "Casa Sol",
      minor: 12_050,
      currency: "EUR",
      why: "disputed",
      booking: "b1",
    });
    // whoever reads it knows that somebody is at it, or that nobody is
    expect(stuck({ why: "insufficient_funds", again: true }).params).toMatchObject({
      why: "balance",
      again: 1,
    });
  });

  it("sends somebody to look first where nobody knows, and to the list where there is no stay", () => {
    expect(stuck({ why: NOBODY_KNOWS }).detail).toMatch(/Look there first/);
    const none = stuck({ bookingId: null });
    expect(none.link).toBe("/financials#give-back");
    expect(none.params).not.toHaveProperty("booking");
  });
});
