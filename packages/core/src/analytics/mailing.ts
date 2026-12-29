import { LocalDate } from "../shared/local-date.js";
import { localTime, localToInstant } from "../shared/zone-time.js";
import type { Cadence } from "./reports.js";

/** Reports go out at six in the morning, where the listings are: before the day's work begins. */
export const MAILED_AT = "06:00";

/** The first morning of a cadence on or before `day`: the day itself, its Monday, the 1st. */
const morningOf: Readonly<Record<Cadence, (day: LocalDate) => LocalDate>> = {
  daily: (day) => day,
  weekly: (day) => day.minusDays(day.dayOfWeek - 1),
  monthly: (day) => LocalDate.of(day.year, day.month, 1),
};

const at = (day: LocalDate, timeZone: string): number =>
  localToInstant(day.toString(), MAILED_AT, timeZone);

/** The newest mailing whose hour has come, also when nobody was there to send it. */
export function lastMailing(
  cadence: Cadence,
  nowMs: number,
  timeZone: string,
): { day: LocalDate; atMs: number } {
  const today = LocalDate.parse(localTime(nowMs, timeZone).date);
  const newest = nowMs < at(today, timeZone) ? today.minusDays(1) : today;
  const day = morningOf[cadence](newest);
  return { day, atMs: at(day, timeZone) };
}

/** The morning of the mailing after that one: what a new schedule promises. */
export function nextMailing(cadence: Cadence, nowMs: number, timeZone: string): LocalDate {
  const { day } = lastMailing(cadence, nowMs, timeZone);
  // a week holds one Monday, and 31 days after a 1st is in the month that follows
  return cadence === "daily"
    ? day.plusDays(1)
    : cadence === "weekly"
      ? day.plusDays(7)
      : morningOf.monthly(day.plusDays(31));
}

/**
 * The day a schedule is to go out for now, or null. `settledMs` is when it last went out, or when it
 * was set up: a schedule never begins with a mailing from before it existed.
 */
export function mailingDue(
  cadence: Cadence,
  settledMs: number,
  nowMs: number,
  timeZone: string,
): LocalDate | null {
  const { day, atMs } = lastMailing(cadence, nowMs, timeZone);
  return settledMs < atMs ? day : null;
}
