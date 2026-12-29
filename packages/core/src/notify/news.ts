import { triedAgain } from "../booking-engine/collecting.js";
import { channelKey } from "../pricing/defaults.js";
import type {
  CleanTime,
  Notice,
  NoticeFacts,
  NoticeKind,
  NoticeSettings,
  NoticeTopic,
} from "./types.js";
import { NOTICE_KINDS, NOTICE_TOPICS, topicOf } from "./types.js";
import { dayRoute, type CleaningJob } from "../operations/cleaners.js";
import type { AnswerOutcome } from "../replies/turn.js";
import { LocalDate } from "../shared/local-date.js";
import { localTime } from "../shared/zone-time.js";

/**
 * Which of the things that were written since the last look are worth telling, and to whom
 * (spec 09 §9.11). Pure: the worker reads the rows, these functions decide.
 */

/** One thing to tell. */
export interface News extends Notice {
  propertyId: string | null;
  /** It cannot wait for the morning, nor for its turn among others. */
  urgent: boolean;
  /** The same thing has the same key however often it is looked at. */
  key: string;
  atMs: number;
  /** Only these people; null for everybody who can act on it. */
  only: readonly string[] | null;
  /** Whoever did it knows already; null when nobody of the team did. */
  by: string | null;
  /** Nor for whoever holds this right: they know it from something else. */
  unless?: string;
  /** Nobody has to do anything about it: only for whoever wants to hear of every message. */
  needsNobody?: boolean;
  /** First the people who coordinate; everybody later, when nobody has done anything. */
  coordinatorsFirst?: boolean;
}

const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();

/** Arrivals of today and tomorrow cannot wait. */
const soon = (date: string, zone: string, nowMs: number): boolean =>
  date <= localTime(nowMs + 24 * HOUR, zone).date;

// ---- bookings --------------------------------------------------------------------------------

/** A revision of a booking that nobody in the console wrote, with the booking as it is now. */
export interface WrittenBooking {
  revisionId: string;
  bookingId: string;
  type: "new" | "modified" | "cancelled";
  atMs: number;
  propertyId: string;
  zone: string;
  channel: string | null;
  from: string;
  to: string;
  /** What the guest pays; null when nobody knows. */
  minor: number | null;
  currency: string;
  /** The channel's room and rate are linked to ours. */
  placed: boolean;
  was: { from: string; to: string; minor: number | null } | null;
}

export function bookingNews(rows: readonly WrittenBooking[], nowMs: number): News[] {
  // a stay that is over changes nothing any more
  const live = rows.filter((r) => r.to >= localTime(nowMs, r.zone).date);
  const each = new Map<string, WrittenBooking[]>();
  for (const r of live) each.set(r.bookingId, [...(each.get(r.bookingId) ?? []), r]);
  return [...each.values()].flatMap((own): News[] => {
    const r = own.at(-1)!;
    const isNew = own.some((x) => x.type === "new");
    // booked and cancelled before anybody heard of it: nothing happened
    if (r.type === "cancelled" && isNew) return [];
    const near = soon(r.from, r.zone, nowMs);
    const news = (kind: NoticeKind, urgent: boolean, more: NoticeFacts = {}): News[] => [
      {
        kind,
        subjectId: r.bookingId,
        facts: {
          bookingId: r.bookingId,
          channel: channelKey(r.channel) === "direct" ? null : r.channel,
          from: r.from,
          to: r.to,
          ...(r.minor === null ? {} : { minor: r.minor }),
          currency: r.currency,
          ...more,
        },
        propertyId: r.propertyId,
        urgent,
        // one notice for a booking that nobody can hold a room for, however often it is changed
        key: `${kind}:${kind === "booking_unplaced" ? r.bookingId : r.revisionId}`,
        atMs: r.atMs,
        only: null,
        by: null,
      },
    ];
    if (r.type === "cancelled") return news("booking_cancelled", near);
    if (!r.placed) return news("booking_unplaced", true);
    // changed before anybody heard of it: what is told is the booking as it is now
    if (isNew) return news("booking_new", near);
    // changed twice in a row is one change, from what people know to what is true now
    const { was } = own[0]!;
    if (!was) return [];
    const moved = was.from !== r.from || was.to !== r.to;
    const priced = was.minor !== null && r.minor !== null && was.minor !== r.minor;
    if (!moved && !priced) return [];
    return news("booking_changed", near || (moved && soon(was.from, r.zone, nowMs)), {
      ...(moved ? { wasFrom: was.from, wasTo: was.to } : {}),
      ...(priced ? { wasMinor: was.minor! } : {}),
    });
  });
}

// ---- bookings that could not be read ---------------------------------------------------------

/** What a channel has and the calendar has not, as its alert tells it (spec 05 BK-10). */
export interface UnreadBooking {
  alertId: string;
  propertyId: string;
  zone: string;
  what: "new" | "modified" | "cancelled";
  /** The channel as the booking spells it, and its nights: what of it could be read. */
  channel: string | null;
  from: string | null;
  to: string | null;
  atMs: number;
}

export const unreadNews = (rows: readonly UnreadBooking[], nowMs: number): News[] =>
  rows.map((r) => ({
    kind: "booking_unread",
    subjectId: r.alertId,
    propertyId: r.propertyId,
    facts: {
      ...(r.channel ? { channel: r.channel } : {}),
      ...(r.from && r.to ? { from: r.from, to: r.to } : {}),
      ...(r.what === "new" ? {} : { why: r.what }),
    },
    // the nights of a new one look free here, and every other channel still sells them
    urgent: r.what === "new" || (r.from !== null && soon(r.from, r.zone, nowMs)),
    key: `unread:${r.alertId}`,
    atMs: r.atMs,
    only: null,
    by: null,
  }));

