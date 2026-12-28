import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  keepDay,
  keepRepairs,
  keptDay,
  keptRepairs,
  markTaken,
  takenSoFar,
  taskPath,
  repairPath,
  type Sent,
  type Task,
} from "./kept";
import type { MyRepair } from "@/server/repairs";

const DAY = "2026-12-29";
const clean = (over: Partial<Task> = {}) =>
  ({ id: "c1", state: "assigned", progress: [], ...over }) as Task;
const repair = (over: Partial<MyRepair> = {}) => ({ id: "r1", state: "open", ...over }) as MyRepair;
const update = (path: string, body: Record<string, unknown>, by = "rosa"): Sent => ({
  id: `${path}:${JSON.stringify(body)}`,
  by,
  method: "PATCH",
  path,
  body,
  at: "2026-12-29T10:00:00Z",
});

/** A browser's storage, or one that keeps nothing. */
const storage = (full = false) => {
  const kept = new Map<string, string>();
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error("QuotaExceededError");
      kept.set(k, v);
    },
  };
};

describe.each([
  ["a browser that stores it", false],
  ["a browser that stores nothing", true],
])("what the phone keeps of a day (OPS-6), in %s", (_, full) => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", storage(full));
  });

  it("knows a step the office took, before the day was loaded again", () => {
    keepDay("rosa", DAY, [clean()], takenSoFar());
    markTaken("rosa", update(taskPath("c1"), { state: "accepted" }));
    markTaken("rosa", update(taskPath("c1"), { state: "on_site" }));
    expect(keptDay("rosa", DAY)).toMatchObject([{ id: "c1", state: "on_site" }]);
    keepRepairs("rosa", [repair()], takenSoFar());
    markTaken("rosa", update(repairPath("r1"), { state: "in_progress" }));
    expect(keptRepairs("rosa")).toMatchObject([{ id: "r1", state: "in_progress" }]);
  });

  it("is not taken back by an answer to a question asked before that step", () => {
    const since = takenSoFar();
    markTaken("rosa", update(taskPath("c1"), { state: "on_site" }));
    keepDay("rosa", DAY, [clean({ state: "accepted" })], since);
    expect(keptDay("rosa", DAY)).toMatchObject([{ state: "on_site" }]);
    // the office's word counts again once it was asked afterwards
    keepDay("rosa", DAY, [clean({ state: "assigned" })], takenSoFar());
    expect(keptDay("rosa", DAY)).toMatchObject([{ state: "assigned" }]);
  });

  it("is only its own person's", () => {
    keepDay("rosa", DAY, [clean()], takenSoFar());
    expect(keptDay("rui", DAY)).toBeNull();
    const since = takenSoFar();
    markTaken("rui", update(taskPath("c1"), { state: "on_site" }, "rui"));
    keepDay("rosa", DAY, [clean()], since);
    expect(keptDay("rosa", DAY)).toMatchObject([{ state: "assigned" }]);
  });
});
