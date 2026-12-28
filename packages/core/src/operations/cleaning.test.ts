import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  cleanerLanguage,
  cleanSteps,
  jobsCalendar,
  phoneDigits,
  wayIn,
  type CalendarJob,
} from "./cleaning.js";
import { transitionTask } from "./turnover.js";
import type { TaskState } from "./types.js";

const STATES: TaskState[] = [
  "planned",
  "assigned",
  "accepted",
  "on_site",
  "done",
  "inspected",
  "cancelled",
];

describe("the way in (CLN-4)", () => {
  it("opens the day before the clean and closes when its day is over", () => {
    const job = { date: "2026-12-31", state: "assigned" as const };
    expect(wayIn(job, "2026-12-29")).toBe("later");
    expect(wayIn(job, "2026-12-30")).toBe("open");
    expect(wayIn(job, "2026-12-31")).toBe("open");
    expect(wayIn(job, "2027-01-01")).toBe("closed");
  });

  it("closes as soon as the clean is finished or called off", () => {
    for (const state of ["done", "inspected", "cancelled"] as const)
      expect(wayIn({ date: "2026-12-31", state }, "2026-12-31")).toBe("closed");
  });
});

describe("what a cleaner presses", () => {
  it("fills in the steps that were left out", () => {
    expect(cleanSteps("assigned", "done")).toEqual(["accepted", "on_site", "done"]);
    expect(cleanSteps("accepted", "on_site")).toEqual(["on_site"]);
  });

  it("changes nothing the second time, and takes back a finish pressed by mistake", () => {
    expect(cleanSteps("done", "done")).toEqual([]);
    expect(cleanSteps("on_site", "accepted")).toEqual([]);
    expect(cleanSteps("done", "on_site")).toEqual(["on_site"]);
  });

  it("is refused for a clean that is nobody's, called off or already looked at", () => {
    for (const from of ["planned", "cancelled", "inspected"] as const)
      expect(cleanSteps(from, "done")).toBeNull();
  });

  it("only ever takes steps the clean itself allows", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...STATES),
        fc.constantFrom("accepted" as const, "on_site" as const, "done" as const),
        (from, to) => {
          let state = from;
          for (const next of cleanSteps(from, to) ?? []) {
            expect(transitionTask(state, next).ok).toBe(true);
            state = next;
          }
        },
      ),
    );
  });
});

describe("telephone numbers", () => {
  it("reads what people type when the country is in it", () => {
    expect(phoneDigits("+351 912 345 678")).toBe("351912345678");
    expect(phoneDigits("00351-912.345.678")).toBe("351912345678");
    expect(phoneDigits("+44 (0)20 7946 0958")).toBe("442079460958");
    expect(phoneDigits("\u2066+216 20 123 456\u2069")).toBe("21620123456");
  });

  it("does not guess a country", () => {
    for (const raw of ["912 345 678", "", "+0 123", "call me", "+351"])
      expect(phoneDigits(raw)).toBeNull();
  });
});

it("speaks five languages, and English to everybody else", () => {
  expect(cleanerLanguage("pt-BR")).toBe("pt");
  expect(cleanerLanguage("AR")).toBe("ar");
  expect(cleanerLanguage("de")).toBe("en");
  expect(cleanerLanguage(null)).toBe("en");
});

describe("the calendar of a cleaner's phone (CLN-6)", () => {
  const job: CalendarJob = {
    id: "job-1",
    date: "2026-12-31",
    windowFrom: "11:00",
    windowTo: "14:30",
    timezone: "Europe/Lisbon",
    title: "Chiado Loft: clean",
    address: "Rua Garrett 12, 3; Lisboa",
    about: "4 guests arrive at 15:00",
  };
  const read = (jobs: CalendarJob[]) =>
    jobsCalendar({
      name: "Casa Atlântico, cleaning",
      jobs,
      url: "https://pms.example/clean/abc",
      nowMs: Date.UTC(2026, 11, 28, 9),
    });
  const unfold = (ics: string) => ics.replace(/\r\n /g, "").split("\r\n");

  it("writes the hours of the place in the clock of the world", () => {
    const lines = unfold(read([{ ...job, timezone: "Asia/Tokyo" }]));
    expect(lines).toContain("DTSTART:20261231T020000Z");
    expect(lines).toContain("DTEND:20261231T053000Z");
  });

  it("takes two hours for a clean nobody waits for", () => {
    const lines = unfold(read([{ ...job, windowTo: "23:59" }]));
    expect(lines).toContain("DTSTART:20261231T110000Z");
    expect(lines).toContain("DTEND:20261231T130000Z");
  });

  it("escapes what would break the file", () => {
    const lines = unfold(read([{ ...job, about: "Bins; glass, paper\nKeys \\ box" }]));
    expect(lines).toContain("LOCATION:Rua Garrett 12\\, 3\\; Lisboa");
    expect(lines).toContain(
      "DESCRIPTION:Bins\\; glass\\, paper\\nKeys \\\\ box\\nhttps://pms.example/clean/abc",
    );
    expect(lines).toContain("X-WR-CALNAME:Casa Atlântico\\, cleaning");
  });

  it("never writes a line longer than 75 bytes, and never cuts a character in two", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 300 }), (about) => {
        const ics = read([{ ...job, about, title: about }]);
        for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThan(76);
        expect(ics).not.toContain("\ufffd");
        const clean = about.replace(/\r\n|\r/g, "\n");
        if (!/\r/.test(about))
          expect(unfold(ics).find((l) => l.startsWith("SUMMARY:"))).toBe(
            `SUMMARY:${clean
              .replace(/\\/g, "\\\\")
              .replace(/;/g, "\\;")
              .replace(/,/g, "\\,")
              .replace(/\n/g, "\\n")}`,
          );
      }),
    );
  });
});