// ---- double bookings -------------------------------------------------------------------------

/** Too many stays for the rooms there are, as their alert tells it (spec 06 §6.2b). */
export interface DoubleBooked {
  alertId: string;
  propertyId: string;
  zone: string;
  /** Sold, and the room is out of use. */
  closed: boolean;
  /** The nights that are short, first to last. */
  nights: readonly string[];
  /** The stay here that was booked last: usually the one to move. */
  bookingId: string | null;
  /** The linked calendar one of the guests is in (spec 06 §6.7a). */
  linkId: string | null;
  atMs: number;
}

export const doubleNews = (rows: readonly DoubleBooked[], nowMs: number): News[] =>
  rows.flatMap((r): News[] => {
    const [first] = r.nights;
    if (!first) return [];
    return [
      {
        kind: "double_booked",
        subjectId: r.alertId,
        propertyId: r.propertyId,
        facts: {
          bookingId: r.bookingId,
          ...(r.linkId ? { linkId: r.linkId } : {}),
          from: first,
          to: LocalDate.parse(r.nights.at(-1)!).plusDays(1).toString(),
          ...(r.closed ? { why: "closed" } : {}),
        },
        urgent: soon(first, r.zone, nowMs),
        key: `double:${r.alertId}`,
        atMs: r.atMs,
        only: null,
        by: null,
      },
    ];
  });

// ---- guests who are not wanted back ----------------------------------------------------------

/** A stay to come of somebody the host does not want back, as its alert tells it (spec 08 GST-5). */
export interface BarredBooking {
  alertId: string;
  propertyId: string;
  zone: string;
  bookingId: string;
  from: string;
  to: string;
  /** Only the name is the same: it may be somebody else. */
  maybe: boolean;
  /** Who said so when the stay was booked already: they know. */
  by: string | null;
  atMs: number;
}

/** It never says who it is or why: a phone lies on a table. */
export const barredNews = (rows: readonly BarredBooking[], nowMs: number): News[] =>
  rows.map((r) => ({
    kind: "barred_guest",
    subjectId: r.alertId,
    propertyId: r.propertyId,
    facts: {
      ...{ bookingId: r.bookingId, from: r.from, to: r.to },
      ...(r.maybe ? { why: "name" } : {}),
    },
    urgent: soon(r.from, r.zone, nowMs),
    key: `barred:${r.alertId}`,
    atMs: r.atMs,
    only: null,
    by: r.by,
  }));

// ---- requests --------------------------------------------------------------------------------

export interface OpenRequest {
  id: string;
  kind: string;
  propertyId: string;
  bookingId: string | null;
  threadId: string | null;
  from: string | null;
  to: string | null;
  atMs: number;
  /** When the channel stops waiting. */
  untilMs: number | null;
}

/** So long before a request ends unanswered, it is said once more. */
export const REQUEST_ENDS_MS = 3 * HOUR;

export function requestNews(rows: readonly OpenRequest[], sinceMs: number, nowMs: number): News[] {
  return rows.flatMap((r) => {
    const left = r.untilMs === null ? Infinity : r.untilMs - nowMs;
    if (left <= 0) return [];
    const base = {
      subjectId: r.id,
      propertyId: r.propertyId,
      only: null,
      by: null,
      facts: {
        bookingId: r.bookingId,
        threadId: r.threadId,
        channel: "AirBNB",
        why: r.kind,
        ...(r.from && r.to ? { from: r.from, to: r.to } : {}),
        ...(r.untilMs === null ? {} : { at: iso(r.untilMs) }),
      },
    };
    const out: News[] = [];
    if (r.atMs > sinceMs)
      out.push({
        ...base,
        kind: "request_new",
        urgent: left <= REQUEST_ENDS_MS,
        key: `request_new:${r.id}`,
        atMs: r.atMs,
      });
    else if (left <= REQUEST_ENDS_MS)
      out.push({
        ...base,
        kind: "request_ending",
        urgent: true,
        key: `request_ending:${r.id}`,
        atMs: nowMs,
      });
    return out;
  });
}

// ---- messages --------------------------------------------------------------------------------

/** A conversation whose guest waits for an answer. */
export interface WaitingThread {
  threadId: string;
  propertyId: string;
  bookingId: string | null;
  channel: string;
  /** The guest's last message: when they wrote it, and when it came in here. */
  message: { id: string; atMs: number; cameMs: number } | null;
  /** What the place does about it by itself; null where people answer. */
  alone: AnsweredAlone | null;
  sinceMs: number;
  dueMs: number | null;
  /** Somebody put it off until later: nobody is late. */
  setAside: boolean;
  urgent: boolean;
  /** Somebody answers for it: the others are not disturbed. */
  assigneeId: string | null;
}

/** What became of a message where the place answers by itself (spec 09 §9.2b). */
export interface AnsweredAlone {
  /** Null as long as nothing was decided. */
  state: AnswerOutcome | null;
  /** When it was. */
  atMs: number | null;
  /** When the answer goes out, while it waits. */
  goesMs: number | null;
  /** Somebody of the team had a hand in it: they know. */
  byPerson: boolean;
}

/**
 * What a guest writes is looked at within a minute, and an answer goes out within the minute after
 * its time. What takes longer than this is not happening: people have to hear of it.
 */
export const ALONE_WITHIN_MS = 3 * 60_000;

