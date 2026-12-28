import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dueJobs, SCHEDULE } from "./runtime.js";

/** Jobs another job or the console starts; everything else must be on the timetable. */
const ON_DEMAND = new Set(["provisioning.run"]);

/** The names `runSystemJob` answers to, read from its own switch. */
function handled(): string[] {
  const source = readFileSync(new URL("./runtime.ts", import.meta.url), "utf8");
  const body = source.slice(
    source.indexOf("export async function runSystemJob"),
    source.indexOf("/** The scheduler table"),
  );
  return [...body.matchAll(/^ {4}case "([a-z_.]+)":/gm)].map((m) => m[1]!);
}

describe("the scheduler table (spec 04 §4.5)", () => {
  it("runs every system job someone wrote, and nothing it cannot run", () => {
    const jobs = handled();
    const scheduled = SCHEDULE.map((s) => s.name);
    expect(jobs.length).toBeGreaterThan(30);
    expect(jobs.filter((j) => !ON_DEMAND.has(j) && !scheduled.includes(j))).toEqual([]);
    expect(scheduled.filter((j) => !jobs.includes(j))).toEqual([]);
    expect(new Set(scheduled).size).toBe(scheduled.length);
  });

  it("stands in the operator's guide, every job of it", () => {
    const guide = readFileSync(new URL("../../../../docs/operate.md", import.meta.url), "utf8");
    // the one that only says that the worker is alive has its own place, under "Health"
    expect(SCHEDULE.map((s) => s.name).filter((j) => !guide.includes(`\`${j}\``))).toEqual([]);
  });

  it("restates the numbers at night, computes alerts every hour and mails reports in the morning", () => {
    const at = (iso: string) => dueJobs(new Date(iso));
    expect(at("2026-12-27T02:45:00Z")).toContain("rollups.nightly");
    expect(at("2026-12-27T14:40:00Z")).toContain("alerts.compute");
    expect(at("2026-12-27T15:35:00Z")).toContain("rollups.changed");
    // six in the morning comes at another hour of the day in every zone
    for (const hour of ["06", "07", "21"])
      expect(at(`2026-12-27T${hour}:00:00Z`)).toContain("reports.scheduled");
    expect(at("2026-12-27T06:30:00Z")).not.toContain("reports.scheduled");
  });
});
