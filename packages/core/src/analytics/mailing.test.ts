import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate, localTime } from "../index.js";
import { lastMailing, mailingDue, nextMailing } from "./mailing.js";
import { CADENCES } from "./reports.js";

const at = (iso: string) => Date.parse(iso);

describe("when a report goes out by mail", () => {
  it("goes out at six in the morning, where the listings are", () => {
    // 27 December 2026 is a Sunday
    const daily = (iso: string, zone: string) => lastMailing("daily", at(iso), zone).day.toString();
    expect(daily("2026-12-27T05:59:00Z", "Europe/Lisbon")).toBe("2026-12-26");
    expect(daily("2026-12-27T06:00:00Z", "Europe/Lisbon")).toBe("2026-12-27");
    // six in Tokyo is nine in the evening before in London
    expect(daily("2026-12-26T21:00:00Z", "Asia/Tokyo")).toBe("2026-12-27");
    expect(daily("2026-12-27T13:59:00Z", "America/Los_Angeles")).toBe("2026-12-26");
  });

  it("knows its Monday and its first of the month", () => {
    const now = at("2026-12-27T12:00:00Z");
    expect(lastMailing("weekly", now, "UTC").day.toString()).toBe("2026-12-21");
    expect(nextMailing("weekly", now, "UTC").toString()).toBe("2026-12-28");
    expect(lastMailing("monthly", now, "UTC").day.toString()).toBe("2026-12-01");
    expect(nextMailing("monthly", now, "UTC").toString()).toBe("2027-01-01");
    // on the morning itself, before six: the one of today is still to come
    expect(nextMailing("monthly", at("2027-01-01T05:00:00Z"), "UTC").toString()).toBe("2027-01-01");
    expect(nextMailing("monthly", at("2027-01-31T07:00:00Z"), "UTC").toString()).toBe("2027-02-01");
  });

  it("sends a new schedule its first mail on the next morning, and every one only once", () => {
    const setUp = at("2026-12-23T10:00:00Z"); // a Wednesday
    const due = (iso: string, settled = setUp) =>
      mailingDue("weekly", settled, at(iso), "UTC")?.toString() ?? null;
    expect(due("2026-12-23T10:05:00Z")).toBeNull();
    expect(due("2026-12-28T05:30:00Z")).toBeNull();
    expect(due("2026-12-28T06:10:00Z")).toBe("2026-12-28");
    expect(due("2026-12-28T07:10:00Z", at("2026-12-28T06:10:00Z"))).toBeNull();
    // the program was down from Monday to Wednesday: Monday's report still goes out, as Monday's
    expect(due("2026-12-30T15:00:00Z")).toBe("2026-12-28");
  });

  it("always has one mailing behind it and the next one ahead", () => {
    const zones = ["UTC", "Europe/Paris", "Africa/Tunis", "America/Los_Angeles", "Asia/Tokyo"];
    const steps = { daily: [1, 1], weekly: [7, 7], monthly: [28, 31] } as const;
    fc.assert(
      fc.property(
        fc.integer({ min: at("2026-01-01T00:00:00Z"), max: at("2028-12-31T23:59:00Z") }),
        fc.constantFrom(...zones),
        fc.constantFrom(...CADENCES),
        (now, zone, cadence) => {
          const last = lastMailing(cadence, now, zone);
          const next = nextMailing(cadence, now, zone);
          expect(last.atMs).toBeLessThanOrEqual(now);
          const today = LocalDate.parse(localTime(now, zone).date);
          expect(next.isBefore(today)).toBe(false);
          const [least, most] = steps[cadence];
          expect(last.day.daysUntil(next)).toBeGreaterThanOrEqual(least);
          expect(last.day.daysUntil(next)).toBeLessThanOrEqual(most);
          // settled by it, there is nothing to do until the next one
          expect(mailingDue(cadence, last.atMs, now, zone)).toBeNull();
          expect(mailingDue(cadence, last.atMs - 1, now, zone)?.equals(last.day)).toBe(true);
        },
      ),
    );
  });
});