/**
 * Since when people have to hear of a message, or whoever wants to hear of each one; null when
 * nobody does (NOTIFY-10). A phone rings for what a place leaves to people, and stays silent for
 * what it answers by itself before anybody would be late.
 */
function heardOf(
  { message, alone, urgent, dueMs }: WaitingThread,
  nowMs: number,
): { atMs: number; goesMs?: number; needsNobody?: boolean } | null {
  if (!message) return null;
  // what is written down has happened, also when the clock of the database is ahead of ours
  const past = (ms: number): number => Math.min(ms, nowMs);
  if (!alone || urgent) return { atMs: past(message.cameMs) };
  const { state, atMs, goesMs, byPerson } = alone;
  if (state === null || atMs === null) return { atMs: message.cameMs + ALONE_WITHIN_MS };
  if (state === "waiting" && goesMs !== null)
    return {
      atMs: past(atMs),
      goesMs,
      needsNobody: goesMs <= Math.max(dueMs ?? 0, atMs + ALONE_WITHIN_MS),
    };
  return state === "left" || (state === "stopped" && !byPerson) ? { atMs: past(atMs) } : null;
}

/** Whoever just heard of a message has this long, before everybody hears that the guest waits. */
const THEIR_MOMENT_MS = 10 * 60_000;

/** When a guest has waited too long. An answer that goes out by itself is late when it did not go. */
function lateAt({ dueMs, setAside, alone }: WaitingThread, heardMs?: number): number | null {
  if (setAside || dueMs === null) return null;
  return alone?.state === "waiting" && alone.goesMs !== null
    ? Math.max(dueMs, alone.goesMs + ALONE_WITHIN_MS)
    : Math.max(dueMs, (heardMs ?? alone?.atMs ?? 0) + THEIR_MOMENT_MS);
}

export function messageNews(
  rows: readonly WaitingThread[],
  sinceMs: number,
  nowMs: number,
): News[] {
  const since = (ms: number | null): boolean => ms !== null && ms > sinceMs && ms <= nowMs;
  return rows.flatMap((r) => {
    const base = {
      subjectId: r.threadId,
      propertyId: r.propertyId,
      by: null,
    };
    const facts: NoticeFacts = {
      threadId: r.threadId,
      bookingId: r.bookingId,
      channel: channelKey(r.channel) === "direct" ? null : r.channel,
    };
    const out: News[] = [];
    const heard = heardOf(r, nowMs);
    const late = lateAt(r, heard?.atMs);
    if (r.message && heard && since(heard.atMs))
      out.push({
        ...base,
        kind: "message_new",
        facts: {
          ...facts,
          messageId: r.message.id,
          at: iso(r.message.atMs),
          ...(heard.goesMs === undefined ? {} : { goes: iso(heard.goesMs) }),
        },
        urgent: r.urgent,
        // left to them after all: that is news again to whoever heard that it goes by itself
        key: `message:${r.message.id}${heard.goesMs === undefined ? "" : ":goes"}`,
        atMs: nowMs,
        only: r.assigneeId ? [r.assigneeId] : null,
        ...(heard.needsNobody ? { needsNobody: true } : {}),
      });
    if (since(late))
      // whoever had it did not answer in time, so everybody hears of it
      out.push({
        ...base,
        kind: "message_waiting",
        facts: { ...facts, at: iso(r.sinceMs) },
        urgent: r.urgent,
        key: `waiting:${r.threadId}:${String(late)}`,
        atMs: nowMs,
        only: null,
      });
    return out;
  });
}

// ---- reviews ---------------------------------------------------------------------------------

export interface WrittenReview {
  id: string;
  propertyId: string;
  bookingId: string | null;
  channel: string;
  rating: number;
  hidden: boolean;
  atMs: number;
  /** When the guest wrote it: an import brings years of them. */
  writtenMs: number;
}

const REVIEW_IS_NEWS_MS = 14 * 24 * HOUR;

export const reviewNews = (rows: readonly WrittenReview[], nowMs: number): News[] =>
  rows
    .filter((r) => nowMs - r.writtenMs < REVIEW_IS_NEWS_MS)
    .map((r) => ({
      kind: "review_new",
      subjectId: r.id,
      propertyId: r.propertyId,
      facts: {
        bookingId: r.bookingId,
        channel: r.channel,
        ...(r.hidden ? { why: "hidden" } : { rating: r.rating }),
      },
      urgent: false,
      key: `review:${r.id}`,
      atMs: r.atMs,
      only: null,
      by: null,
    }));

// ---- money -----------------------------------------------------------------------------------

export interface MoneyWritten {
  id: string;
  /** null for a payout: it is about an owner, not a booking. */
  bookingId: string | null;
  propertyId: string | null;
  from: string | null;
  to: string | null;
  minor: number;
  currency: string;
  atMs: number;
}
export interface RefusedCard extends MoneyWritten {
  tries: number;
  /** What the bank said, in the processor's code. */
  refusal: string;
  /** The guest was sent a link to pay on. */
  link: boolean;
  /** It was for the damage deposit, which is tried once: the guest gets the link by itself. */
  deposit: boolean;
}

/** A booking pays its first instalment as it is made: the notice of the booking says enough. */
export const PAID_AT_BOOKING_MS = 15 * 60_000;

const stayFacts = (r: MoneyWritten): NoticeFacts => ({
  bookingId: r.bookingId,
  ...(r.from && r.to ? { from: r.from, to: r.to } : {}),
  minor: r.minor,
  currency: r.currency,
});

