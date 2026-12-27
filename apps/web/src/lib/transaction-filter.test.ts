import { describe, expect, it } from "vitest";
import { transactionFilter } from "./transaction-filter";

const property = "01a2b920-65ed-7024-8d91-72c31d180ae1";

describe("the filter in the address of the transactions page", () => {
  it("reads every part of it", () => {
    expect(
      transactionFilter({ kind: "refund", property, month: "2026-12", q: "  Lambert " }),
    ).toEqual({ kind: "refund", propertyId: property, month: "2026-12", q: "Lambert" });
  });
  it("leaves out what is not a filter", () => {
    expect(
      transactionFilter({ kind: "gift", property: "all", month: "2026-13", q: "   " }),
    ).toEqual({});
    expect(transactionFilter({})).toEqual({});
    expect(transactionFilter({ q: "x".repeat(500) }).q).toHaveLength(100);
  });
});
