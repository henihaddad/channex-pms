import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { localTime } from "../shared/zone-time.js";
import { cleansCalendar, type CleanInCalendar } from "./cleans-calendar.js";

const loft: CleanInCalendar = {
  id: "t1",
  date: "2026-12-31",
  windowFrom: "11:00",
  windowTo: "14:30",
  minutes: 120,
  timezone: "Europe/Lisbon",
  open: false,
  title: "Alfama Loft",
  address: "Rua Garrett 12, 3; Lisboa",
  about: "Same-day turnover · next guest arrives 15:00",
  url: "https://pms.example/cleaner/abc?date=2026-12-31",
};
const written = (cleans: CleanInCalendar[], name = "Cleans for Casa Atlântico, Lda") =>
  cleansCalendar({ name, cleans, nowMs: Date.UTC(2026, 11, 28, 9) });
/** The lines as a calendar reads them: a folded one is put together again. */
const read = (ics: string) => ics.replace(/\r\n /g, "").split("\r\n");
const instant = (line: string | undefined) =>
  Date.parse(line!.replace(/^\w+:(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));

describe("somebody's cleans in the calendar of their phone (CLN-6)", () => {
  it("is one entry for each clean, with its hours, its place and where the rest stands", () => {
    expect(read(written([loft]))).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//OTAbridge//Cleans//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "X-WR-CALNAME:Cleans for Casa Atlântico\\, Lda",
      "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
      "X-PUBLISHED-TTL:PT1H",
      "BEGIN:VEVENT",
      "UID:t1@otabridge",
      "DTSTAMP:20261228T090000Z",
      "DTSTART:20261231T110000Z",
      "DTEND:20261231T143000Z",
      "SUMMARY:Alfama Loft",
      "STATUS:CONFIRMED",
      "LOCATION:Rua Garrett 12\\, 3\\; Lisboa",
      "DESCRIPTION:Same-day turnover · next guest arrives 15:00",
      "URL:https://pms.example/cleaner/abc?date=2026-12-31",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ]);
  });

  it("says of one without an answer that it is not settled", () => {
    expect(read(written([{ ...loft, open: true }]))).toContain("STATUS:TENTATIVE");
  });

  it("takes as long as the clean where nobody comes that day", () => {
    const lines = read(written([{ ...loft, windowTo: "23:59", minutes: 90 }]));
    expect(lines).toContain("DTSTART:20261231T110000Z");
    expect(lines).toContain("DTEND:20261231T123000Z");
  });

  it("leaves out a place that has no address yet", () => {
    expect(written([{ ...loft, address: "" }])).not.toContain("LOCATION");
  });

  it("begins at the hour the clock of the place shows, and ends after it began", () => {
    const pad = (n: number) => String(n).padStart(2, "0");
    fc.assert(
      fc.property(
        fc.constantFrom("Europe/Lisbon", "Asia/Tokyo", "America/New_York", "Australia/Lord_Howe"),
        fc.integer({ min: 0, max: 730 }),
        // not in the night, where a clock that is changed skips an hour
        fc.integer({ min: 5, max: 23 }),
        fc.integer({ min: 0, max: 23 }),
        (timezone, days, hour, until) => {
          const date = new Date(Date.UTC(2026, 0, 1 + days)).toISOString().slice(0, 10);
          const windowFrom = `${pad(hour)}:30`;
          const clean = { ...loft, timezone, date, windowFrom, windowTo: `${pad(until)}:15` };
          const lines = read(written([clean]));
          const start = instant(lines.find((l) => l.startsWith("DTSTART")));
          const end = instant(lines.find((l) => l.startsWith("DTEND")));
          const there = localTime(start, timezone);
          expect([there.date, there.time]).toEqual([date, windowFrom]);
          expect(end).toBeGreaterThan(start);
        },
      ),
    );
  });
});