export const paymentNews = (rows: ReadonlyArray<MoneyWritten & { bookedMs: number }>): News[] =>
  rows
    .filter((r) => r.minor > 0 && r.atMs - r.bookedMs > PAID_AT_BOOKING_MS)
    .map((r) => ({
      kind: "payment_in",
      subjectId: r.bookingId ?? r.id,
      propertyId: r.propertyId,
      facts: stayFacts(r),
      urgent: false,
      key: `payment:${r.id}`,
      atMs: r.atMs,
      only: null,
      by: null,
    }));

/** The first refusal and the last: what happens in between is being taken care of. */
export const refusedCardNews = (rows: readonly RefusedCard[]): News[] =>
  rows
    // once it is not tried again the guest has to act, or somebody has to ask
    .map((r) => ({ ...r, final: r.deposit || !triedAgain(r.tries, r.refusal) }))
    .filter((r) => r.tries === 1 || r.final)
    .map((r) => ({
      kind: "card_refused",
      subjectId: r.id,
      propertyId: r.propertyId,
      facts: {
        ...stayFacts(r),
        tries: r.tries,
        why: r.deposit
          ? "deposit"
          : r.final && r.tries > 1
            ? "last"
            : r.link
              ? "link"
              : r.final
                ? "last"
                : "again",
      },
      urgent: false,
      key: `card:${r.id}:${r.final ? "last" : "first"}`,
      atMs: r.atMs,
      only: null,
      by: null,
    }));

/** Money that came when there was no use for it any more (spec 10 §10.4d). */
export interface ReturnedMoney extends MoneyWritten {
  /** Their stay is booked with another payment; otherwise the room had gone to somebody else. */
  twice: boolean;
  /** The processor would not send it back. */
  byHand: boolean;
}
export const returnedNews = (rows: readonly ReturnedMoney[]): News[] =>
  rows.map((r) => ({
    kind: "payment_returned",
    subjectId: r.id,
    propertyId: r.propertyId,
    facts: {
      ...stayFacts(r),
      why: r.twice ? "twice" : "gone",
      ...(r.byHand ? { byHand: true } : {}),
    },
    urgent: false,
    // sent back, and returned by the bank a week later: that is news again
    key: `returned:${r.id}${r.byHand ? ":hand" : ""}`,
    atMs: r.atMs,
    only: null,
    by: null,
  }));

/** A refund or a damage deposit that did not reach the guest's card (spec 10 §10.4b, PAY-9). */
export interface StuckRefund extends MoneyWritten {
  /** What it is about; `id` is the alert it is told once for. */
  of: "refund" | "deposit";
  /** Nobody ever said whether it went. */
  silent: boolean;
}
export const stuckRefundNews = (rows: readonly StuckRefund[]): News[] =>
  rows.map((r) => ({
    kind: "refund_refused",
    subjectId: r.id,
    propertyId: r.propertyId,
    facts: { ...stayFacts(r), why: r.silent ? "silent" : r.of },
    urgent: false,
    key: `refund:${r.id}`,
    atMs: r.atMs,
    only: null,
    by: null,
  }));

export const payoutNews = (rows: ReadonlyArray<MoneyWritten & { statementId: string }>): News[] =>
  rows.map((r) => ({
    kind: "payout_failed",
    subjectId: r.id,
    propertyId: r.propertyId,
    facts: { statementId: r.statementId, minor: r.minor, currency: r.currency },
    urgent: false,
    key: `payout:${r.id}:${String(r.atMs)}`,
    atMs: r.atMs,
    only: null,
    by: null,
  }));

// ---- channels --------------------------------------------------------------------------------

export interface ChannelTrouble {
  id: string;
  type: string;
  connectionId: string | null;
  propertyId: string;
  channel: string | null;
  /** The day it ends, where the channel manager named one. */
  endsOn: string | null;
  atMs: number;
}

const STOPPED: Readonly<Record<string, string>> = {
  disconnect_channel: "off",
  disconnect_listing: "listing",
  credentials_invalid: "refused",
  oauth_expired: "refused",
  channel_removed: "gone",
};

export function channelNews(rows: readonly ChannelTrouble[]): News[] {
  return rows.flatMap((r): News[] => {
    const base = {
      propertyId: r.propertyId,
      urgent: false,
      atMs: r.atMs,
      only: null,
      by: null,
    };
    const day = String(Math.floor(r.atMs / (24 * HOUR)));
    const why = STOPPED[r.type];
    if (why)
      return [
        {
          ...base,
          kind: "channel_stopped",
          subjectId: r.connectionId ?? r.propertyId,
          facts: { channel: r.channel, why },
          key: `channel:${r.connectionId ?? r.propertyId}:${why}:${day}`,
        },
      ];
    if (r.type === "channel_removal_warning" || r.type === "property_removal_warning") {
      const place = r.type === "property_removal_warning";
      return [
        {
          ...base,
          kind: "channel_ending",
          subjectId: (place ? null : r.connectionId) ?? r.propertyId,
          facts: {
            channel: r.channel,
            why: place ? "place" : "channel",
            ...(r.endsOn ? { at: r.endsOn } : {}),
          },
          key: `ending:${(place ? null : r.connectionId) ?? r.propertyId}:${r.endsOn ?? day}`,
        },
      ];
    }
    return [];
  });
}

export const syncNews = (
  rows: ReadonlyArray<{ alertId: string; propertyId: string; failed: number; atMs: number }>,
): News[] =>
  rows
    .filter((r) => r.failed > 0)
    .map((r) => ({
      kind: "sync_refused",
      subjectId: r.alertId,
      propertyId: r.propertyId,
      facts: { count: r.failed },
      urgent: false,
      key: `sync:${r.alertId}`,
      atMs: r.atMs,
      only: null,
      by: null,
    }));

