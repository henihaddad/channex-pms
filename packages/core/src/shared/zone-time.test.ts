import fc from "fast-check";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { localTime, localToInstant } from "./zone-time.js";

const two = (n: number) => String(n).padStart(2, "0");
const at = (iso: string) => Date.parse(iso);

describe("the clock of a place", () => {
  it("knows the summer, the winter and the nights between them", () => {
    expect(localToInstant("2026-07-01", "10:00", "Europe/Lisbon")).toBe(at("2026-07-01T09:00:00Z"));
    expect(localToInstant("2026-12-01", "10:00", "Europe/Lisbon")).toBe(at("2026-12-01T10:00:00Z"));
    // 29 March 2026: the clocks in Paris go from 02:00 to 03:00
    expect(localToInstant("2026-03-29", "00:30", "Europe/Paris")).toBe(at("2026-03-28T23:30:00Z"));
    expect(localToInstant("2026-03-29", "08:00", "Europe/Paris")).toBe(at("2026-03-29T06:00:00Z"));
    expect(localToInstant("2026-03-29", "02:30", "Europe/Paris")).toBe(at("2026-03-29T01:30:00Z"));
    // 25 October 2026: 02:30 comes twice, the first one counts
    expect(localToInstant("2026-10-25", "02:30", "Europe/Paris")).toBe(at("2026-10-25T00:30:00Z"));
    expect(localToInstant("2026-10-25", "08:00", "Europe/Paris")).toBe(at("2026-10-25T07:00:00Z"));
  });

  it("reads the same everywhere as the calendar library does", () => {
    const zones = [
      "Europe/Paris",
      "America/New_York",
      "America/Sao_Paulo",
      "Africa/Casablanca",
      "Asia/Kathmandu",
      "Australia/Lord_Howe",
      "Pacific/Kiritimati",
      "Pacific/Honolulu",
    ];
    fc.assert(
      fc.property(
        fc.constantFrom(...zones),
        fc.integer({ min: 0, max: 1_500 }),
        fc.integer({ min: 0, max: 1_439 }),
        (zone, day, minute) => {
          const date = Temporal.PlainDate.from("2025-01-01").add({ days: day }).toString();
          const time = `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
          const there = Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(zone);
          const ms = localToInstant(date, time, zone);
          expect(ms).toBe(there.epochMilliseconds);
          expect(localTime(ms, zone)).toEqual({
            date: there.toPlainDate().toString(),
            time: `${two(there.hour)}:${two(there.minute)}`,
          });
        },
      ),
      { numRuns: 150 },
    );
  });
});
