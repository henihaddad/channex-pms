import { localToInstant } from "../operations/routing.js";
import { LocalDate } from "../shared/local-date.js";
import type { Authority } from "./types.js";

const HOUR = 3_600_000;

export interface FilingStay {
  arrivalDate: string;
  departureDate: string;
  /** Property-local `HH:MM`, the agreed one where one was agreed. */
  checkInTime: string;
  timezone: string;
}

export interface FilingWindow {
  /** Nobody may be reported before they have come. */
  from: string;
  due: string;
}

/** The nth Monday-to-Friday after a day. Public holidays only give the host more time. */
export function workingDayAfter(day: string, n: number): string {
  let d = LocalDate.parse(day);
  for (let left = n; left > 0;) {
    d = d.plusDays(1);
    if (d.dayOfWeek < 6) left--;
  }
  return d.toString();
}

/**
 * From when to when a stay can be reported:
 *
 * - Portugal: three working days after the day of arrival (Lei 23/2007, art. 16).
 * - Spain: 24 hours from the start of the stay (Real Decreto 933/2021, art. 6.3).
 * - Italy: 24 hours from arriving, six when they stay one night (art. 109 TULPS, and the
 *   portal's own manual).
 * - France: nothing is sent, the host keeps the signed form.
 */
export function filingWindow(authority: Authority, stay: FilingStay): FilingWindow | null {
  if (authority === "police_form") return null;
  const start = localToInstant(stay.arrivalDate, stay.checkInTime, stay.timezone);
  const at = (ms: number): string => new Date(ms).toISOString();
  if (authority === "siba") {
    const last = LocalDate.parse(workingDayAfter(stay.arrivalDate, 3)).plusDays(1).toString();
    return { from: at(start), due: at(localToInstant(last, "00:00", stay.timezone)) };
  }
  const oneNight =
    LocalDate.parse(stay.arrivalDate).daysUntil(LocalDate.parse(stay.departureDate)) <= 1;
  const hours = authority === "alloggiati" && oneNight ? 6 : 24;
  return { from: at(start), due: at(start + hours * HOUR) };
}

/**
 * - `nobody`: no guest the authority wants to hear of.
 * - `answers`: something is missing, and it is not late yet.
 * - `later`: everything is there; it can be sent once they have come.
 * - `open`: to be sent now.
 * - `late`: the time is up.
 * - `filed`, `changed`: sent; and something is different since.
 * - `form`: France, the signed form is with the host.
 */
export type FilingState =
  "nobody" | "answers" | "later" | "open" | "late" | "filed" | "changed" | "form";

export interface FilingFacts {
  /** Guests the authority hears of; `null` while a nationality is missing. */
  reported: number | null;
  /** Whether every question they have to answer is answered. */
  complete: boolean;
  filed: { fingerprint: string } | null;
  /** What would be sent today; compared with what was sent. */
  fingerprint: string;
  window: FilingWindow | null;
  now: string;
}

export function filingState(f: FilingFacts): FilingState {
  if (f.filed) return f.filed.fingerprint === f.fingerprint ? "filed" : "changed";
  if (f.reported === 0) return "nobody";
  if (f.window === null) return f.complete ? "form" : "answers";
  if (f.now >= f.window.due) return "late";
  if (!f.complete) return "answers";
  return f.now >= f.window.from ? "open" : "later";
}

/** The kept answers go on this day; never before the stay is over. */
export const KEPT_WITHOUT_RULE_DAYS = 30;

/**
 * How long the answers may be kept, as the last day they are:
 *
 * - Portugal: a year from the day after the departure was reported (Lei 23/2007, art. 15.5).
 * - Spain: three years from the end of the stay (Real Decreto 933/2021, art. 5.3).
 * - Italy: until they have been sent, and no longer (DM 7 January 2013, art. 4-bis).
 * - France: six months (CESEDA, art. R814-3).
 * - Anywhere else, and in Italy when nobody marked them as sent: thirty days (spec 13 §13.4).
 */
export function keptUntil(
  authority: Authority | null,
  departureDate: string,
  /** The day the stay was marked as sent. */
  filedOn: string | null,
): string {
  const end = LocalDate.parse(departureDate);
  const years = (day: LocalDate, n: number): LocalDate => {
    const iso = day.toString();
    const leap = iso.endsWith("-02-29");
    return LocalDate.parse(`${Number(iso.slice(0, 4)) + n}${leap ? "-02-28" : iso.slice(4)}`);
  };
  switch (authority) {
    case "siba": {
      const sent = filedOn !== null && filedOn > departureDate ? LocalDate.parse(filedOn) : end;
      return years(sent.plusDays(1), 1).toString();
    }
    case "ses":
      return years(end, 3).toString();
    case "police_form":
      return end.plusDays(184).toString();
    case "alloggiati":
      return filedOn ?? end.plusDays(KEPT_WITHOUT_RULE_DAYS).toString();
    case null:
      return end.plusDays(KEPT_WITHOUT_RULE_DAYS).toString();
  }
}