/** Linked calendars that cannot be read, each told once (spec 06 §6.7a, LINK-6). */
export const unreadableNews = (
  rows: ReadonlyArray<{ alertId: string; propertyId: string; linkId: string; atMs: number }>,
): News[] =>
  rows.map((r) => ({
    kind: "calendar_unreadable",
    subjectId: r.alertId,
    propertyId: r.propertyId,
    facts: { linkId: r.linkId },
    // what is booked there closes no nights here, and nobody would notice
    urgent: true,
    key: `calendar:${r.alertId}`,
    atMs: r.atMs,
    only: null,
    by: null,
  }));

// ---- cleaning --------------------------------------------------------------------------------

export interface CleanRow {
  id: string;
  propertyId: string;
  unitId: string;
  clean: CleanTime;
  sameDay: boolean;
}

/** A changeover of today that nobody has, and how far it has been escalated (OPS-4). */
export const openCleanNews = (
  rows: ReadonlyArray<CleanRow & { level: string; arrives: string }>,
  nowMs: number,
): News[] =>
  rows.map((r) => ({
    kind: "changeover_open",
    subjectId: r.id,
    propertyId: r.propertyId,
    facts: { unitId: r.unitId, clean: r.clean, time: r.arrives },
    urgent: true,
    key: `open:${r.id}:${r.level}`,
    atMs: nowMs,
    only: null,
    by: null,
    coordinatorsFirst: r.level === "coordinator",
  }));

/** A clean that starts within this time cannot wait for the morning. */
const CLEAN_IS_NEAR_MS = 10 * HOUR;
const isNear = (c: CleanTime, zone: string, nowMs: number): boolean => {
  const soonest = localTime(nowMs + CLEAN_IS_NEAR_MS, zone);
  return c.date < soonest.date || (c.date === soonest.date && c.from <= soonest.time);
};

/**
 * Somebody said that they cannot do a clean (CLN-5), and nobody has it since. The people whose job
 * it is hear of it first; when it starts within hours, everybody who can give it to somebody else.
 */
export const declinedNews = (
  rows: ReadonlyArray<CleanRow & { zone: string; by: string; atMs: number }>,
  nowMs: number,
): News[] =>
  rows
    .filter((r) => r.clean.date >= localTime(nowMs, r.zone).date)
    .map((r) => {
      const urgent = isNear(r.clean, r.zone, nowMs);
      return {
        kind: "clean_declined",
        subjectId: r.id,
        propertyId: r.propertyId,
        facts: { unitId: r.unitId, clean: r.clean, sameDay: r.sameDay, by: r.by },
        urgent,
        // given to them again, and declined again: that is news again
        key: `declined:${r.id}:${r.by}:${String(r.atMs)}`,
        atMs: r.atMs,
        only: null,
        by: r.by,
        coordinatorsFirst: !urgent,
      };
    });

/** A place somebody arrives at today: the guest can be told that they may come. */
export const readyNews = (
  rows: ReadonlyArray<
    CleanRow & {
      zone: string;
      doneMs: number;
      doneBy: string | null;
      next: { date: string; time: string } | null;
    }
  >,
): News[] =>
  rows
    .filter((r) => r.next !== null && r.next.date === localTime(r.doneMs, r.zone).date)
    .map((r) => ({
      kind: "place_ready",
      subjectId: r.id,
      propertyId: r.propertyId,
      facts: { unitId: r.unitId, clean: r.clean, at: iso(r.doneMs), next: r.next, by: r.doneBy },
      urgent: false,
      // opened again because it was pressed by mistake, and finished then: that is news again
      key: `ready:${r.id}:${String(r.doneMs)}`,
      atMs: r.doneMs,
      only: null,
      by: r.doneBy,
    }));

// ---- somebody's own work ---------------------------------------------------------------------

/** What a person was last told about a clean. */
export interface Told extends CleanTime {
  who: string;
  sameDay: boolean;
}
export interface GivenClean extends CleanRow {
  state: string;
  assigneeId: string | null;
  /** Who gave it last, or took it away. */
  assignedBy: string | null;
  /** It came or went by itself, with who cleans there regularly, and nobody has said yes to it. */
  byItself: boolean;
  told: Told | null;
  zone: string;
}

/**
 * Whoever cleans somewhere regularly expects the next one: what comes, moves or goes by itself is
 * told so many days ahead, and stands on their page before that (CLN-3).
 */
const TOLD_AHEAD_DAYS = 14;

/**
 * What the people who clean have to know, and what they know after it: a clean that is theirs, one
 * that moved, one that is no longer theirs. Compared with what they were told, so nothing is said
 * twice and nothing gets lost, whoever changed it and however often.
 */
