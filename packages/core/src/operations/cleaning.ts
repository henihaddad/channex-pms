import { LocalDate } from "../shared/local-date.js";
import { localToInstant } from "./routing.js";
import type { TaskState } from "./types.js";

/** The languages a cleaner's page and mails are written in (spec 08 §8.7a). */
export const CLEANER_LANGUAGES = ["en", "fr", "es", "pt", "ar"] as const;
export type CleanerLanguage = (typeof CLEANER_LANGUAGES)[number];
export const cleanerLanguage = (raw: string | null | undefined): CleanerLanguage => {
  const l = (raw ?? "").toLowerCase().slice(0, 2);
  return (CLEANER_LANGUAGES as readonly string[]).includes(l) ? (l as CleanerLanguage) : "en";
};

/**
 * CLN-4: how to get in is shown from the day before a clean until its day is over, and no longer
 * once it is finished. A link that got lost in an old chat opens no door.
 */
export function wayIn(
  job: { date: string; state: TaskState },
  today: string,
): "open" | "later" | "closed" {
  if (["done", "inspected", "cancelled"].includes(job.state) || job.date < today) return "closed";
  return job.date <= LocalDate.parse(today).plusDays(1).toString() ? "open" : "later";
}

const ORDER: readonly TaskState[] = ["assigned", "accepted", "on_site", "done"];

/**
 * The states a clean goes through to get where the cleaner says it is. Somebody who only presses
 * "Finished" was there and had said yes; pressing it twice changes nothing. Null: not possible.
 */
export function cleanSteps(
  from: TaskState,
  to: "accepted" | "on_site" | "done",
): TaskState[] | null {
  if (from === "done" && to === "on_site") return ["on_site"];
  const [a, b] = [ORDER.indexOf(from), ORDER.indexOf(to)];
  if (a < 0) return null;
  return a < b ? ORDER.slice(a + 1, b + 1) : from === to || to === "accepted" ? [] : null;
}

/** "+351 912 345 678" or "00351…" as the digits a chat link needs; null without a country code. */
export function phoneDigits(raw: string): string | null {
  const s = raw
    .replace(/\(0\)/g, "")
    .replace(/[\s().\-/\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  const digits = s.startsWith("+") ? s.slice(1) : s.startsWith("00") ? s.slice(2) : null;
  return digits !== null && /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

export interface CalendarJob {
  id: string;
  date: string;
  windowFrom: string;
  windowTo: string;
  timezone: string;
  title: string;
  address: string;
  /** What else the entry should say; never how to get in, a calendar is shared too easily. */
  about: string;
}

const text = (s: string) =>
  s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** RFC 5545 §3.1: no line longer than 75 octets, and no character cut in two. */
const fold = (line: string): string => {
  const out: string[] = [];
  let cur = "";
  let size = 0;
  for (const ch of line) {
    const n =
      ch.codePointAt(0)! < 0x80 ? 1 : ch.codePointAt(0)! < 0x800 ? 2 : ch.length === 1 ? 3 : 4;
    if (size + n > 74) {
      out.push(cur);
      cur = " ";
      size = 1;
    }
    cur += ch;
    size += n;
  }
  return [...out, cur].join("\r\n");
};
const utc = (ms: number) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

/** A cleaner's jobs for the calendar of their phone (CLN-6), which reads it again by itself. */
export function jobsCalendar(i: {
  name: string;
  jobs: readonly CalendarJob[];
  url: string;
  nowMs: number;
}): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//OTAbridge//Cleaning//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${text(i.name)}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...i.jobs.flatMap((j) => {
      const from = localToInstant(j.date, j.windowFrom, j.timezone);
      const to = localToInstant(j.date, j.windowTo, j.timezone);
      return [
        "BEGIN:VEVENT",
        `UID:${j.id}@otabridge`,
        `DTSTAMP:${utc(i.nowMs)}`,
        `DTSTART:${utc(from)}`,
        // a clean without a deadline takes two hours of the calendar, not the whole day
        `DTEND:${utc(j.windowTo >= "23:00" || to <= from ? from + 2 * 3_600_000 : to)}`,
        `SUMMARY:${text(j.title)}`,
        ...(j.address ? [`LOCATION:${text(j.address)}`] : []),
        `DESCRIPTION:${text([j.about, i.url].filter(Boolean).join("\n"))}`,
        `URL:${i.url}`,
        "END:VEVENT",
      ];
    }),
    "END:VCALENDAR",
    "",
  ];
  return lines.map(fold).join("\r\n");
}
