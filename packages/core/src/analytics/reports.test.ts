import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_LANGUAGES,
  csvText,
  DateRange,
  LocalDate,
  USUAL_COMMISSION,
  xlsx,
} from "../index.js";
import { REPORT_PERIODS } from "./periods.js";
import {
  cellText,
  daysBetween,
  isFigure,
  periodText,
  reportCsv,
  reportWorkbook,
  sortRows,
} from "./report-text.js";
import { reportWords } from "./report-words/index.js";
import {
  columnKind,
  isReportKey,
  REPORT_KEYS,
  REPORT_WORDS,
  REPORTS,
  reportTable,
  type Cell,
  type CellKind,
  type ReportRow,
} from "./reports.js";

/** Thin and no-break spaces differ between the versions of ICU. */
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ").replace(/[\u200e\u200f\u061c]/g, "");

describe("the report catalogue", () => {
  it("opens every report with a period it offers, once each, and mails one that exists", () => {
    for (const key of REPORT_KEYS) {
      const r = REPORTS[key];
      expect(r.periods.length, key).toBeGreaterThan(1);
      expect(new Set(r.periods).size, key).toBe(r.periods.length);
      expect(new Set(r.columns).size, key).toBe(r.columns.length);
      for (const p of Object.values(r.mailed)) expect(REPORT_PERIODS).toContain(p);
    }
    expect(isReportKey("city_tax")).toBe(true);
    expect(isReportKey("toString")).toBe(false);
    expect(isReportKey(null)).toBe(false);
  });

  it("asks for the permission of money wherever money leaves the house", () => {
    const money = REPORT_KEYS.filter((k) => REPORTS[k].permission === "report:read_financial");
    expect(money.sort()).toEqual(
      REPORT_KEYS.filter((k) => REPORTS[k].group === "financial").sort(),
    );
  });

  it("says everything in every language, without a word left over from another", () => {
    const keys = (o: object): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        typeof v === "string" ? [k] : keys(v as object).map((x) => `${k}.${x}`),
      );
    const texts = (o: object): string[] =>
      Object.values(o).flatMap((v) => (typeof v === "string" ? [v] : texts(v as object)));
    const en = reportWords("en");
    for (const language of ACCOUNT_LANGUAGES) {
      const say = reportWords(language);
      expect(keys(say).sort()).toEqual(keys(en).sort());
      expect(texts(say).filter((t) => !t.trim())).toEqual([]);
      expect(texts(say).filter((t) => t.includes("${"))).toEqual([]);
      const names = REPORT_KEYS.map((k) => say.reports[k].name);
      expect(new Set(names).size, language).toBe(names.length);
      for (const w of REPORT_WORDS) expect(say.words[w]).toBeTruthy();
    }
    // Arabic is written in Arabic letters, except for the names of channels and an abbreviation
    for (const text of texts(reportWords("ar")).filter((t) => !t.startsWith("{")))
      expect(text, text).toMatch(/[\u0600-\u06ff]/);
    // a French text never has the typewriter's apostrophe, nor a colon without its space
    for (const text of texts(reportWords("fr"))) {
      expect(text).not.toContain("'");
      expect(text).not.toMatch(/[^\u00a0]:/);
    }
  });

  it("names the commissions it estimates with", () => {
    const rates = Object.values(USUAL_COMMISSION).flatMap((r) => r.map((x) => x.bps / 100));
    expect(rates).toHaveLength(5);
    for (const language of ACCOUNT_LANGUAGES) {
      const text = plain(reportWords(language).reports.channel_performance.counted);
      const said = [...text.matchAll(/(\d+(?:[.,]\d+)?) ?%/g)].map((m) =>
        Number(m[1]!.replace(",", ".")),
      );
      expect(said.sort(), language).toEqual([...rates].sort());
      expect(text).toMatch(/2026/);
    }
  });

  it("falls back to English for a language it is not written in", () => {
    const { total } = reportWords("en");
    expect(reportWords("fr-CA").direct).toBe(reportWords("fr").direct);
    for (const other of ["pt", "", null, undefined, "toString"])
      expect(reportWords(other).total, String(other)).toBe(total);
    expect(reportWords("ar").total).not.toBe(total);
  });
});

