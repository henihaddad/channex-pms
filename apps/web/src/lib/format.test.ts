import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  channelLabel,
  day,
  dayClock,
  elapsed,
  fromTo,
  longDate,
  money,
  nightsBetween,
  percent,
  signed,
  stay,
} from "./format";

describe("format", () => {
  it("writes money as the design does", () => {
    expect(money(8000, "EUR", "en")).toBe("€80");
    expect(money(8050, "EUR", "en")).toBe("€80.50");
    expect(money(164000, "EUR", "en")).toBe("€1,640");
    expect(money(45000, "ZAR", "en")).toBe("ZAR\u00a0450");
    expect(money(-2500, "GBP", "en")).toBe("−£25");
    expect(money(-8050, "EUR", "fr")).toBe("−80,50\u00a0€");
    expect(money(null, "EUR", "en")).toBe("—");
  });
  it("keeps the sign in front of the number where the line runs right to left", () => {
    // exactly where Intl puts a hyphen
    const intl = new Intl.NumberFormat("ar", { style: "currency", currency: "EUR" });
    const expected = intl.format(-200.5).replace("-", "−");
    expect(money(-20050, "EUR", "ar")).toBe(expected);
    expect(signed("−", money(20050, "EUR", "ar"), "ar")).toBe(expected);
    expect(signed("+", money(5000, "EUR", "en"), "en")).toBe("+€50");
  });
  it("writes money in the viewer's locale with the currency's own exponent", () => {
    expect(money(8050, "EUR", "fr")).toBe("80,50\u00a0€");
    expect(money(8000, "EUR", "fr")).toBe("80\u00a0€");
    expect(money(12000, "JPY", "en")).toBe("¥12,000");
    expect(money(12500, "TND", "en")).toBe("TND\u00a012.500");
    expect(money(12000, "TND", "en")).toBe("TND\u00a012");
  });
  it("never loses the minor units it was given", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000 }), (minor) => {
        const digits = Number(money(minor, "EUR", "en").replace(/[^0-9]/g, ""));
        expect(digits).toBe(minor % 100 === 0 ? minor / 100 : minor);
      }),
    );
  });
  it("writes percentages and dates", () => {
    expect(percent(0.824)).toBe("82%");
    expect(percent(25, { ratio: false })).toBe("25%");
    expect(day("2026-11-14")).toBe("Sat 14 Nov");
    expect(stay("2026-11-14", "2026-11-17")).toMatch(/14 → .* 17 Nov$/);
    expect(stay("2026-11-30", "2026-12-02")).toMatch(/30 Nov → .* 2 Dec$/);
    expect(stay("2026-11-14", "2026-11-17", "ar")).toMatch(/14 ← /);
    expect(nightsBetween("2026-11-14", "2026-11-17")).toBe(3);
  });
  it("writes the first of a month as French does", () => {
    expect(day("2027-01-01", "fr")).toBe("ven. 1er janv.");
    expect(longDate("2027-01-01", "fr")).toBe("1er janvier 2027");
    expect(stay("2027-01-01", "2027-01-03", "fr")).toBe("ven. 1er → dim. 3 janv.");
    expect(stay("2026-12-30", "2027-01-01", "fr")).toBe("mer. 30 déc. → ven. 1er janv.");
    expect(stay("2027-01-01", "2027-01-03", "en")).toBe("Fri 1 → Sun 3 Jan");
  });
  it("points from the first to the second in the direction the line runs", () => {
    expect(fromTo("4 Dec", "9 Dec")).toBe("4 Dec → 9 Dec");
    expect(fromTo("4", "9", "ar")).toBe("4 ← 9");
  });
  it("puts an instant on the clock of the place, also when a channel leaves the zone out", () => {
    expect(dayClock("2026-10-04T13:00:00.000Z", "Europe/Paris")).toBe("4 Oct 15:00");
    expect(dayClock("2026-10-04T23:30:00Z", "Europe/Paris")).toBe("5 Oct 01:30");
    expect(dayClock("2026-10-04T13:00:00.705728", "Europe/Paris")).toBe("4 Oct 15:00");
    expect(dayClock("2026-10-04 13:00:00+00", "Europe/Paris")).toBe("4 Oct 15:00");
  });
  it("writes elapsed time", () => {
    const now = new Date("2026-11-08T12:00:00Z");
    expect(elapsed("2026-11-08T11:48:00Z", now)).toBe("12 mins");
    expect(elapsed("2026-11-08T10:48:00Z", now)).toBe("1 hr 12 mins");
    expect(elapsed("2026-11-05T12:00:00Z", now)).toBe("3 days");
  });
});

describe("money without a currency", () => {
  it("shows the number instead of throwing", () => {
    expect(money(8050, "", "en")).toBe("80.5");
  });
});

describe("where a booking came from", () => {
  it("is Direct for everything of our own, and a channel by its name", () => {
    for (const own of [null, "", "direct", "staff", "phone", "walk_in", "booking_engine"])
      expect(channelLabel(own, "Direct")).toBe("Direct");
    expect(channelLabel("BookingCom")).toBe("Booking.com");
    expect(channelLabel("AirBNB")).toBe("Airbnb");
    expect(channelLabel("Agoda")).toBe("Agoda");
  });
});
