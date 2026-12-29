import { describe, expect, it } from "vitest";
import { DateRange, LocalDate, periodRange } from "@pms/core";
import {
  canShowMore,
  isNarrowed,
  transactionAddress,
  transactionFilter,
  transactionsFileHref,
  transactionsHref,
  transactionWords,
} from "./transaction-address";

const today = LocalDate.parse("2026-12-29");
const property = "01a2b936-92f9-7688-8098-270f27d4fb6a";
const read = (href: string) => Object.fromEntries(new URL(href, "http://x").searchParams);
const at = (said: Record<string, string | undefined>) => transactionAddress(said, today);

describe("the address of the transactions", () => {
  it("asks for everything as long as it says nothing", () => {
    const all = at({});
    expect(transactionFilter(all)).toEqual({});
    expect(isNarrowed(all)).toBe(false);
    expect(transactionsHref(all)).toBe("/financials/transactions");
    // and for what it can't read
    expect(
      transactionFilter(at({ kind: "tips", how: "'; --", from: "yesterday", q: "  " })),
    ).toEqual({});
  });

  it("says the same when it is read back", () => {
    for (const said of [
      { kind: "refund", how: "card", period: "last_month", property, q: "Ana Silva" },
      { from: "2026-11-03", to: "2026-11-16", q: "45,50 €" },
      { kind: "expense", limit: "150" },
    ]) {
      const a = at(said);
      const again = at(read(transactionsHref(a, { limit: a.limit })));
      expect({ ...again, period: again.period?.toString() }).toEqual({
        ...a,
        period: a.period?.toString(),
      });
      expect(isNarrowed(a)).toBe(true);
    }
  });

  it("holds the first and the last day somebody chose", () => {
    const { from, to } = transactionFilter(at({ from: "2026-11-01", to: "2026-11-30" }));
    expect([from, to]).toEqual(["2026-11-01", "2026-12-01"]);
    expect(transactionWords(at({ period: "last_month" }))).toMatchObject({ period: "last_month" });
  });

  it("does not ask how an expense was paid, because nobody writes that down", () => {
    const cash = at({ how: "cash" });
    expect(transactionFilter(cash)).toEqual({ method: "cash" });
    expect(transactionsHref(cash, { kind: "expense" })).toBe(
      "/financials/transactions?kind=expense",
    );
    expect(transactionFilter(at({ how: "cash", kind: "expense" }))).toEqual({ kind: "expense" });
  });

  it("begins the list again when something else is asked for", () => {
    const long = at({ limit: "200" });
    expect(transactionsHref(long, { kind: "payment" })).toBe(
      "/financials/transactions?kind=payment",
    );
    expect(transactionsHref(long, { limit: 250 })).toBe("/financials/transactions?limit=250");
    expect(canShowMore(long, 200, 201)).toBe(true);
    expect(canShowMore(long, 120, 120)).toBe(false);
    // the page ends at a thousand; the files hold them all
    expect(at({ limit: "99999" }).limit).toBe(1000);
    expect(canShowMore(at({ limit: "1000" }), 1000, 5000)).toBe(false);
  });

  it("writes the days out for a file, because last month is another one next month", () => {
    const a = at({ period: "last_month", kind: "payment", limit: "100" });
    const file = transactionsFileHref(a, "xlsx");
    expect(file).toBe(
      "/api/v1/transactions/export?kind=payment&from=2026-11-01&to=2026-11-30&format=xlsx",
    );
    const later = transactionAddress(read(file), LocalDate.parse("2027-02-01"));
    expect(later.period?.toString()).toBe(periodRange("last_month", today).toString());
    expect(transactionsFileHref(at({}), "csv")).toBe("/api/v1/transactions/export?format=csv");
  });

  it("starts with two days of its own from the ones that are shown", () => {
    const period = DateRange.of(LocalDate.parse("2026-12-01"), LocalDate.parse("2027-01-01"));
    expect(transactionsHref(at({}), { preset: null, period })).toBe(
      "/financials/transactions?from=2026-12-01&to=2026-12-31",
    );
    expect(transactionsHref(at({ period: "this_month" }), { preset: null, period: null })).toBe(
      "/financials/transactions",
    );
  });
});