describe("a report's table", () => {
  it("names the currency of every line as soon as there are two", () => {
    const one = reportTable("daily_revenue", {
      rows: [{ values: { day: "2026-12-27", property: "Foz", revenue: 12_000 }, currency: "EUR" }],
      totals: [{ values: { revenue: 12_000 }, currency: "EUR" }],
    });
    expect(one.columns).toEqual([...REPORTS.daily_revenue.columns]);
    expect(one.rows[0]!.cells.slice(0, 3)).toEqual(["2026-12-27", "Foz", 12_000]);
    // what a runner does not know is empty, never zero
    expect(one.rows[0]!.cells.slice(3)).toEqual([null, null, null, null]);

    const two = reportTable("daily_revenue", {
      rows: [
        { values: { day: "2026-12-27", property: "Foz", revenue: 12_000 }, currency: "EUR" },
        { values: { day: "2026-12-27", property: "Sousse", revenue: 180_000 }, currency: "TND" },
      ],
    });
    expect(two.columns[0]).toBe("currency");
    expect(two.rows.map((r) => r.cells[0])).toEqual(["EUR", "TND"]);
  });

  it("writes every kind of cell in the reader's language", () => {
    const en = (kind: CellKind, cell: Cell, currency: string | null) =>
      plain(cellText(kind, cell, currency, "en"));
    expect(en("day", "2026-11-14", null)).toBe("Sat 14 Nov 2026");
    expect(en("month", "2026-11", null)).toBe("November 2026");
    expect(en("count", 12_345, null)).toBe("12,345");
    expect(en("decimal", 9.25, null)).toBe("9.3");
    expect(en("minutes", 12, null)).toBe("12 mins");
    expect(en("minutes", 80, null)).toBe("1 hr 20 mins");
    expect(en("minutes", 60 * 24 * 3, null)).toBe("3 days");
    expect(en("money", 123_450, "EUR")).toBe("€1,234.50");
    expect(en("money", 123_450, "TND")).toBe("TND 123.450");
    expect(en("money", -9_000, "JPY")).toBe("−JP¥9,000");
    expect(en("share", 8_241, null)).toBe("82.4%");
    expect(en("change", 1_200, null)).toBe("+12.0%");
    expect(en("change", -750, null)).toBe("−7.5%");
    expect(en("channel", "booking_com", null)).toBe("Booking.com");
    expect(en("channel", "hopper_homes", null)).toBe("Hopper Homes");
    expect(en("country", "FR", null)).toBe("France");
    expect(en("country", null, null)).toBe("Not known");
    expect(en("word", "credit_note", null)).toBe("Credit note");
    expect(en("word", "something_new", null)).toBe("something new");
    expect(en("text", null, null)).toBe("");
    const fr = (kind: "month" | "money" | "share" | "channel" | "country", cell: string | number) =>
      plain(cellText(kind, cell, "EUR", "fr"));
    expect(fr("month", "2026-08")).toBe("Août 2026");
    expect(fr("money", 123_450)).toBe("1 234,50 €");
    expect(fr("share", 8_241)).toBe("82,4 %");
    expect(fr("country", "DE")).toBe("Allemagne");
    expect(cellText("channel", "direct", null, "ar")).toBe("مباشر");
    expect(isFigure("money")).toBe(true);
    expect(isFigure("word")).toBe(false);
  });

  it("names a period as short as it can be said", () => {
    const text = (first: string, last: string, language: "en" | "fr" = "en") =>
      plain(periodText(daysBetween(first, last), language));
    expect(text("2026-12-27", "2026-12-27")).toBe("Sun 27 December 2026");
    expect(text("2026-12-01", "2026-12-31")).toBe("December 2026");
    expect(text("2026-01-01", "2026-12-31")).toBe("2026");
    expect(text("2026-10-01", "2026-12-31")).toBe("October – December 2026");
    expect(text("2026-12-03", "2026-12-16")).toBe("3–16 December 2026");
    expect(text("2026-08-01", "2026-08-31", "fr")).toBe("Août 2026");
    expect(text("2026-08-01", "2026-08-01", "fr")).toBe("Sam. 1er août 2026");
    expect(text("2026-08-01", "2026-08-05", "fr")).toBe("1er–5 août 2026");
    expect(() => daysBetween("2026-12-02", "2026-12-01")).toThrow(RangeError);
  });

  const amounts = reportTable("daily_revenue", {
    rows: [
      { values: { day: "2026-12-01", property: "Zoé", revenue: 500 }, currency: "EUR" },
      { values: { day: "2026-12-02", property: "élan", revenue: null }, currency: "EUR" },
      { values: { day: "2026-12-03", property: "Emir", revenue: 900_000 }, currency: "TND" },
      { values: { day: "2026-12-04", property: "Azur", revenue: 700 }, currency: "EUR" },
    ],
  });

  it("sorts by any column, empty cells last and one currency at a time", () => {
    const of = (column: "property" | "revenue" | "day", down: boolean) =>
      sortRows(amounts, { column, down }, "fr").map((r) => r.cells[2]);
    expect(of("property", false)).toEqual(["Azur", "élan", "Emir", "Zoé"]);
    expect(of("property", true)).toEqual(["Zoé", "Emir", "élan", "Azur"]);
    expect(of("revenue", true)).toEqual(["Azur", "Zoé", "élan", "Emir"]);
    expect(of("revenue", false)).toEqual(["Zoé", "Azur", "élan", "Emir"]);
    expect(of("day", true)[0]).toBe("Azur");
    // a column the report does not have leaves the rows as they are
    expect(sortRows(amounts, { column: "owner", down: false }, "fr")).toBe(amounts.rows);
  });

  it("loses no row by sorting, whatever is in it", () => {
    const row = fc.record({
      values: fc.record({
        day: fc.constantFrom("2026-12-01", "2026-12-02", "2027-01-01"),
        property: fc.option(fc.string(), { nil: null }),
        revenue: fc.option(fc.integer({ min: -9_999, max: 9_999 }), { nil: null }),
      }),
      currency: fc.constantFrom("EUR", "TND", "JPY"),
    });
    let mixed = 0;
    fc.assert(
      fc.property(
        fc.array(row, { maxLength: 30 }),
        fc.constantFrom("day", "property", "revenue"),
        fc.boolean(),
        (rows, column, down) => {
          const table = reportTable("daily_revenue", { rows });
          if (table.columns[0] === "currency") mixed += 1;
          const sorted = sortRows(table, { column, down }, "en");
          expect(new Set(sorted)).toEqual(new Set(table.rows));
          expect(sorted).toHaveLength(rows.length);
          const at = table.columns.indexOf(column);
          const pairs = sorted.slice(1).map((r, i) => [sorted[i]!, r] as [ReportRow, ReportRow]);
          for (const [a, b] of pairs) {
            if (columnKind(column) !== "money" || a.currency !== b.currency) continue;
            if (a.cells[at] === null) expect(b.cells[at]).toBeNull();
            else if (b.cells[at] !== null)
              expect(Math.sign(Number(a.cells[at]) - Number(b.cells[at]))).not.toBe(down ? -1 : 1);
          }
        },
      ),
      { numRuns: 200 },
    );
    expect(mixed).toBeGreaterThan(80);
  });
});

