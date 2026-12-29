import { icsFile, icsInstant, icsText } from "../shared/ics.js";
import { localToInstant } from "../shared/zone-time.js";
import type { CleaningJob } from "./cleaners.js";

/** A clean as somebody finds it in the calendar of their phone. */
export interface CleanInCalendar extends Pick<
  CleaningJob,
  "id" | "date" | "windowFrom" | "windowTo" | "minutes"
> {
  timezone: string;
  /** They have not said yes to it yet: a calendar can show that it is not settled. */
  open: boolean;
  title: string;
  address: string;
  /** What else there is to say; never how to get in, a calendar is shared too easily (CLN-4). */
  about: string;
  /** Where the rest stands. */
  url: string;
}

/** Somebody's cleans for the calendar of their phone (CLN-6), which asks for them again by itself. */
export function cleansCalendar(i: {
  name: string;
  cleans: readonly CleanInCalendar[];
  nowMs: number;
}): string {
  const stamp = icsInstant(i.nowMs);
  return icsFile([
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//OTAbridge//Cleans//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsText(i.name)}`,
    // how often to look again: one name of it is the standard's, the other what most of them read
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...i.cleans.flatMap((c) => {
      const from = localToInstant(c.date, c.windowFrom, c.timezone);
      const until = localToInstant(c.date, c.windowTo, c.timezone);
      // nobody comes that day: it takes as long as the clean, not the rest of the day
      const to = c.windowTo === "23:59" || until <= from ? from + c.minutes * 60_000 : until;
      return [
        "BEGIN:VEVENT",
        `UID:${c.id}@otabridge`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${icsInstant(from)}`,
        `DTEND:${icsInstant(to)}`,
        `SUMMARY:${icsText(c.title)}`,
        `STATUS:${c.open ? "TENTATIVE" : "CONFIRMED"}`,
        ...(c.address ? [`LOCATION:${icsText(c.address)}`] : []),
        `DESCRIPTION:${icsText(c.about)}`,
        `URL:${c.url}`,
        "END:VEVENT",
      ];
    }),
    "END:VCALENDAR",
  ]);
}
