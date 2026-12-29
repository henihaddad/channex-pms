import { describe, expect, it } from "vitest";
import { LocalDate, REPORT_KEYS, REPORTS } from "@pms/core";
import {
  chosenDays,
  MOST_DAYS,
  nextSort,
  overviewAddress,
  overviewHref,
  reportAddress,
  reportFileHref,
  reportHref,
} from "./report-address";

const today = LocalDate.parse("2026-12-28");
const read = (href: string) => Object.fromEntries(new URL(href, "http://x").searchParams);

describe("the address of a report", () => {
  it("opens with the days the report is mostly asked for", () => {
    for (const key of REPORT_KEYS) {
      const a = reportAddress(key, {}, today);
      expect(a.preset).toBe(REPORTS[key].periods[0]);
      expect(reportHref(key, a)).toBe(`/reports/${key}`);
    }
  });

  it("says the same when it is read back", () => {
    const property = "01a2b936-92f9-7688-8098-270f27d4fb6a";
    for (const said of [
      { period: "last_month", sort: "revenue.desc" },
      { from: "2026-11-03", to: "2026-11-16", property, all: "1", wide: "1" },
      { period: "next_7", property, sort: "property.asc" },
      {},
    ]) {
      const a = reportAddress("kpi_summary", said, today);
      const again = reportAddress("kpi_summary", read(reportHref("kpi_summary", a)), today);
      expect({ ...again, period: again.period.toString() }).toEqual({
        ...a,
        period: a.period.toString(),
      });
    }
  });

  it("holds both days somebody chose, whichever they wrote first", () => {
    expect(chosenDays("2026-11-01", "2026-11-30")?.nights()).toBe(30);
    expect(chosenDays("2026-11-30", "2026-11-01")?.toString()).toBe(
      chosenDays("2026-11-01", "2026-11-30")?.toString(),
    );
    expect(chosenDays("2026-11-30", undefined)?.nights()).toBe(1);
    expect(chosenDays("2026-02-30", "2026-03-01")).toBeNull();
    expect(chosenDays("yesterday", "today")).toBeNull();
    const first = LocalDate.parse("2020-01-01");
    const long = (days: number) =>
      chosenDays(first.toString(), first.plusDays(days - 1).toString());
    expect(long(MOST_DAYS)?.nights()).toBe(MOST_DAYS);
    expect(long(MOST_DAYS + 1)).toBeNull();
  });

  it("writes the days on the page out when somebody wants to choose their own", () => {
    const a = reportAddress("city_tax", {}, today);
    const own = reportHref("city_tax", { ...a, preset: null });
    expect(own).toBe("/reports/city_tax?from=2026-11-01&to=2026-11-30");
    const chosen = reportAddress("city_tax", read(own), today);
    expect([chosen.preset, chosen.period.toString()]).toEqual([null, a.period.toString()]);
  });

  it("leaves out what is not a period or a column of this report, but never a property", () => {
    const a = reportAddress(
      "arrivals",
      { period: "last_century", property: "01a2becd-b9e8", sort: "revenue.desc" },
      today,
    );
    expect([a.preset, a.propertyId, a.sort]).toEqual(["today", "01a2becd-b9e8", null]);
  });

  it("writes the days of a file out", () => {
    const a = reportAddress("daily_revenue", { period: "last_month", sort: "day.desc" }, today);
    expect(reportFileHref("daily_revenue", "xlsx", a)).toBe(
      "/api/v1/reports/daily_revenue.xlsx?from=2026-11-01&to=2026-11-30&sort=day.desc",
    );
  });

  it("puts large numbers first, words from A, and turns round at the second press", () => {
    expect(nextSort("revenue", null)).toEqual({ column: "revenue", down: true });
    expect(nextSort("revenue", { column: "revenue", down: true }).down).toBe(false);
    expect(nextSort("property", { column: "revenue", down: true })).toEqual({
      column: "property",
      down: false,
    });
  });

  it("reads and writes the address of the front page the same way", () => {
    expect(overviewHref(overviewAddress({}, today))).toBe("/reports");
    const property = "01a2b936-92f9-7688-8098-270f27d4fb6a";
    for (const said of [
      { period: "last_12_months", property, currency: "TND" },
      { from: "2026-11-03", to: "2026-11-16" },
    ])
      expect(read(overviewHref(overviewAddress(said, today)))).toEqual(said);
    expect(overviewAddress({ currency: "euro" }, today).currency).toBeNull();
  });
});
