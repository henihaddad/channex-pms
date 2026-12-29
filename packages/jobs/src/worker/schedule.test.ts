import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cronMatches, dueJobs, SCHEDULE } from "./runtime.js";

/** Jobs that run because something happened, never by the clock. */
const ASKED_FOR = [
  "account.mail",
  "booking_rules.saved",
  "channel.earlier",
  "channel.markup",
  "channel.report",
  "cleaning.plan",
  "guest.confirmation",
  "listing.fees",
  "payment.refund",
  "payout.execute",
  "provisioning.run",
  "smart_pricing.property",
];

/** The names `runSystemJob` knows, from its own text. */
function known(): string[] {
  const text = readFileSync(new URL("./runtime.ts", import.meta.url), "utf8");
  const body = text.slice(
    text.indexOf("export async function runSystemJob("),
    text.indexOf("export const SCHEDULE"),
  );
  return [...body.matchAll(/^ {4}case "([^"]+)":/gm)].map((m) => m[1]!);
}

describe("the schedule", () => {
  it("runs every job that nobody else asks for", () => {
    const names = known();
    expect(names.length).toBeGreaterThan(35);
    const scheduled = SCHEDULE.map((s) => s.name);
    // a job on neither list has code, and nothing that ever runs it
    expect(names.filter((n) => !scheduled.includes(n) && !ASKED_FOR.includes(n))).toEqual([]);
    expect(scheduled.filter((n) => !names.includes(n))).toEqual([]);
    expect(ASKED_FOR.filter((n) => scheduled.includes(n) || !names.includes(n))).toEqual([]);
    expect(new Set(scheduled).size).toBe(scheduled.length);
  });

  it("has times a minute tick can hit", () => {
    for (const s of SCHEDULE) {
      expect(Boolean(s.pattern) !== Boolean(s.every), s.name).toBe(true);
      if (!s.pattern) continue;
      // once a week at the least
      const from = Date.UTC(2026, 9, 5);
      let hits = 0;
      for (let m = 0; m < 7 * 24 * 60; m++)
        if (cronMatches(s.pattern, new Date(from + m * 60_000))) hits++;
      expect(hits, s.name).toBeGreaterThan(0);
    }
  });

  it("makes the nightly figures before the alerts and the reports that read them", () => {
    const at = (h: number, m: number): string[] => dueJobs(new Date(Date.UTC(2026, 9, 5, h, m)));
    expect(at(2, 50)).toContain("rollups.nightly");
    expect(at(2, 52)).toContain("alerts.compute");
    expect(at(6, 0)).toContain("reports.scheduled");
    // six in the morning somewhere else, and again for a mail server that was down at six
    expect(at(7, 0)).toContain("reports.scheduled");
    expect(at(18, 0)).toContain("reports.scheduled");
    expect(at(13, 37)).toEqual(expect.arrayContaining(["alerts.compute", "notify.tick"]));
    // and during the day the figures of what just happened before the alerts that read them
    expect(at(13, 34)).toContain("rollups.fresh");
  });
});
