import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  asWritten,
  commas,
  countryName,
  channelLabel,
  day,
  dayMonth,
  dayMonthNear,
  elapsed,
  exactMoney,
  languageItself,
  languageName,
  listed,
  money,
  nightRuns,
  nightsBetween,
  percent,
  shortStay,
  signed,
  stay,
  stayNear,
} from "./format";
import { placeName } from "./place";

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
  it("puts a sign in front of its figure, in Arabic too", () => {
    expect(signed(12, "12%")).toBe("+12%");
    expect(signed(-4000, money(4000, "EUR", "en"))).toBe("−€40");
    expect(signed(0, "0%")).toBe("0%");
    // what the locale's own format writes: two marks, the sign, the digits, the currency
    const own = new Intl.NumberFormat("ar", { style: "currency", currency: "EUR" }).format(-7.98);
    expect(exactMoney(-798, "EUR", "ar").replace("−", "-")).toBe(own);
    expect(money(-798, "EUR", "ar")).toBe("\u200f\u200e−7.98\u00a0€");
    expect(signed(798, money(798, "EUR", "ar"), "ar")).toBe("\u200f\u200e+7.98\u00a0€");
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
    // in Arabic onward is to the left
    expect(stay("2026-11-14", "2026-11-17", "ar")).toMatch(/14 ← .*17 /);
    expect(nightsBetween("2026-11-14", "2026-11-17")).toBe(3);
  });
  it("writes the first of a month as French does", () => {
    expect(day("2027-01-01", "fr")).toBe("ven. 1er janv.");
    expect(dayMonth("2027-01-11", "fr")).toBe("11 janv.");
    expect(stay("2027-01-01", "2027-01-03", "fr")).toBe("ven. 1er → dim. 3 janv.");
    expect(stay("2026-12-30", "2027-01-01", "fr")).toBe("mer. 30 déc. → ven. 1er janv.");
    expect(shortStay("2027-01-01", "2027-01-03", "fr")).toBe("1er–3 janv.");
    expect(shortStay("2026-12-30", "2027-01-01", "fr")).toBe("30 déc. – 1er janv.");
    expect(nightRuns(["2027-04-01", "2027-04-05"], "fr")).toBe("1er avr., 5 avr.");
    expect(stay("2027-01-01", "2027-01-03", "en")).toBe("Fri 1 → Sun 3 Jan");
  });
  it("says the year of a day only when it is another one", () => {
    expect(dayMonthNear("2026-03-06", "2026-12-28")).toBe("6 Mar");
    expect(dayMonthNear("2024-03-06", "2026-12-28")).toBe("6 Mar 2024");
    expect(dayMonthNear("2027-01-01", "2026-12-28", "fr")).toBe("1er janv. 2027");
    expect(stayNear("2026-11-14", "2026-11-17", "2026-12-28")).toBe("Sat 14 → Tue 17 Nov");
    expect(stayNear("2024-03-02", "2024-03-06", "2026-12-28")).toBe("Sat 2 → Wed 6 Mar 2024");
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
  it("spells a channel one way, however the channel manager wrote it", () => {
    for (const ota of ["AirBNB", "airbnb", "Airbnb"]) expect(channelLabel(ota)).toBe("Airbnb");
    for (const ota of ["BookingCom", "booking.com"]) expect(channelLabel(ota)).toBe("Booking.com");
    expect(channelLabel("homeaway")).toBe("Vrbo");
    expect(channelLabel("Hostelworld")).toBe("Hostelworld");
    for (const ours of ["walk_in", "staff", null])
      expect(channelLabel(ours, "En direct")).toBe("En direct");
  });
  it("joins a list and names a language as the reader would", () => {
    expect(listed(["a", "b", "c"], "en")).toBe("a, b and c");
    expect(listed(["a", "b"], "fr")).toBe("a et b");
    expect(listed([], "en")).toBe("");
    expect(listed(["Ana", "Rui"], "ar")).toBe("\u200f\u2068Ana\u2069 و\u2068Rui\u2069");
    expect(listed([], "ar")).toBe("");
    expect(commas(["Ana 8", "Rui 6"], "fr")).toBe("Ana 8, Rui 6");
    expect(commas(["Ana 8", "Rui 6"], "ar")).toBe("\u200f\u2068Ana 8\u2069، \u2068Rui 6\u2069");
    expect(languageName("fr", "en")).toBe("French");
    expect(languageName("fr", "fr")).toBe("français");
    expect([languageItself("fr"), languageItself("en")]).toEqual(["Français", "English"]);
  });
  it("keeps what a guest typed in its own direction inside a sentence of ours", () => {
    expect(asWritten(["Quiet room.", "Late arrival"])).toBe("Quiet room. · Late arrival");
    // one piece, so two English wishes on an Arabic page read on from left to right
    expect(asWritten(["Quiet room.", "Late arrival"], "ar")).toBe(
      "\u2068Quiet room. · Late arrival\u2069",
    );
    expect(asWritten(["غرفة هادئة"], "fr")).toBe("\u2068غرفة هادئة\u2069");
  });
  it("names a country as the reader would, and leaves alone what is no code", () => {
    expect(countryName("BR", "en")).toBe("Brazil");
    expect(countryName("br", "fr")).toBe("Brésil");
    expect(countryName("PT", "ar")).toBe("البرتغال");
    expect(countryName("Portugal", "en")).toBe("Portugal");
    expect(countryName("", "en")).toBe("");
  });
  it("names a place once when it has a single room", () => {
    expect(placeName("Alfama Loft", "Alfama Loft")).toBe("Alfama Loft");
    expect(placeName("Alfama Loft", null)).toBe("Alfama Loft");
    expect(placeName("Casa do Fado", "Room 3")).toBe("Casa do Fado · Room 3");
  });
  it("says consecutive nights as one run", () => {
    expect(nightRuns(["2027-03-15"], "en")).toBe("15 Mar");
    expect(nightRuns(["2027-03-15", "2027-03-16", "2027-03-17", "2027-03-26"], "en")).toBe(
      "15–17 Mar, 26 Mar",
    );
    expect(nightRuns(["2027-03-31", "2027-04-01"], "en")).toBe("31 Mar – 1 Apr");
    expect(nightRuns(["2027-03-15", "2027-03-16"], "fr")).toBe("15–16 mars");
    expect(nightRuns([], "en")).toBe("");
  });
});
