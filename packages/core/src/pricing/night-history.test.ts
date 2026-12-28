import { describe, expect, it } from "vitest";
import { changeHow, nightHistory } from "./night-history.js";

describe("nightHistory", () => {
  it("reads what each operation wrote from the one after it", () => {
    const h = nightHistory({ rate: 14800, minStay: 2 }, [
      {
        at: "2026-12-01T09:00:00Z",
        by: "Maya",
        input: { kind: "cell_edit" },
        before: { rate: 12000 },
      },
      {
        at: "2026-12-03T09:00:00Z",
        by: "Maya",
        input: { dateFrom: "2026-12-01" },
        before: { rate: 13600, minStay: 1 },
      },
    ]);
    expect(h).toEqual([
      {
        at: "2026-12-03T09:00:00Z",
        by: "Maya",
        how: "bulk",
        changes: [
          { key: "rate", from: 13600, to: 14800 },
          { key: "minStay", from: 1, to: 2 },
        ],
      },
      {
        at: "2026-12-01T09:00:00Z",
        by: "Maya",
        how: "manual",
        changes: [{ key: "rate", from: 12000, to: 13600 }],
      },
    ]);
  });

  it("shows an undo as a change of its own and leaves out what changed nothing", () => {
    const h = nightHistory({ rate: 11500 }, [
      {
        at: "2026-12-02T09:00:00Z",
        by: null,
        input: { kind: "smart_pricing", how: "autopilot" },
        before: { rate: 11500 },
      },
      { at: "2026-12-02T10:00:00Z", by: "Ana", input: { kind: "undo" }, before: { rate: 11800 } },
      {
        at: "2026-12-04T10:00:00Z",
        by: "Ana",
        input: { kind: "cell_edit" },
        before: { rate: 11500 },
      },
    ]);
    expect(h.map((x) => [x.how, x.changes[0]])).toEqual([
      ["undo", { key: "rate", from: 11800, to: 11500 }],
      ["autopilot", { key: "rate", from: 11500, to: 11800 }],
    ]);
  });

  it("treats a value that was never set as empty, not as a change to itself", () => {
    expect(
      nightHistory({ rate: 9000 }, [
        {
          at: "2026-12-02T09:00:00Z",
          by: "Ana",
          input: { kind: "cell_edit" },
          before: { stopSell: undefined },
        },
      ]),
    ).toEqual([]);
  });

  it("names every kind of operation", () => {
    expect(
      [
        { kind: "cell_edit" },
        { kind: "rate_import" },
        { kind: "smart_pricing", how: "accepted" },
        { kind: "smart_pricing", how: "autopilot" },
        { kind: "smart_pricing_off" },
        { kind: "undo" },
        { ops: [] },
        null,
      ].map(changeHow),
    ).toEqual(["manual", "import", "accepted", "autopilot", "released", "undo", "bulk", "bulk"]);
  });
});