export function ownCleanNews(
  rows: readonly GivenClean[],
  nowMs: number,
): { news: News[]; told: Array<{ id: string; told: Told | null }> } {
  const news: News[] = [];
  const told: Array<{ id: string; told: Told | null }> = [];
  for (const r of rows) {
    const theirs =
      (r.state === "assigned" || r.state === "accepted") && r.assigneeId !== null
        ? { who: r.assigneeId, ...r.clean, sameDay: r.sameDay }
        : null;
    const was = r.told;
    const same =
      theirs !== null &&
      was !== null &&
      theirs.who === was.who &&
      theirs.date === was.date &&
      theirs.from === was.from &&
      theirs.to === was.to &&
      theirs.sameDay === was.sameDay;
    if (same || (theirs === null && was === null)) continue;
    told.push({ id: r.id, told: theirs });
    const today = localTime(nowMs, r.zone);
    const soon = LocalDate.parse(today.date).plusDays(TOLD_AHEAD_DAYS).toString();
    const silent = (c: CleanTime): boolean => c.date < today.date || (r.byItself && c.date > soon);
    const near = (c: CleanTime): boolean => isNear(c, r.zone, nowMs);
    const one = (
      kind: NoticeKind,
      who: string,
      facts: NoticeFacts,
      urgent: boolean,
      by: string | null,
    ): News => ({
      kind,
      subjectId: r.id,
      propertyId: r.propertyId,
      facts: { unitId: r.unitId, ...facts },
      urgent,
      key: `${kind}:${r.id}:${String(nowMs)}`,
      atMs: nowMs,
      only: [who],
      by,
      // whoever plans the cleans has heard of the booking it came with
      ...(r.byItself ? { unless: "turnover:assign" } : {}),
    });
    const time = (c: CleanTime): CleanTime => ({ date: c.date, from: c.from, to: c.to });
    if (was && (theirs === null || theirs.who !== was.who) && !silent(was)) {
      // a booking that went away takes the clean with it: that is nobody's doing
      const unneeded = r.state === "cancelled";
      news.push(
        one(
          "clean_gone",
          was.who,
          { clean: time(was), why: unneeded ? "unneeded" : theirs ? "other" : "taken" },
          near(was),
          unneeded ? null : r.assignedBy,
        ),
      );
    }
    if (theirs && !silent(theirs)) {
      if (was?.who !== theirs.who)
        news.push(
          one(
            "clean_given",
            theirs.who,
            { clean: r.clean, sameDay: r.sameDay },
            near(theirs),
            r.assignedBy,
          ),
        );
      else if (was.date !== theirs.date || was.from !== theirs.from || was.to !== theirs.to)
        news.push(
          one(
            "clean_changed",
            theirs.who,
            { clean: r.clean, wasClean: time(was), sameDay: r.sameDay },
            near(theirs) || near(was),
            null,
          ),
        );
    }
  }
  return { news, told };
}

/** The hours at which people look at what tomorrow brings, by the clock of the place. */
export const EVENING = { from: "17:00", to: "20:00" } as const;

/** A clean of tomorrow, with what the order of the day depends on. */
export interface CleanAhead extends CleanRow {
  who: string;
  job: CleaningJob;
}

/**
 * The evening before: one message with everything somebody has tomorrow, in the order in which their
 * page shows it (CLN-3). Once for each day; what comes after it is told by itself.
 */
export function eveningNews(rows: readonly CleanAhead[], nowMs: number): News[] {
  const days = new Map<string, CleanAhead[]>();
  for (const r of rows) {
    const key = `${r.who} ${r.clean.date}`;
    days.set(key, [...(days.get(key) ?? []), r]);
  }
  return [...days.values()].map((mine) => {
    const byId = new Map(mine.map((r) => [r.job.id, r]));
    const inOrder = dayRoute(mine.map((r) => r.job)).map((stop) => byId.get(stop.jobId)!);
    const first = inOrder[0]!;
    return {
      kind: "cleans_tomorrow",
      subjectId: first.id,
      propertyId: first.propertyId,
      facts: { unitId: first.unitId, clean: first.clean, cleans: inOrder.map((r) => r.id) },
      urgent: false,
      key: eveningKey(first.clean.date),
      atMs: nowMs,
      only: [first.who],
      by: null,
    };
  });
}
/** What says that somebody was told of a day already. */
export const eveningKey = (date: string): string => `tomorrow:${date}`;

export interface GivenRepair {
  id: string;
  propertyId: string;
  unitId: string | null;
  assigneeId: string;
  assignedBy: string | null;
  severity: string;
}
const pressing = (severity: string): boolean => severity === "urgent" || severity === "high";

export const repairNews = (rows: readonly GivenRepair[], nowMs: number): News[] =>
  rows.map((r) => ({
    kind: "repair_given",
    subjectId: r.id,
    propertyId: r.propertyId,
    facts: r.unitId ? { unitId: r.unitId } : {},
    urgent: pressing(r.severity),
    key: `repair:${r.id}:${r.assigneeId}:${String(nowMs)}`,
    atMs: nowMs,
    only: [r.assigneeId],
    by: r.assignedBy,
  }));

/** Its own person says that it is fixed: whoever gave it to them can put the room back on sale. */
export const doneRepairNews = (
  rows: ReadonlyArray<{
    id: string;
    propertyId: string;
    unitId: string | null;
    by: string;
    minor: number | null;
    currency: string;
    atMs: number;
  }>,
): News[] =>
  rows.map((r) => ({
    kind: "repair_done",
    subjectId: r.id,
    propertyId: r.propertyId,
    facts: {
      by: r.by,
      ...(r.unitId ? { unitId: r.unitId } : {}),
      ...(r.minor === null ? {} : { minor: r.minor, currency: r.currency }),
    },
    urgent: false,
    // opened again and repaired again: that is news again
    key: `repaired:${r.id}:${String(r.atMs)}`,
    atMs: r.atMs,
    only: null,
    by: r.by,
  }));

// ---- problems and owners ---------------------------------------------------------------------

