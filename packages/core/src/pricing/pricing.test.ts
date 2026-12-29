import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseRateImportCsv } from "./csv.js";
import { matchListings } from "./match.js";
import { importRates, planRateImport, railBreach } from "./service.js";
import { FakeRateImportProvider } from "./fake.js";
import { LocalDate, type RateImportRow, type RestrictionValues } from "../index.js";

const NOW = "2026-10-01T09:00:00Z";
const base = {
  mapping: new Map([["L1", "rp1"]]),
  horizonEnd: "2027-09-30",
  nowIso: NOW,
  today: NOW.slice(0, 10),
};
const row = (
  date: string,
  priceMinor: number,
  over: Partial<RateImportRow> = {},
): RateImportRow => ({
  date,
  listingRef: "L1",
  priceMinor,
  ...over,
});
const cells = (entries: Array<[string, RestrictionValues]>) => new Map(entries);

describe("reading what an engine exported (spec 06 §6.7)", () => {
  it("takes a comma for a decimal mark where the file separates with semicolons", () => {
    const file = "Date;Prix;Séjour min\n2026-10-04;210,50;2\n2026-10-05;1.210,50;";
    expect(parseRateImportCsv(file, "EUR")).toEqual({
      rows: [
        { date: "2026-10-04", listingRef: "", priceMinor: 21050, minStay: 2 },
        { date: "2026-10-05", listingRef: "", priceMinor: 121050 },
      ],
      problems: [],
      unread: [],
      columns: { date: "Date", price: "Prix", minStay: "Séjour min" },
    });
  });

  it("reads dates as people write them, once the file says which number is the day", () => {
    const nights = (...dates: string[]) => {
      const r = parseRateImportCsv(
        ["date;price", ...dates.map((d) => `${d};90`)].join("\n"),
        "EUR",
      );
      return [r.rows.map((x) => x.date), r.unread.map((x) => [x.problem, x.couldBe])];
    };
    // the 26th can only be a day, so the 4th of October is one too
    expect(nights("04/10/2026", "26/10/2026")).toEqual([["2026-10-04", "2026-10-26"], []]);
    expect(nights("10/04/2026", "10/26/2026")).toEqual([["2026-10-04", "2026-10-26"], []]);
    expect(nights("04.10.2026", "2026/10/05", "10/10/2026")).toEqual([
      ["2026-10-04", "2026-10-05", "2026-10-10"],
      [],
    ]);
    // nothing says it, or two dates disagree: nobody guesses
    const either = ["order", ["2026-10-04", "2026-04-10"]];
    expect(nights("04/10/2026")).toEqual([[], [either]]);
    expect(nights("04/10/2026", "26/10/2026", "10/26/2026")[1]).toEqual([
      either,
      ["date", undefined],
      ["date", undefined],
    ]);
    expect(nights("31/02/2026", "2026-02-31", "4 Oct 2026", "26/10/26")).toEqual([
      [],
      Array.from({ length: 4 }, () => ["date", undefined]),
    ]);
  });

  it("finds the same night whatever order and separator a file uses", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.integer({ min: 0, max: 700 }).map((d) => LocalDate.parse("2026-10-01").plusDays(d)),
          { minLength: 13, maxLength: 60, selector: (d) => d.toString() },
        ),
        fc.constantFrom("ymd", "dmy", "mdy"),
        fc.constantFrom(";", ",", "\t"),
        (nights, order, mark) => {
          const written = nights.map((n) => {
            const [y, m, d] = n.toString().split("-");
            return order === "ymd"
              ? `${y}-${m}-${d}`
              : order === "dmy"
                ? `${d}/${m}/${y}`
                : `${m}/${d}/${y}`;
          });
          const text = [`date${mark}price`, ...written.map((w) => `${w}${mark}90`)].join("\r\n");
          const r = parseRateImportCsv(text, "EUR");
          const settled = order === "ymd" || nights.some((n) => n.day > 12);
          expect(r.rows.map((x) => x.date)).toEqual(
            nights.filter((n) => settled || n.day === n.month).map(String),
          );
          expect(r.unread.every((u) => u.problem === "order")).toBe(true);
        },
      ),
    );
  });

  it("reads prices in the property's currency", () => {
    const price = (text: string, currency: string) =>
      parseRateImportCsv(`date,price\n2026-10-04,"${text}"`, currency).rows[0]?.priceMinor;
    expect(price("120.50", "EUR")).toBe(12050);
    expect(price("1.200,00", "EUR")).toBe(120000);
    expect(price("€120.99", "EUR")).toBe(12099);
    // the same figure: twelve thousand yen, and a hundred and twenty and a half dinars
    expect(price("12000", "JPY")).toBe(12000);
    expect(price("120.500", "TND")).toBe(120500);
    expect(price("120.500", "EUR")).toBe(12050000);
  });

  it("takes a rate plan for a listing", () => {
    const { rows } = parseRateImportCsv("date,rate_plan,rate\n2026-10-04,Standard,90", "EUR");
    expect(rows).toEqual([{ date: "2026-10-04", listingRef: "Standard", priceMinor: 9000 }]);
  });

  it("matches columns by alias and reports every unusable line with its number", () => {
    const csv = [
      "Date,Listing ID,Recommended Price,Min Stay",
      "2026-10-04,L1,120.00,2",
      "2026-10-05,L1,€130,",
      "04/10/2026,L1,120,",
      "2026-10-06,L1,not-a-price,",
      "2026-10-07,L1,-5,",
      "2026-10-08,L1,100,0",
      "2026-10-04,L1,999,",
    ].join("\n");
    const r = parseRateImportCsv(csv, "EUR");
    expect(r.columns).toEqual({
      date: "Date",
      listingRef: "Listing ID",
      price: "Recommended Price",
      minStay: "Min Stay",
    });
    expect(r.rows).toEqual([
      { date: "2026-10-04", listingRef: "L1", priceMinor: 12000, minStay: 2 },
      { date: "2026-10-05", listingRef: "L1", priceMinor: 13000 },
    ]);
    expect(r.unread).toEqual([
      { line: 4, problem: "order", text: "04/10/2026", couldBe: ["2026-10-04", "2026-04-10"] },
      { line: 5, problem: "price", text: "not-a-price" },
      { line: 6, problem: "price", text: "-5" },
      { line: 7, problem: "min_stay", text: "0" },
      { line: 8, problem: "twice", text: "2026-10-04 (L1)" },
    ]);
  });

  it("says plainly when the file is not a rate export", () => {
    expect(parseRateImportCsv("", "EUR").problems).toEqual(["empty"]);
    expect(parseRateImportCsv("foo,bar\n1,2", "EUR").problems).toEqual(["no_date", "no_price"]);
    expect(parseRateImportCsv("date,notes\n2026-10-04,hi", "EUR").problems).toEqual(["no_price"]);
  });
});

