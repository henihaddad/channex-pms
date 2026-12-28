import { localToInstant } from "../operations/index.js";
import type { NoticeKind, NoticeSettings, QuietHours } from "./types.js";
import { topicOf } from "./types.js";

/** When a notice reaches a phone, and when it is worth an email (spec 09 §9.11). */

const MINUTE = 60_000;

/**
 * A guest rarely says everything in one message, and an automatic answer needs a moment: the
 * phone waits this long, unless it cannot wait.
 */
export const MESSAGE_WAITS_MS = 45_000;
/** Somebody at work in the app sees it there first: once they have, their phone stays quiet. */
export const ACTIVE_WAITS_MS = 45_000;
/** Somebody with the app on a device gets this long to look before a mail is written. */
export const MAIL_AFTER_MS = 10 * MINUTE;
/** Without a device the mail is the only way there is. */
export const MAIL_ALONE_AFTER_MS = 2 * MINUTE;
/** One mail holds everything new; the next one waits, unless something is urgent. */
export const MAIL_APART_MS = 15 * MINUTE;
/** More than this many at once, and a phone shows one line for all of them. */
export const PUSH_EACH_UP_TO = 2;

/** News that is only good to know: a mail may carry it, but none is written for it alone. */
const NEVER_ALONE: ReadonlySet<NoticeKind> = new Set(["payment_in", "place_ready", "repair_done"]);
export const mailsAlone = (kind: NoticeKind): boolean => !NEVER_ALONE.has(kind);

/** "HH:MM" and the date on the clock of a zone. */
export function localTime(ms: number, zone: string): { date: string; time: string } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return {
    date: `${p.year!}-${p.month!}-${p.day!}`,
    time: `${p.hour!}:${p.minute!}`,
  };
}

const nextDay = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export function isQuiet(ms: number, q: QuietHours, zone: string): boolean {
  if (!q.on || q.from === q.to) return false;
  const { time } = localTime(ms, zone);
  return q.from < q.to ? time >= q.from && time < q.to : time >= q.from || time < q.to;
}

/** The first moment from `ms` on that is not in the quiet hours: `ms` itself by day. */
export function afterQuiet(ms: number, q: QuietHours, zone: string): number {
  if (!isQuiet(ms, q, zone)) return ms;
  const { date, time } = localTime(ms, zone);
  // still before midnight, the quiet hours end tomorrow
  const day = q.from > q.to && time >= q.from ? nextDay(date) : date;
  const end = localToInstant(day, q.to, zone);
  // the night the clocks change, the hour they end at may come twice or not at all
  return Math.max(ms, isQuiet(end, q, zone) ? end + 60 * MINUTE : end);
}

export interface TellInput {
  kind: NoticeKind;
  /** It cannot wait for the morning: a guest at the door, a clean that starts in a few hours. */
  urgent: boolean;
  atMs: number;
}

/**
 * When the phone rings and when a mail goes out; null where the person does not want it. Both are
 * plans: a notice that was seen, or that settled by itself, is never sent.
 */
export function whenToTell(
  n: TellInput,
  s: NoticeSettings,
  person: { devices: boolean; active: boolean; zone: string },
): { pushAt: number | null; mailAt: number | null } {
  const ways = s.topics[topicOf(n.kind)];
  const zone = s.zone ?? person.zone;
  const awake = (ms: number): number => (n.urgent ? ms : afterQuiet(ms, s.quiet, zone));
  const hold = Math.max(
    n.kind === "message_new" ? MESSAGE_WAITS_MS : 0,
    person.active ? ACTIVE_WAITS_MS : 0,
  );
  const pushAt = ways.push && person.devices ? awake(n.atMs + (n.urgent ? 0 : hold)) : null;
  const wait = pushAt === null ? MAIL_ALONE_AFTER_MS : MAIL_AFTER_MS;
  return { pushAt, mailAt: ways.mail ? awake((pushAt ?? n.atMs) + wait) : null };
}

/** What a phone shows for what is due now: each one, or the urgent ones and a line for the rest. */
export function groupPushes<T extends { urgent: boolean }>(
  due: readonly T[],
): { each: T[]; together: T[] } {
  if (due.length <= PUSH_EACH_UP_TO) return { each: [...due], together: [] };
  const each = due.filter((n) => n.urgent).slice(0, 3);
  const rest = due.filter((n) => !each.includes(n));
  return rest.length <= 1 ? { each: [...due], together: [] } : { each, together: rest };
}