export const problemNews = (
  rows: ReadonlyArray<{
    id: string;
    propertyId: string;
    unitId: string | null;
    via: string;
    severity: string;
    reportedBy: string | null;
    bookingId: string | null;
    threadId: string | null;
    atMs: number;
  }>,
): News[] =>
  rows.map((r) => ({
    kind: "problem_reported",
    subjectId: r.id,
    propertyId: r.propertyId,
    facts: {
      why: r.via,
      by: r.reportedBy,
      bookingId: r.bookingId,
      threadId: r.threadId,
      ...(r.unitId ? { unitId: r.unitId } : {}),
    },
    urgent: pressing(r.severity),
    key: `problem:${r.id}`,
    atMs: r.atMs,
    only: null,
    by: r.reportedBy,
  }));

export const ownerBlockNews = (
  rows: ReadonlyArray<{
    id: string;
    propertyId: string;
    unitId: string | null;
    from: string;
    to: string;
    atMs: number;
    by: string | null;
  }>,
): News[] =>
  rows.map((r) => ({
    kind: "owner_blocked",
    subjectId: r.id,
    propertyId: r.propertyId,
    facts: { from: r.from, to: r.to, ...(r.unitId ? { unitId: r.unitId } : {}) },
    urgent: false,
    key: `owner_block:${r.id}`,
    atMs: r.atMs,
    only: null,
    by: r.by,
  }));

export const disputeNews = (
  rows: ReadonlyArray<{ statementId: string; propertyId: string; from: string; atMs: number }>,
): News[] =>
  rows.map((r) => ({
    kind: "owner_dispute",
    subjectId: r.statementId,
    propertyId: r.propertyId,
    facts: { from: r.from },
    urgent: false,
    // questioned again after it was settled: that is news again
    key: `dispute:${r.statementId}:${String(r.atMs)}`,
    atMs: r.atMs,
    only: null,
    by: null,
  }));

// ---- all of it -------------------------------------------------------------------------------

/** Everything written since the last look, as the worker reads it. */
export interface WrittenSince {
  bookings: WrittenBooking[];
  unread: UnreadBooking[];
  doubles: DoubleBooked[];
  barred: BarredBooking[];
  requests: OpenRequest[];
  threads: WaitingThread[];
  reviews: WrittenReview[];
  payments: Parameters<typeof paymentNews>[0][number][];
  refusedCards: RefusedCard[];
  returned: ReturnedMoney[];
  stuckRefunds: StuckRefund[];
  payouts: Parameters<typeof payoutNews>[0][number][];
  channels: ChannelTrouble[];
  syncs: Parameters<typeof syncNews>[0][number][];
  unreadable: Parameters<typeof unreadableNews>[0][number][];
  openCleans: Parameters<typeof openCleanNews>[0][number][];
  declinedCleans: Parameters<typeof declinedNews>[0][number][];
  readyCleans: Parameters<typeof readyNews>[0][number][];
  givenCleans: GivenClean[];
  cleansAhead: CleanAhead[];
  repairs: GivenRepair[];
  doneRepairs: Parameters<typeof doneRepairNews>[0][number][];
  problems: Parameters<typeof problemNews>[0][number][];
  ownerBlocks: Parameters<typeof ownerBlockNews>[0][number][];
  disputes: Parameters<typeof disputeNews>[0][number][];
}

/** What of it is news, the oldest first, and what people know about their cleans from now on. */
export function newsIn(
  w: WrittenSince,
  sinceMs: number,
  nowMs: number,
): { news: News[]; told: Array<{ id: string; told: Told | null }> } {
  const own = ownCleanNews(w.givenCleans, nowMs);
  const news = [
    ...bookingNews(w.bookings, nowMs),
    ...unreadNews(w.unread, nowMs),
    ...doubleNews(w.doubles, nowMs),
    ...barredNews(w.barred, nowMs),
    ...requestNews(w.requests, sinceMs, nowMs),
    ...messageNews(w.threads, sinceMs, nowMs),
    ...reviewNews(w.reviews, nowMs),
    ...paymentNews(w.payments),
    ...refusedCardNews(w.refusedCards),
    ...returnedNews(w.returned),
    ...stuckRefundNews(w.stuckRefunds),
    ...payoutNews(w.payouts),
    ...channelNews(w.channels),
    ...syncNews(w.syncs),
    ...unreadableNews(w.unreadable),
    ...openCleanNews(w.openCleans, nowMs),
    ...declinedNews(w.declinedCleans, nowMs),
    ...readyNews(w.readyCleans),
    ...own.news,
    ...eveningNews(w.cleansAhead, nowMs),
    ...repairNews(w.repairs, nowMs),
    ...doneRepairNews(w.doneRepairs),
    ...problemNews(w.problems),
    ...ownerBlockNews(w.ownerBlocks),
    ...disputeNews(w.disputes),
  ];
  return { news: news.sort((a, b) => a.atMs - b.atMs), told: own.told };
}

// ---- who hears it ----------------------------------------------------------------------------

/** The right to act on a topic: whoever holds it for the place is told. Null: only who it names. */
export const TOPIC_RIGHTS: Readonly<Record<NoticeTopic, string | null>> = {
  bookings: "booking:modify",
  requests: "booking:modify",
  messages: "message:send",
  reviews: "review:respond",
  money: "folio:update",
  channels: "channel:update_settings",
  cleaning: "turnover:assign",
  ready: "booking:check_in_out",
  problems: "maintenance:assign",
  owners: "block:manage",
  my_work: null,
};
/** Kinds whose next step needs another right than their topic's. */
const KIND_RIGHTS: Partial<Record<NoticeKind, string>> = {
  payout_failed: "payout:execute",
  owner_dispute: "statement:approve",
  // whoever sets the prices puts them right, without running the channels
  sync_refused: "ari:update_rate",
};
export const rightFor = (kind: NoticeKind): string | null =>
  KIND_RIGHTS[kind] ?? TOPIC_RIGHTS[topicOf(kind)];

