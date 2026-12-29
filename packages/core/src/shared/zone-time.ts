/**
 * Hours on the clock of a place. A night is a `LocalDate`; this is for "at ten in the morning
 * there", which the automatic messages ask for thousands of times a minute, so nothing here builds
 * a formatter twice.
 */

import { LocalDate } from "./local-date.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const clocks = new Map<string, Intl.DateTimeFormat>();

function clockOf(zone: string): Intl.DateTimeFormat {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    clocks.set(zone, clock);
  }
  return clock;
}

/** What the clock there shows, read as if it were UTC. */
function shown(ms: number, zone: string): number {
  const part: Record<string, number> = {};
  for (const p of clockOf(zone).formatToParts(ms)) part[p.type] = Number(p.value);
  return Date.UTC(part.year!, part.month! - 1, part.day, part.hour, part.minute);
}

/** How far the clock there is ahead of UTC. */
const ahead = (ms: number, zone: string): number =>
  shown(ms, zone) - Math.floor(ms / MINUTE) * MINUTE;

/** Per zone and date: how far ahead the clock is just before that day and just after it. */
const around = new Map<string, Map<string, readonly [number, number]>>();
const DATES_KEPT = 2_000;

function aheadAround(date: string, zone: string): readonly [number, number] {
  let days = around.get(zone);
  if (!days) around.set(zone, (days = new Map<string, readonly [number, number]>()));
  let pair = days.get(date);
  if (!pair) {
    const midnight = Date.parse(`${date}T00:00:00Z`);
    if (days.size >= DATES_KEPT) days.clear();
    pair = [ahead(midnight - DAY, zone), ahead(midnight + 2 * DAY, zone)];
    days.set(date, pair);
  }
  return pair;
}

/**
 * The instant at which the clock of a zone shows this time on this date. In the night the clocks
 * change, an hour that comes twice is the first one, and one that never comes is the hour after it.
 */
export function localToInstant(date: string, time: string, zone: string): number {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  const [before, after] = aheadAround(date, zone);
  const first = wanted - before;
  if (before === after || shown(first, zone) === wanted) return first;
  const second = wanted - after;
  return shown(second, zone) === wanted ? second : first;
}

/** The date and "HH:MM" on the clock of a zone. */
export function localTime(ms: number, zone: string): { date: string; time: string } {
  const there = new Date(shown(ms, zone)).toISOString();
  return { date: there.slice(0, 10), time: there.slice(11, 16) };
}

/** Some hours of every day, "HH:MM" to "HH:MM"; `to` is the first minute after them. */
export interface Hours {
  from: string;
  to: string;
}

/** Is it between these hours there? They may run past midnight; the same hour twice is never. */
export function isWithin(ms: number, h: Hours, zone: string): boolean {
  if (h.from === h.to) return false;
  const { time } = localTime(ms, zone);
  return h.from < h.to ? time >= h.from && time < h.to : time >= h.from || time < h.to;
}

/** The first moment from `ms` on that is outside these hours: `ms` itself when it already is. */
export function firstAfter(ms: number, h: Hours, zone: string): number {
  if (!isWithin(ms, h, zone)) return ms;
  const { date, time } = localTime(ms, zone);
  // still before midnight, they end tomorrow
  const day = h.from > h.to && time >= h.from ? LocalDate.parse(date).plusDays(1).toString() : date;
  const end = localToInstant(day, h.to, zone);
  // the night the clocks change, the hour they end at may come twice or not at all
  return Math.max(ms, isWithin(end, h, zone) ? end + 60 * MINUTE : end);
}

/** A time zone this runtime knows. */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || zone === "") return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
