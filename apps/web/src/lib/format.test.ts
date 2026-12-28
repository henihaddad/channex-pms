import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  clock,
  colon,
  day,
  dayMonthYear,
  dayMonthYearInText,
  dayThere,
  asWritten,
  dotted,
  elapsed,
  exactMoney,
  instant,
  longDay,
  moment,
  money,
  nightsBetween,
  percent,
  roughMoney,
  signedMoney,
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
    expect(nightsBetween("2026-11-14", "2026-11-17")).toBe(3);
  });
  it("rounds an amount to read at a glance, in the currency's own units", () => {
    expect(roughMoney(124_049, "EUR", "en")).toBe("€1,240");
    expect(roughMoney(850, "EUR", "en")).toBe("€8.50");
    expect(roughMoney(-124_051, "EUR", "en")).toBe("−€1,241");
    expect(roughMoney(12_345, "JPY", "en")).toBe("¥12,345");
    expect(roughMoney(45_900, "TND", "en")).toBe("TND\u00a046");
  });
  it("starts a day that stands by itself with a capital", () => {
    expect(longDay("2026-12-27")).toBe("Sunday 27 December");
    expect(longDay("2026-12-27", "fr")).toBe("Dimanche 27 décembre");
  });
  it("says the year only of another year, and ends no French sentence with two dots", () => {
    const today = "2026-12-28";
    expect(dayMonthYear("2026-09-11", today, "fr")).toBe("11 sept.");
    expect(dayMonthYearInText("2026-09-11", today, "fr")).toBe("11 septembre");
    expect(dayMonthYearInText("2024-09-11", today, "fr")).toBe("11 sept. 2024");
    expect(dayMonthYearInText("2026-05-11", today, "fr")).toBe("11 mai");
    expect(dayMonthYearInText("2024-09-11", today, "en")).toBe("11 Sept 2024");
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

describe("instant", () => {
  const iso = (x: string) => instant(x).toISOString();

  it("reads the same moment however it was written down", () => {
    const at = "2026-12-27T15:00:00.000Z";
    for (const written of [
      "2026-12-27T15:00:00Z",
      "2026-12-27T15:00:00.000Z",
      "2026-12-27 15:00:00+00",
      "2026-12-27 15:00:00.000000+00",
      // the provider means UTC without saying so
      "2026-12-27T15:00:00.000000",
      "2026-12-27T16:00:00+01:00",
      "2026-12-27 10:00:00-05",
      "2026-12-27 20:30:00+05:30",
      "2026-12-27T20:30:00+0530",
    ])
      expect(iso(written)).toBe(at);
    expect(iso("2026-12-27")).toBe("2026-12-27T00:00:00.000Z");
  });

  it("tells the day and the time where the property is, not in UTC", () => {
    const late = instant("2026-07-14 23:30:00+00");
    expect(dayThere(late, "Europe/Lisbon")).toBe("2026-07-15");
    expect(dayThere(late, "America/New_York")).toBe("2026-07-14");
    expect(clock(late.toISOString(), "Europe/Lisbon")).toBe("00:30");
    expect(moment("2026-07-14 23:30:00+00", "Europe/Lisbon")).toBe("15 Jul 00:30");
  });

  it("gives back every moment it is told in any of these ways", () => {
    fc.assert(
      fc.property(
        fc.date({
          min: new Date("2000-01-01T00:00:00Z"),
          max: new Date("2100-01-01T00:00:00Z"),
          noInvalidDate: true,
        }),
        (d) => {
          const text = d.toISOString();
          expect(iso(text)).toBe(text);
          expect(iso(text.replace("T", " ").replace("Z", "+00"))).toBe(text);
          expect(iso(text.replace("Z", ""))).toBe(text);
        },
      ),
    );
  });
});

describe("Arabic among Latin names", () => {
  const isolated = (s: string) => `\u2068${s}\u2069`;

  it("keeps what somebody typed in its own direction inside a sentence of ours", () => {
    expect(asWritten("en", "Quiet room.", "Late arrival")).toBe("Quiet room. · Late arrival");
    // one piece, so two English wishes on an Arabic page read on from left to right
    expect(asWritten("ar", "Quiet room.", "Late arrival")).toBe(
      "\u2068Quiet room. · Late arrival\u2069",
    );
    expect(asWritten("fr", "غرفة هادئة")).toBe("\u2068غرفة هادئة\u2069");
  });
  it("keeps each fact of a line in its own direction", () => {
    expect(dotted("en", "Direct", null, "20 Oct", false, "OB-30FF3A")).toBe(
      "Direct · 20 Oct · OB-30FF3A",
    );
    expect(dotted("ar", "Direct", undefined, "20 أكتوبر")).toBe(
      `${isolated("Direct")} · ${isolated("20 أكتوبر")}`,
    );
  });
  it("runs a line inside a line from the right, or its facts change places", () => {
    const from = dotted("ar", "سويسرا", "يتحدث الألمانية");
    expect(dotted("ar", from, "Chiado Loft")).toBe(
      `\u2067${from}\u2069 · ${isolated("Chiado Loft")}`,
    );
    expect(dotted("en", dotted("en", "Switzerland", "speaks German"), "Chiado Loft")).toBe(
      "Switzerland · speaks German · Chiado Loft",
    );
  });
  it("points from the first day to the last the way the language is read", () => {
    expect(stay("2026-10-20", "2026-10-22", "en")).toBe("Tue 20 → Thu 22 Oct");
    expect(stay("2026-10-20", "2026-10-22", "ar")).toContain("←");
  });
  it("writes the sign in front of the digits in every language", () => {
    expect(signedMoney(800, "EUR", "en")).toBe("+€8.00");
    expect(signedMoney(-3260, "EUR", "en")).toBe("−€32.60");
    expect(signedMoney(0, "EUR", "en")).toBe("€0.00");
    expect(signedMoney(-800, "EUR", "fr").replace(/\s/g, " ")).toBe("−8,00 €");
    // the left-to-right mark keeps the sign with its number in a line read from the right
    expect(signedMoney(800, "EUR", "ar")).toContain("\u200e+8.00");
    expect(exactMoney(-800, "EUR", "ar")).toContain("\u200e−8.00");
  });
  it("puts a no-break space before a French colon only", () => {
    expect([colon("en"), colon("fr"), colon("ar")]).toEqual([": ", "\u00a0: ", ": "]);
  });
});