describe("guard rails are absolute (YR-2)", () => {
  it("names the rail a price breaks", () => {
    expect(railBreach(12000, 10000, {})).toBeNull();
    expect(railBreach(-1, undefined, {})).toEqual({ kind: "negative" });
    expect(railBreach(5000, undefined, { floorMinor: 9000 })).toEqual({
      kind: "floor",
      limitMinor: 9000,
    });
    expect(railBreach(50000, undefined, { ceilingMinor: 40000 })).toEqual({
      kind: "ceiling",
      limitMinor: 40000,
    });
    expect(railBreach(13000, 10000, { maxChangeBps: 2500 })).toEqual({
      kind: "move",
      moveBps: 3000,
      limitBps: 2500,
    });
    expect(railBreach(12500, 10000, { maxChangeBps: 2500 })).toBeNull();
    // with no current price there is no move to measure
    expect(railBreach(99999, undefined, { maxChangeBps: 1 })).toBeNull();
  });

  it("refuses rather than clamping, and says why", () => {
    const plan = planRateImport(
      {
        ...base,
        rows: [row("2026-10-04", 2000), row("2026-10-05", 12000)],
        guardRails: { floorMinor: 9000 },
      },
      cells([["rp1|2026-10-04", { rate: 10000 }]]),
    );
    expect(plan.cellCount).toBe(1);
    expect(plan.changes).toEqual([
      { ratePlanId: "rp1", date: "2026-10-05", values: { rate: 12000 } },
    ]);
    expect(plan.refused).toHaveLength(1);
    expect(plan.refused[0]!.reason).toEqual({ kind: "floor", limitMinor: 9000 });
    // the refused cell keeps its old price exactly
    expect(plan.changes.some((c) => c.date === "2026-10-04")).toBe(false);
  });

  it("applies a refused row only on an explicit override, and says which", () => {
    const plan = planRateImport(
      {
        ...base,
        rows: [row("2026-10-04", 2000)],
        guardRails: { floorMinor: 9000 },
        override: true,
      },
      cells([["rp1|2026-10-04", { rate: 10000 }]]),
    );
    expect(plan.cellCount).toBe(1);
    expect(plan.refused).toEqual([]);
    expect(plan.overridden).toEqual([
      { row: row("2026-10-04", 2000), reason: { kind: "floor", limitMinor: 9000 } },
    ]);
  });
});

