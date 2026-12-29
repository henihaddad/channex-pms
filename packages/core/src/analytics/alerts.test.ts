import { describe, expect, it } from "vitest";
import { calendarUnreadable, doubleBooked } from "./alerts.js";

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
