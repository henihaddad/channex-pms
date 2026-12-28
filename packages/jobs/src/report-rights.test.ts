import { describe, expect, it } from "vitest";
import { REPORT_CATALOGUE, reportRights } from "./analytics.js";

describe("the rights a report takes (spec 11 §11.3)", () => {
  it("asks for the bookings or the statements where it lists them one by one", () => {
    const lists = (right: "booking:read" | "statement:read") =>
      REPORT_CATALOGUE.filter((r) => reportRights(r.key).includes(right)).map((r) => r.key);
    expect(lists("booking:read")).toEqual([
      "arrivals",
      "departures",
      "in_house",
      "unmapped_history",
      "commission_reconciliation",
    ]);
    expect(lists("statement:read")).toEqual(["owner_statement_register"]);
  });

  it("always asks for the right to read reports of its kind, also for one that does not exist", () => {
    for (const r of REPORT_CATALOGUE) expect(reportRights(r.key)[0], r.key).toBe(r.permission);
    expect(reportRights("nothing_of_the_kind")).toEqual(["report:read"]);
  });
});
