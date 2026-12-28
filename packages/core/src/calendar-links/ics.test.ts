import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { icalFeed } from "../inventory/ical.js";
import { LocalDate } from "../shared/local-date.js";
import { readCalendar } from "./ics.js";
import { byCharacter } from "../shared/text.js";

const at = { timeZone: "Europe/Lisbon", today: "2026-12-27", tellsApart: null };
const calendar = (...events: string[][]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...events.flatMap((e) => ["BEGIN:VEVENT", ...e, "END:VEVENT"]),
    "END:VCALENDAR",
  ].join("\r\n") + "\r\n";
const read = (text: string, o: Partial<typeof at> | { tellsApart: boolean } = {}) => {
  const r = readCalendar(text, { ...at, ...o });
  if (!r.ok) throw new Error(r.problem);
  return r.calendar;
};
const nights = (...e: string[]) => {
  const [only] = read(calendar(e)).entries;
  return only ? [only.from, only.to] : null;
};

// as Airbnb writes it (PRODID, UIDs and the two summaries), with made-up stays
const AIRBNB = `BEGIN:VCALENDAR
PRODID:-//Airbnb Inc//Hosting Calendar 1.0//EN
CALSCALE:GREGORIAN
VERSION:2.0
BEGIN:VEVENT
DTSTAMP:20261227T081500Z
DTSTART;VALUE=DATE:20270105
DTEND;VALUE=DATE:20270109
SUMMARY:Reserved
UID:1418fb94e984-0f3b1c@airbnb.com
DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/de
 tails/HMABCDEFGH\\nPhone Number (Last 4 Digits): 1234
END:VEVENT
BEGIN:VEVENT
DTSTAMP:20261227T081500Z
DTSTART;VALUE=DATE:20270201
DTEND;VALUE=DATE:20270203
SUMMARY:Airbnb (Not available)
UID:7f662ec65913-9d2e@airbnb.com
END:VEVENT
END:VCALENDAR`;

