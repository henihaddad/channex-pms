import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { byCharacter } from "@pms/core";
import { cronMatches, dueJobs, SCHEDULE } from "./runtime.js";

/**
 * A job that is written but on no timetable never runs, and nothing else says so: until December 2026
 * the figures behind the reports, the alerts, the reports by e-mail and the check of owner statements
 * were four of them. This reads the source of `runSystemJob` and the timetable next to each other.
 */
const runtime = readFileSync(new URL("./runtime.ts", import.meta.url), "utf8");
const operate = readFileSync(new URL("../../../../docs/operate.md", import.meta.url), "utf8");

/** What `runSystemJob` knows how to do. */
function handled(): string[] {
  const from = runtime.indexOf("export async function runSystemJob(");
  const to = runtime.indexOf("unrouted system job", from);
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  return [...runtime.slice(from, to).matchAll(/^ {4}case "([a-z_.]+)":/gm)].map((m) => m[1]!);
}

/** Done when something happens, so they are on no timetable. */
const ON_DEMAND = ["payout.execute", "provisioning.run", "quote.send", "smart_pricing.property"];

describe("the timetable of the worker", () => {
  const scheduled = SCHEDULE.map((s) => s.name);

  it("has every job that does not wait for an event", () => {
    const jobs = handled();
    expect(jobs.length).toBeGreaterThan(40);
    expect(jobs.filter((j) => !ON_DEMAND.includes(j)).sort(byCharacter)).toEqual(
      [...scheduled].sort(byCharacter),
    );
    for (const j of ON_DEMAND) expect(jobs).toContain(j);
  });

  it("names each job once, and either how often or when", () => {
    expect(new Set(scheduled).size).toBe(scheduled.length);
    for (const s of SCHEDULE) expect([s.every, s.pattern].filter(Boolean)).toHaveLength(1);
  });

  it.each(scheduled)("%s is in docs/operate.md", (name) => {
    expect(operate).toContain(`\`${name}\``);
  });

  it("starts each of them within a day, or on its weekday", () => {
    const seen = new Set<string>();
    // a Sunday and the Monday after it, minute by minute, as Cloudflare's trigger does
    for (let minute = 0; minute < 2 * 24 * 60; minute++)
      for (const name of dueJobs(new Date(Date.UTC(2026, 11, 27, 0, minute)))) seen.add(name);
    expect([...seen].sort(byCharacter)).toEqual([...scheduled].sort(byCharacter));
  });

  it("works the figures out before anybody looks at them in the morning", () => {
    const at = (name: string) => {
      const pattern = SCHEDULE.find((s) => s.name === name)!.pattern!;
      for (let minute = 0; minute < 24 * 60; minute++)
        if (cronMatches(pattern, new Date(Date.UTC(2026, 11, 28, 0, minute)))) return minute;
      return -1;
    };
    expect(at("rollups.nightly")).toBeLessThan(at("statements.sweep"));
    expect(at("statements.autosend")).toBeLessThan(at("statements.reconcile"));
  });
});