/**
 * The topics somebody can hear of at all: what their settings offer. `places` are where their
 * access may be limited to; work of one's own is everybody's topic.
 */
export const topicsFor = (
  person: Pick<NoticePerson, "can">,
  places: readonly string[],
): NoticeTopic[] => {
  const kinds = Object.keys(NOTICE_KINDS) as NoticeKind[];
  return NOTICE_TOPICS.filter((t) =>
    kinds
      .filter((k) => topicOf(k) === t)
      .map(rightFor)
      .some((right) => right === null || [null, ...places].some((p) => person.can(right, p))),
  );
};

export interface NoticePerson {
  id: string;
  /** Whether they hold a right for a place, or for the whole organization when there is none. */
  can: (right: string, propertyId: string | null) => boolean;
  settings?: Pick<NoticeSettings, "everyMessage">;
}

/** The people one piece of news is for. */
function peopleFor<P extends NoticePerson>(n: News, everybody: readonly P[]): P[] {
  const people = n.needsNobody ? everybody.filter((p) => p.settings?.everyMessage) : everybody;
  if (n.only)
    return people.filter((p) => {
      if (!n.only!.includes(p.id) || p.id === n.by) return false;
      if (n.unless && p.can(n.unless, n.propertyId)) return false;
      const right = rightFor(n.kind);
      return right === null || p.can(right, n.propertyId);
    });
  const right = rightFor(n.kind);
  if (right === null) return [];
  const able = people.filter((p) => p.id !== n.by && p.can(right, n.propertyId));
  if (!n.coordinatorsFirst) return able;
  // the people whose job it is, unless everybody who can is also in charge of the place
  const coordinators = able.filter((p) => !p.can("property:update", n.propertyId));
  return coordinators.length > 0 ? coordinators : able;
}

/** So many new bookings in one look are an import, and one line is enough. */
export const BOOKINGS_TOGETHER = 4;
/** So many cleans given at once, or gone at once, are one line. */
export const CLEANS_TOGETHER = 3;

const firstOf = (news: readonly News[]): News =>
  [...news].sort((a, b) => {
    const day = (n: News): string =>
      n.facts.clean ? `${n.facts.clean.date} ${n.facts.clean.from}` : (n.facts.from ?? "");
    return day(a).localeCompare(day(b));
  })[0]!;

/**
 * What the message of the evening names is not told a second time as a clean of its own, nor a
 * guest who still waits as one who has just written.
 */
function withoutTwice(mine: readonly News[]): News[] {
  const named = new Set(
    mine.flatMap((n) => (n.kind === "cleans_tomorrow" ? (n.facts.cleans ?? []) : [])),
  );
  const wait = new Set(mine.flatMap((n) => (n.kind === "message_waiting" ? [n.subjectId] : [])));
  return mine.filter(
    (n) =>
      !(n.kind === "clean_given" && named.has(n.subjectId)) &&
      !(n.kind === "message_new" && wait.has(n.subjectId)),
  );
}

/** Many of a kind at once are one line for the person who hears of them. */
function together(all: readonly News[]): News[] {
  const mine = withoutTwice(all);
  const bookings = mine.filter((n) => n.kind === "booking_new");
  const cleans = [
    { one: "clean_given", many: "cleans_given" },
    { one: "clean_gone", many: "cleans_gone" },
  ] as const;
  const gathered = cleans.flatMap(({ one, many }) => {
    const each = mine.filter((n) => n.kind === one);
    return each.length >= CLEANS_TOGETHER ? [{ one, many, each }] : [];
  });
  const out = mine.filter(
    (n) =>
      !(n.kind === "booking_new" && bookings.length >= BOOKINGS_TOGETHER) &&
      !gathered.some((g) => g.one === n.kind),
  );
  if (bookings.length >= BOOKINGS_TOGETHER) {
    const each = new Map<string | null, number>();
    for (const n of bookings) {
      const channel = n.facts.channel ?? null;
      each.set(channel, (each.get(channel) ?? 0) + 1);
    }
    const last = bookings.at(-1)!;
    out.push({
      ...last,
      kind: "bookings_new",
      facts: { count: bookings.length, each: [...each].sort((a, b) => b[1] - a[1]) },
      propertyId: bookings.every((n) => n.propertyId === last.propertyId) ? last.propertyId : null,
      urgent: bookings.some((n) => n.urgent),
      key: `bookings_new:${last.key}`,
    });
  }
  for (const { many, each } of gathered) {
    const first = firstOf(each);
    out.push({
      ...first,
      kind: many,
      facts: { ...first.facts, count: each.length },
      urgent: each.some((n) => n.urgent),
      key: `${many}:${first.key}`,
    });
  }
  return out;
}

/** Who is told what: each person their own list, with nothing in it they cannot act on. */
export function tellings<P extends NoticePerson>(
  news: readonly News[],
  people: readonly P[],
): Array<{ person: P; news: News[] }> {
  const mine = new Map<string, News[]>();
  for (const n of news)
    for (const p of peopleFor(n, people)) mine.set(p.id, [...(mine.get(p.id) ?? []), n]);
  return people.flatMap((person) => {
    const own = mine.get(person.id);
    return own ? [{ person, news: together(own) }] : [];
  });
}