describe("reading a calendar", () => {
  it("tells Airbnb's guests from its closed nights", () => {
    expect(read(AIRBNB).entries).toEqual([
      { from: "2027-01-05", to: "2027-01-09", kind: "stay", summary: "Reserved" },
      { from: "2027-02-01", to: "2027-02-03", kind: "closed", summary: "Airbnb (Not available)" },
    ]);
  });

  it("admits that it cannot tell when a site has one word for both", () => {
    const booking = calendar([
      "DTSTART;VALUE=DATE:20270105",
      "DTEND;VALUE=DATE:20270109",
      "UID:a",
      "SUMMARY:CLOSED - Not available",
    ]);
    expect(read(booking, { tellsApart: false }).entries[0]!.kind).toBe("taken");
    expect(read(booking).entries[0]!.kind).toBe("taken");
    expect(read(booking, { tellsApart: true }).entries[0]!.kind).toBe("closed");
  });

  it.each([
    ["", "taken"],
    ["Busy", "taken"],
    ["Ocupado", "taken"],
    ["Reserved - Maria", "stay"],
    ["Blockedel, Anna", "stay"],
    ["Nicht verfügbar", "closed"],
    ["Fermé pour travaux", "closed"],
    ["Bloqueado", "closed"],
    ["غير متاح", "closed"],
  ])("reads %j as %s", (summary, kind) => {
    const text = calendar([
      "DTSTART;VALUE=DATE:20270105",
      "DTEND;VALUE=DATE:20270106",
      "UID:a",
      `SUMMARY:${summary}`,
    ]);
    expect(read(text, { tellsApart: true }).entries[0]!.kind).toBe(kind);
  });

  it("knows a night from a morning", () => {
    expect(nights("DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270107")).toEqual([
      "2027-01-05",
      "2027-01-07",
    ]);
    // no end, and the same day twice, both mean that one day
    expect(nights("DTSTART;VALUE=DATE:20270105")).toEqual(["2027-01-05", "2027-01-06"]);
    expect(nights("DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270105")).toEqual([
      "2027-01-05",
      "2027-01-06",
    ]);
    expect(nights("DTSTART;VALUE=DATE:20270105", "DURATION:P1W")).toEqual([
      "2027-01-05",
      "2027-01-12",
    ]);
    // check-in at three, check-out at eleven
    expect(nights("DTSTART:20270105T150000", "DTEND:20270107T110000")).toEqual([
      "2027-01-05",
      "2027-01-07",
    ]);
    expect(nights("DTSTART;TZID=Europe/Lisbon:20270105T150000", "DURATION:PT20H")).toEqual([
      "2027-01-05",
      "2027-01-06",
    ]);
    // "until 23:59" takes the night
    expect(nights("DTSTART:20270105T000000", "DTEND:20270105T235900")).toEqual([
      "2027-01-05",
      "2027-01-06",
    ]);
  });

  it("reads times in UTC on the listing's own clock", () => {
    // midnight in Madrid is eleven at night in UTC, the day before
    const madrid = calendar(["DTSTART:20270104T230000Z", "DTEND:20270106T230000Z", "UID:a"]);
    expect(read(madrid, { timeZone: "Europe/Madrid" }).entries[0]).toMatchObject({
      from: "2027-01-05",
      to: "2027-01-07",
    });
    const lisbon = calendar(["DTSTART:20270105T150000Z", "DTEND:20270107T110000Z", "UID:a"]);
    expect(read(lisbon).entries[0]).toMatchObject({ from: "2027-01-05", to: "2027-01-07" });
  });

  it("leaves out what is over, cancelled or free, and says what it could not use", () => {
    const cal = read(
      calendar(
        ["DTSTART;VALUE=DATE:20261220", "DTEND;VALUE=DATE:20261227", "UID:over"],
        ["DTSTART;VALUE=DATE:20261226", "DTEND;VALUE=DATE:20261228", "UID:running", "SUMMARY:Ana"],
        ["DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270107", "UID:a", "STATUS:CANCELLED"],
        ["DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270107", "UID:b", "TRANSP:TRANSPARENT"],
        ["DTSTART:20270105T190000", "DTEND:20270105T210000", "UID:dinner"],
        ["DTSTART;VALUE=DATE:20270231", "DTEND;VALUE=DATE:20270301", "UID:never"],
        ["DTSTART;VALUE=DATE:20270109", "DTEND;VALUE=DATE:20270107", "UID:backwards"],
        ["DTSTART;VALUE=DATE:20270111", "UID:mondays", "RRULE:FREQ=WEEKLY", "SUMMARY:Cleaning"],
      ),
    );
    expect(cal.entries.map((e) => e.summary)).toEqual(["Ana", "Cleaning"]);
    expect(cal.left).toEqual({ ours: 0, repeating: 1, withoutNight: 1, unreadable: 2, tooMany: 0 });
  });

  it("does not take our own nights for somebody else's", () => {
    const feed = icalFeed({
      calendarName: "Chiado Loft",
      propertyId: "p1",
      ranges: [{ from: "2027-01-05", to: "2027-01-09" }],
      stamp: "2026-12-27T10:00:00Z",
    });
    expect(read(feed)).toMatchObject({ name: "Chiado Loft", entries: [], left: { ours: 1 } });
  });

  it("counts an event once, and two guests in the same nights as two", () => {
    const same = ["DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270107"];
    expect(read(calendar([...same, "UID:a"], [...same, "UID:a"])).entries).toHaveLength(1);
    expect(read(calendar([...same, "UID:a"], [...same, "UID:b"])).entries).toHaveLength(2);
    expect(read(calendar(same, same)).entries).toHaveLength(2);
  });

  it("puts folded lines, quotes, escapes and reminders right", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "X-WR-CALNAME:Casa\\, da Praia",
      "BEGIN:VEVENT",
      'DTSTART;X-NOTE="a:b;c";VALUE=DATE:20270105',
      "DTEND;VALUE=DATE:20270107",
      "SUMMARY:Family Olivei",
      " ra\\, 2 adults\\nlate \u202eflight",
      "BEGIN:VALARM",
      "DTSTART;VALUE=DATE:20270301",
      "SUMMARY:Reminder",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    expect(read(text)).toMatchObject({
      name: "Casa, da Praia",
      entries: [
        { from: "2027-01-05", to: "2027-01-07", summary: "Family Oliveira, 2 adults late flight" },
      ],
    });
  });

  it("refuses a page, and a calendar that stops in the middle", () => {
    expect(readCalendar("<!doctype html><title>Sign in</title>", at)).toEqual({
      ok: false,
      problem: "not_calendar",
    });
    expect(readCalendar(AIRBNB.slice(0, -14), at)).toEqual({ ok: false, problem: "cut_off" });
    expect(readCalendar("\uFEFFBEGIN:VCALENDAR\nEND:VCALENDAR\n\n", at).ok).toBe(true);
  });

  it("finds every stay again, however it is written", () => {
    const day = LocalDate.parse(at.today);
    const stay = fc.record({
      start: fc.integer({ min: 0, max: 700 }),
      nights: fc.integer({ min: 1, max: 40 }),
      style: fc.constantFrom("date", "times", "utc"),
    });
    fc.assert(
      fc.property(fc.array(stay, { maxLength: 30 }), (stays) => {
        const want = stays.map((s) => {
          const from = day.plusDays(s.start);
          return { ...s, from: from.toString(), to: from.plusDays(s.nights).toString() };
        });
        const c = (iso: string) => iso.replaceAll("-", "");
        const text = calendar(
          ...want.map((s, i) => [
            `UID:${String(i)}`,
            ...(s.style === "date"
              ? [`DTSTART;VALUE=DATE:${c(s.from)}`, `DTEND;VALUE=DATE:${c(s.to)}`]
              : [
                  `DTSTART:${c(s.from)}T150000${s.style === "utc" ? "Z" : ""}`,
                  `DTEND:${c(s.to)}T100000${s.style === "utc" ? "Z" : ""}`,
                ]),
          ]),
        );
        const key = (s: { from: string; to: string }) => `${s.from}|${s.to}`;
        expect(read(text).entries.map(key).sort(byCharacter)).toEqual(
          want.map(key).sort(byCharacter),
        );
      }),
    );
  });
});
