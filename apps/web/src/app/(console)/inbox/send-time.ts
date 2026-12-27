import { localToInstant } from "@pms/core";
import { presetDate, SNOOZE_TIME, snoozeUntil, zonedToday } from "./snooze";

/** When a reply that is ready leaves (spec 09 §9.3); hours are the property's, never the browser's. */
export type SendPreset = "evening" | "morning" | "tomorrow" | "next_week";
export const EVENING = "18:00";
/** A message at night wakes people: from here until the morning the composer offers to wait. */
export const QUIET_FROM = "22:00";
export const QUIET_TO = "08:00";

const wallClock = (now: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone }).format(now);

export const isNight = (hhmm: string): boolean => hhmm >= QUIET_FROM || hhmm < QUIET_TO;

/** The presets worth offering now: no evening once it is past, "this morning" only in the small hours. */
export function sendPresets(
  now: Date,
  timeZone: string,
): Array<{ preset: SendPreset; date: string; time: string }> {
  const at = wallClock(now, timeZone);
  const today = zonedToday(now, timeZone);
  const tomorrow = presetDate("tomorrow", now, timeZone);
  const monday = presetDate("next_week", now, timeZone);
  return [
    ...(at < QUIET_TO ? [{ preset: "morning" as const, date: today, time: SNOOZE_TIME }] : []),
    ...(at >= "09:00" && at < "17:30"
      ? [{ preset: "evening" as const, date: today, time: EVENING }]
      : []),
    { preset: "tomorrow" as const, date: tomorrow, time: SNOOZE_TIME },
    ...(monday !== tomorrow
      ? [{ preset: "next_week" as const, date: monday, time: SNOOZE_TIME }]
      : []),
  ];
}

/** The instant a reply leaves, as ISO; null sends it now, and so does a moment already past. */
export function sendAt(
  input: { preset?: string | null; until?: string | null },
  now: Date,
  timeZone: string,
): string | null {
  const p = sendPresets(now, timeZone).find((x) => x.preset === input.preset);
  const iso = p
    ? new Date(localToInstant(p.date, p.time, timeZone)).toISOString()
    : snoozeUntil({ until: input.until ?? null }, now, timeZone);
  return iso !== null && Date.parse(iso) > now.getTime() + 60_000 ? iso : null;
}
