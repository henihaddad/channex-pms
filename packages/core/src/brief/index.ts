import { Temporal } from "temporal-polyfill";
import type { Brief, BriefNeedKind, BriefSetting } from "./types.js";

export type {
  Brief,
  BriefBooked,
  BriefClean,
  BriefDone,
  BriefNeed,
  BriefNeedKind,
  BriefSetting,
  BriefStay,
} from "./types.js";

/** A morning: later in the day the Today page is the better place to look. */
export const BRIEF_HOURS = [5, 6, 7, 8, 9, 10, 11] as const;

/** Every day, because guests arrive on Sundays too. Nobody gets it before they asked for it. */
export const NEW_BRIEF: Omit<BriefSetting, "timezone"> = {
  enabled: false,
  hour: 7,
  weekdays: [1, 2, 3, 4, 5, 6, 7],
};

/** A worker that was down at the hour still sends it, for as long as it is of use. */
export const BRIEF_HOURS_LATE = 4;

/**
 * Whose morning it is: the day the brief is due for, or null. The hour and the weekday are the
 * reader's own, on whatever offset their clock has that day (DAY-2).
 */
export function briefDue(
  setting: BriefSetting,
  /** The last day one was made for. */
  madeFor: string | null,
  nowIso: string,
): string | null {
  if (!setting.enabled) return null;
  const here = Temporal.Instant.from(nowIso).toZonedDateTimeISO(setting.timezone);
  if (here.hour < setting.hour || here.hour >= setting.hour + BRIEF_HOURS_LATE) return null;
  if (!setting.weekdays.includes(here.dayOfWeek)) return null;
  const day = here.toPlainDate().toString();
  return madeFor !== null && madeFor >= day ? null : day;
}

/** The next day one is made for, so that a host can see that it is set up right; null when it is off. */
export function nextBrief(
  setting: BriefSetting,
  madeFor: string | null,
  nowIso: string,
): string | null {
  if (!setting.enabled) return null;
  const here = Temporal.Instant.from(nowIso).toZonedDateTimeISO(setting.timezone);
  const today = here.toPlainDate();
  // eight days: today a week from now, when this morning is over and only today is chosen
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = today.add({ days: ahead });
    if (!setting.weekdays.includes(day.dayOfWeek)) continue;
    if (ahead === 0 && here.hour >= setting.hour + BRIEF_HOURS_LATE) continue;
    if (madeFor !== null && madeFor >= day.toString()) continue;
    return day.toString();
  }
  return null;
}

/**
 * Who can put a thing right: one of these rights is enough (spec 02 §2.4). What somebody can only
 * look at waits for another person, so neither the Today page nor the mail asks them (DAY-4).
 */
export const PUT_RIGHT_BY = {
  double_booking: ["block:manage", "booking:cancel", "message:send"],
  request: ["booking:modify"],
  unmapped: ["booking:resolve_unmapped"],
  waiting: ["message:send"],
  quote: ["booking:create"],
  clean: ["turnover:assign"],
  room: ["booking:assign_unit"],
  registration: ["booking:modify"],
  payout: ["payout:execute"],
  statement: ["statement:approve", "statement:send"],
  sync: ["ari:force_resync"],
  calendar: ["channel:update_settings"],
} as const satisfies Readonly<Record<BriefNeedKind, readonly string[]>>;

/** Whether there is anything worth a mail: on a quiet day none is sent (DAY-3). */
export const briefIsEmpty = (b: Brief): boolean =>
  b.needs.length === 0 &&
  b.arrivals.length === 0 &&
  b.departures.length === 0 &&
  b.cleans.length === 0 &&
  b.booked.length === 0;

/** A name the browser sent: whether a clock can be read in it. */
export function isTimeZone(name: string): boolean {
  try {
    Temporal.Instant.from("2026-01-01T00:00:00Z").toZonedDateTimeISO(name);
    return true;
  } catch {
    return false;
  }
}