describe("a report as a file", () => {
  const table = reportTable("commission_reconciliation", {
    rows: [
      {
        values: {
          arrival: "2026-12-27",
          property: 'Casa "Foz", Porto',
          channel: "airbnb",
          reference: "=HMX1",
          total: 24_900,
          commission: 3_860,
          commission_share: 1_550,
          commission_basis: "estimated",
        },
        currency: "EUR",
      },
    ],
    totals: [{ values: { total: 24_900, commission: 3_860 }, currency: "EUR" }],
  });

  it("is plain data as CSV: names on top, no totals, and the currency always said", () => {
    const text = csvText(reportCsv(table, "en"));
    expect(text).toBe(
      '\uFEFFArrival,Property,Channel,Reservation,Total,Commission,"Commission, % of price",Commission is,Currency\r\n' +
        '2026-12-27,"Casa ""Foz"", Porto",Airbnb,\'=HMX1,249.00,38.60,15.5%,Estimated,EUR\r\n',
    );
    expect(reportCsv(table, "fr")[0]!.slice(0, 3)).toEqual(["Arrivée", "Hébergement", "Canal"]);
    // no amounts, no currency
    expect(
      reportCsv(
        reportTable("guest_repeat", { rows: [{ values: { guest: "Ana", stays: 2 } }] }),
        "en",
      ),
    ).toEqual([
      ["Guest", "Stays", "Nights", "First stay", "Latest stay"],
      ["Ana", 2, "", "", ""],
    ]);
  });

  it("is a workbook with real dates and amounts, the totals and what it is about", () => {
    const book = reportWorkbook(table, "en", {
      period: DateRange.of(LocalDate.parse("2026-12-01"), LocalDate.parse("2027-01-01")),
      property: null,
      madeOn: "2026-12-28",
    });
    const [list, about] = book.sheets;
    expect(list!.header.at(-1)).toBe("Currency");
    expect(list!.rows[0]!.slice(0, 5)).toEqual([
      { date: "2026-12-27", format: "day" },
      { text: 'Casa "Foz", Porto' },
      { text: "Airbnb" },
      { text: "=HMX1" },
      { number: "249.00", format: "amount", decimals: 2 },
    ]);
    expect(list!.footer[0]![0]).toEqual({ text: "Total", bold: true });
    expect(list!.footer[0]![4]).toEqual({
      number: "249.00",
      format: "amount",
      decimals: 2,
      bold: true,
    });
    expect(about!.rows.map((r) => (r[1] as { text: string }).text)).toEqual([
      "Commission per reservation",
      "December 2026",
      "All properties",
      "Mon 28 Dec 2026",
      reportWords("en").reports.commission_reconciliation.counted,
    ]);
    expect(
      reportWorkbook(table, "ar", {
        period: daysBetween("2026-12-01", "2026-12-02"),
        property: "Foz",
        madeOn: "2026-12-28",
      }).rightToLeft,
    ).toBe(true);
    expect(xlsx(book).length).toBeGreaterThan(2_000);
  });
});