describe("planning an import (spec 06 §6.5b)", () => {
  it("writes the delta and an inverse that restores the cell exactly (BULK-2)", () => {
    const before: RestrictionValues = { rate: 10000, minStay: 2, stopSell: false };
    const plan = planRateImport(
      { ...base, rows: [row("2026-10-04", 12000, { minStay: 3 })] },
      cells([["rp1|2026-10-04", before]]),
    );
    expect(plan.changes[0]!.values).toEqual({ rate: 12000, minStay: 3 });
    expect(plan.inverse[0]!.values).toEqual({ rate: 10000, minStay: 2 });
    expect(plan.samples[0]).toMatchObject({ ratePlanId: "rp1", date: "2026-10-04" });
  });

  it("takes the first minimum stay a night ever had away again", () => {
    const plan = planRateImport(
      { ...base, rows: [row("2026-10-04", 12000, { minStay: 3 })] },
      cells([["rp1|2026-10-04", { rate: 10000 }]]),
    );
    expect(plan.inverse[0]!.values).toEqual({ rate: 10000, minStay: 1 });
  });

  it("skips a night the engine prices exactly as it already is", () => {
    const plan = planRateImport(
      { ...base, rows: [row("2026-10-04", 10000)] },
      cells([["rp1|2026-10-04", { rate: 10000 }]]),
    );
    expect(plan.cellCount).toBe(0);
    expect(plan.changes).toEqual([]);
  });

  it("reports a listing it cannot map instead of guessing a rate plan", () => {
    const plan = planRateImport(
      { ...base, rows: [row("2026-10-04", 12000, { listingRef: "unknown" })] },
      cells([]),
    );
    expect(plan.cellCount).toBe(0);
    expect(plan.unmapped).toHaveLength(1);
  });

  it("leaves nights outside the seeded horizon and in the past alone", () => {
    const plan = planRateImport(
      {
        ...base,
        rows: [row("2027-10-01", 12000), row("2026-09-30", 12000), row("2026-10-01", 12000)],
      },
      cells([]),
    );
    expect(plan.outsideHorizon.map((r) => r.date)).toEqual(["2027-10-01", "2026-09-30"]);
    expect(plan.changes.map((c) => c.date)).toEqual(["2026-10-01"]);
  });

  it("YR-5: a cell a human edited inside the hold window is left alone", () => {
    const input = {
      ...base,
      rows: [row("2026-10-04", 12000), row("2026-10-05", 12000)],
      manualEditedAt: new Map([
        ["rp1|2026-10-04", "2026-10-01T06:00:00Z"], // 3 h ago
        ["rp1|2026-10-05", "2026-09-28T06:00:00Z"], // 3 days ago
      ]),
    };
    const plan = planRateImport(input, cells([]));
    expect(plan.held.map((r) => r.date)).toEqual(["2026-10-04"]);
    expect(plan.changes.map((c) => c.date)).toEqual(["2026-10-05"]);
    // a shorter hold lets the engine back in
    expect(planRateImport({ ...input, holdHours: 1 }, cells([])).held).toEqual([]);
    // the person at the page may say that the file wins, and is told which nights that is about
    const said = planRateImport({ ...input, replaceHeld: true }, cells([]));
    expect(said.held).toEqual([]);
    expect(said.replaced.map((r) => r.date)).toEqual(["2026-10-04"]);
    expect(said.changes.map((c) => c.date)).toEqual(["2026-10-04", "2026-10-05"]);
  });

  it("does not speak of a night that is already as the file says", () => {
    const same = cells([["rp1|2026-10-04", { rate: 2000, minStay: 2 }]]);
    const input = {
      ...base,
      rows: [row("2026-10-04", 2000)],
      guardRails: { floorMinor: 9000 },
      manualEditedAt: new Map([["rp1|2026-10-04", "2026-10-01T06:00:00Z"]]),
    };
    expect(planRateImport(input, same)).toMatchObject({ cellCount: 0, held: [], refused: [] });
    expect(planRateImport({ ...input, manualEditedAt: new Map() }, same).refused).toEqual([]);
  });

  it("the inverse always restores every touched cell, whatever the engine sent", () => {
    const anyCells = fc.dictionary(
      fc.constantFrom("2026-10-02", "2026-10-03", "2026-10-04"),
      fc.record({ rate: fc.integer({ min: 1, max: 50000 }) }),
      { maxKeys: 3 },
    );
    fc.assert(
      fc.property(
        anyCells,
        fc.array(
          fc.record({
            date: fc.constantFrom("2026-10-02", "2026-10-03", "2026-10-04"),
            priceMinor: fc.integer({ min: 0, max: 50000 }),
          }),
          { maxLength: 3 },
        ),
        (current, sent) => {
          const seen = new Set<string>();
          const rows = sent
            .filter((s) => !seen.has(s.date) && seen.add(s.date))
            .map((s) => row(s.date, s.priceMinor));
          const map = new Map(
            Object.entries(current).map(([d, v]) => [`rp1|${d}`, v as RestrictionValues]),
          );
          const plan = planRateImport({ ...base, rows }, map);
          // applying changes then the inverse returns every cell to what it was
          const after = new Map(map);
          for (const c of plan.changes)
            after.set(`rp1|${c.date}`, { ...after.get(`rp1|${c.date}`), ...c.values });
          for (const c of plan.inverse)
            after.set(`rp1|${c.date}`, { ...after.get(`rp1|${c.date}`), ...c.values });
          for (const [key, value] of map) expect(after.get(key)).toEqual(value);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("which rate plan a listing in the file means", () => {
  const standard = { id: "rp-1", title: "Standard" };
  const weekly = { id: "rp-2", title: "Weekly" };
  const match = (
    refs: string[],
    plans: Array<{ id: string; title: string }>,
    matched: Record<string, string> = {},
  ) => Object.fromEntries(matchListings(refs, plans, matched));

  it("keeps what a person matched, and knows a plan by its id or its name", () => {
    const plans = [standard, weekly];
    expect(match(["L1"], plans, { L1: "rp-2" })).toEqual({ L1: "rp-2" });
    expect(match(["rp-1", "WEEKLY "], plans)).toEqual({ "rp-1": "rp-1", "WEEKLY ": "rp-2" });
    // matched before to a plan that is gone: ask again
    expect(match(["L1"], plans, { L1: "rp-9" })).toEqual({});
  });

  it("takes the only rate plan there is for a file about one listing, never for one about several", () => {
    expect(match([""], [standard])).toEqual({ "": "rp-1" });
    expect(match(["L1"], [standard])).toEqual({ L1: "rp-1" });
    expect(match(["L1", "L2"], [standard])).toEqual({});
    expect(match(["L1"], [standard, weekly])).toEqual({});
    // two plans of the same name: nobody can tell which
    expect(match(["Standard"], [standard, { id: "rp-3", title: "Standard" }])).toEqual({});
  });

  it("knows the plans of a guesthouse by their rooms", () => {
    const plans = [
      { id: "rp-1", title: "Standard", room: "Double room" },
      { id: "rp-2", title: "Weekly", room: "Double room" },
      { id: "rp-3", title: "Standard", room: "Suite Águas" },
    ];
    const names = ["Double Room / Standard", "suite águas", "weekly", "Standard - Suite Águas"];
    expect(match(names, plans)).toEqual({
      "Double Room / Standard": "rp-1",
      "suite águas": "rp-3",
      weekly: "rp-2",
      "Standard - Suite Águas": "rp-3",
    });
    // the double room has two prices, and every room has a "Standard"
    expect(match(["Double room", "Standard", "", "-"], plans)).toEqual({});
  });
});

describe("pulling from a configured engine", () => {
  const rows = [row("2026-10-04", 12000), row("2026-10-05", 13000), row("2027-12-01", 14000)];

  it("asks for the window, clamped to the horizon, and plans what came back", async () => {
    const provider = new FakeRateImportProvider(rows);
    const plan = await importRates(
      provider,
      { ...base, propertyRef: "P1", from: "2026-10-01", to: "2028-01-01" },
      cells([]),
    );
    expect(provider.calls).toEqual([{ propertyRef: "P1", from: "2026-10-01", to: "2027-09-30" }]);
    expect(plan.provider).toBe("fake");
    expect(plan.fetched).toBe(2);
    expect(plan.changes.map((c) => c.date)).toEqual(["2026-10-04", "2026-10-05"]);
  });

  it("asks for nothing when the window is entirely past the horizon", async () => {
    const provider = new FakeRateImportProvider(rows);
    const plan = await importRates(
      provider,
      { ...base, propertyRef: "P1", from: "2027-10-01", to: "2028-01-01" },
      cells([]),
    );
    expect(provider.calls).toEqual([]);
    expect(plan.fetched).toBe(0);
    expect(plan.cellCount).toBe(0);
  });
});
