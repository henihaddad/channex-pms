import { channelTitle } from "../pricing/defaults.js";
import { Money } from "../shared/money.js";
import { byCharacter } from "../shared/text.js";

/** Spec 11 §11.4: threshold and anomaly rules, pure; the job supplies the numbers and applies ALRT-1 rate limits. */
export type AlertType =
  | "low_occupancy"
  | "pickup_behind_stly"
  | "cancellation_spike"
  | "zero_booking_channel"
  | "sync_degraded"
  | "unacked_bookings"
  | "sla_breaches"
  | "review_score_drop"
  | "statement_mismatch"
  /** A scheduled rate import has something for a human to look at (spec 06 §6.5b, YR-4). */
  | "rate_import_pending"
  /** Two parties want the same bed (spec 08 §8.11a). */
  | "double_booking"
  /** A site's calendar could not be read for hours (spec 06 §6.7a, LINK-6). */
  | "calendar_unreadable";

/** What an alert is about: names, days (ISO), amounts and counts, so that a page can word it. */
export type AlertFacts = Record<string, string | number | readonly string[]>;

export interface AlertCandidate {
  type: AlertType;
  /** The property the alert is about, when there is one (the FK on the alert row). */
  propertyId: string | null;
  /** Stable key per subject so the same condition is raised once per day (ALRT-1). */
  key: string;
  severity: "info" | "warning" | "critical";
  /** Plain English, for the API and for a reader who does not know the type. */
  title: string;
  detail: string;
  link: string;
  facts: AlertFacts;
}

export const ALERT_DEFAULTS = {
  lowOccupancyBps: 4000,
  /** Tonight and the six nights after it. */
  lowOccupancyNights: 7,
  /** Fewer free nights than this in a home with one room are an ordinary week. */
  lowOccupancyFree: 3,
  /** A channel is quiet after this long, and after five times the usual wait between two bookings. */
  zeroBookingDays: 14,
  quietFactor: 5,
  /** With fewer bookings than this in the year before, nobody can say what is usual. */
  quietBookings: 3,
  cancellationSpikeFactor: 2,
  /** One or two cancellations in a month are no trend. */
  cancellations: 3,
  slaBreaches: 3,
  reviewDropPoints: 1,
  /** One bad review is read as it comes; it takes two to speak of a month. */
  recentReviews: 2,
  baselineReviews: 5,
};

/**
 * One alert per property for the whole near window, never one per night: a manager
 * opens the calendar for a listing once, and eight listings must not become sixty
 * rows that bury every other signal (spec 11 ALRT-1).
 */
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Sun 8 Nov": a night as a person reads it. */
function nightText(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${WEEKDAY[d.getUTCDay()]!} ${String(d.getUTCDate())} ${MONTH[d.getUTCMonth()]!}`;
}

/** "8, 9 and 12 Nov", "30 Nov, 1 and 2 Dec": nights grouped by month. */
export function nightsText(isos: string[]): string {
  const byMonth = new Map<string, number[]>();
  for (const iso of [...isos].sort(byCharacter)) {
    const d = new Date(`${iso}T00:00:00Z`);
    const k = `${String(d.getUTCFullYear())}-${MONTH[d.getUTCMonth()]!}`;
    byMonth.set(k, [...(byMonth.get(k) ?? []), d.getUTCDate()]);
  }
  const parts = [...byMonth.entries()].map(([k, days]) => {
    const mon = k.split("-")[1]!;
    const list =
      days.length === 1
        ? String(days[0])
        : `${days.slice(0, -1).join(", ")} and ${String(days.at(-1))}`;
    return `${list} ${mon}`;
  });
  return parts.join(", ");
}

export interface NearNight {
  date: string;
  /** 0 is tonight. */
  daysOut: number;
  /** Rooms sold, as a share of the rooms there are; `null` when there is none. */
  occupancyBps: number | null;
  /** Rooms that somebody could still book. */
  left: number;
}

/**
 * Nights of this week that stand empty although they could be sold (spec 11 ALRT-3). A night on
 * which nothing is left to sell is no news: the owner has it, a calendar of another site took it,
 * or the villa was sold as a whole and its floors go with it. In a home with one room a night is
 * sold or it is not, so there it is the week that has to be weak, not a single night of it.
 */
export function lowOccupancy(i: {
  propertyId: string;
  propertyTitle: string;
  /** How many rooms the listing sells. */
  rooms: number;
  nights: readonly NearNight[];
  thresholdBps?: number;
}): AlertCandidate | null {
  const threshold = i.thresholdBps ?? ALERT_DEFAULTS.lowOccupancyBps;
  const week = i.nights.filter(
    (n) => n.daysOut >= 0 && n.daysOut < ALERT_DEFAULTS.lowOccupancyNights,
  );
  const weak = week
    .filter((n) => n.occupancyBps !== null && n.occupancyBps < threshold && n.left > 0)
    .map((n) => n.date)
    .sort((a, b) => a.localeCompare(b));
  const [first] = weak;
  if (first === undefined) return null;
  const single = i.rooms === 1;
  if (single) {
    if (weak.length < ALERT_DEFAULTS.lowOccupancyFree) return null;
    const sold = week.filter((n) => (n.occupancyBps ?? 0) > 0).length;
    if (sold * 10_000 >= threshold * (sold + weak.length)) return null;
  }
  const next = `of the next ${String(ALERT_DEFAULTS.lowOccupancyNights)} nights`;
  const under = `under ${String(threshold / 100)}%`;
  return {
    type: "low_occupancy",
    propertyId: i.propertyId,
    key: i.propertyId,
    severity: "warning",
    title: single
      ? `${i.propertyTitle}: ${String(weak.length)} ${next} still free`
      : weak.length === 1
        ? `${i.propertyTitle}: ${nightText(first)} ${under}`
        : `${i.propertyTitle}: ${String(weak.length)} ${next} ${under}`,
    detail: `${single ? "Free" : `Below ${String(threshold / 100)}%`} on ${nightsText(weak)}. A lower price or a shorter minimum stay may fill them.`,
    link: `/calendar?propertyId=${i.propertyId}&from=${first}`,
    facts: { home: i.propertyTitle, percent: threshold / 100, nights: weak, rooms: i.rooms },
  };
}

/**
 * A channel that brought bookings and has gone quiet (spec 11 ALRT-4). What is quiet depends on what
 * is usual: a flat that gets a booking every other day is looked at after two weeks, a villa that
 * gets one a month is not. The wait begins when the channel was connected here at the earliest.
 */
export function zeroBookingChannel(i: {
  connectionId: string;
  propertyId: string;
  propertyTitle: string;
  channel: string;
  lastBookingAt: string | null;
  activeSince: string;
  now: string;
  /** Bookings in the year up to the last one, and the average number of days between two of them. */
  bookings: number;
  usualDays: number | null;
}): AlertCandidate | null {
  if (i.lastBookingAt === null || i.usualDays === null) return null;
  if (i.bookings < ALERT_DEFAULTS.quietBookings) return null;
  const since = Math.max(Date.parse(i.lastBookingAt), Date.parse(i.activeSince));
  const silentDays = Math.floor((Date.parse(i.now) - since) / 86_400_000);
  const quiet = Math.max(ALERT_DEFAULTS.zeroBookingDays, ALERT_DEFAULTS.quietFactor * i.usualDays);
  if (silentDays < quiet) return null;
  const usual = Math.max(1, Math.round(i.usualDays));
  return {
    type: "zero_booking_channel",
    propertyId: i.propertyId,
    key: i.connectionId,
    severity: "critical",
    title: `${i.propertyTitle}: no ${channelTitle(i.channel)} booking for ${String(silentDays)} days`,
    detail: `It used to bring one every ${usual === 1 ? "day" : `${String(usual)} days`} and has gone quiet: often a silent mapping or connectivity failure.`,
    link: `/channels/${i.connectionId}`,
    facts: { home: i.propertyTitle, channel: channelTitle(i.channel), days: silentDays, usual },
  };
}

export function cancellationSpike(i: {
  propertyId: string;
  propertyTitle: string;
  channel: string;
  recentRateBps: number | null;
  baselineRateBps: number | null;
  recentBookings: number;
  recentCancelled: number;
}): AlertCandidate | null {
  if (i.recentRateBps === null || i.baselineRateBps === null || i.recentBookings < 5) return null;
  if (i.recentCancelled < ALERT_DEFAULTS.cancellations) return null;
  if (i.recentRateBps < Math.max(1000, i.baselineRateBps * ALERT_DEFAULTS.cancellationSpikeFactor))
    return null;
  return {
    type: "cancellation_spike",
    propertyId: i.propertyId,
    key: `${i.propertyId}:${i.channel}`,
    severity: "warning",
    title: `${i.propertyTitle}: ${channelTitle(i.channel)} cancellations at ${String(Math.round(i.recentRateBps / 100))}% (baseline ${String(Math.round(i.baselineRateBps / 100))}%)`,
    detail:
      "Cancellations over the last 30 days are at least twice the 12-month baseline. Check the non-refundable mix and rate parity.",
    link: `/reservations?view=cancelled_this_week`,
    facts: {
      home: i.propertyTitle,
      channel: channelTitle(i.channel),
      now: Math.round(i.recentRateBps / 100),
      before: Math.round(i.baselineRateBps / 100),
    },
  };
}

export function syncDegraded(i: {
  propertyId: string;
  propertyTitle: string;
  failed: number;
  conflicted: number;
  /** Nights that should have been sent long ago. */
  waiting: number;
}): AlertCandidate | null {
  if (i.failed + i.conflicted + i.waiting === 0) return null;
  return {
    type: "sync_degraded",
    propertyId: i.propertyId,
    key: i.propertyId,
    severity: i.failed > 0 ? "critical" : "warning",
    title: `${i.propertyTitle}: ${String(i.failed)} failed, ${String(i.conflicted)} drifted, ${String(i.waiting)} waiting cells`,
    detail:
      "Rates or availability are not what the channels show. Open Sync Health and force a resync if needed.",
    link: `/sync-health`,
    facts: {
      home: i.propertyTitle,
      refused: i.failed,
      different: i.conflicted,
      waiting: i.waiting,
    },
  };
}

export function unackedBookings(i: {
  orgId: string;
  count: number;
  oldestMinutes: number;
}): AlertCandidate | null {
  if (i.count === 0 || i.oldestMinutes < 15) return null;
  return {
    type: "unacked_bookings",
    propertyId: null,
    key: i.orgId,
    severity: "critical",
    title: `${String(i.count)} booking revision(s) not acknowledged for ${String(i.oldestMinutes)} min`,
    detail: "Channex re-sends until we acknowledge; the worker's ack sweep may be down.",
    link: `/sync-health`,
    facts: { count: i.count, minutes: i.oldestMinutes },
  };
}

export function slaBreaches(i: { orgId: string; breaching: number }): AlertCandidate | null {
  if (i.breaching < ALERT_DEFAULTS.slaBreaches) return null;
  return {
    type: "sla_breaches",
    propertyId: null,
    key: i.orgId,
    severity: "warning",
    title: `${String(i.breaching)} guest conversations past their first-response SLA`,
    detail: "Booking.com scores response time; Airbnb inquiries expire.",
    link: `/inbox?view=breaching_sla`,
    facts: { count: i.breaching },
  };
}

export function reviewScoreDrop(i: {
  propertyId: string;
  propertyTitle: string;
  recentAvg: number | null;
  baselineAvg: number | null;
  recentReviews: number;
  baselineReviews: number;
}): AlertCandidate | null {
  if (
    i.recentAvg === null ||
    i.baselineAvg === null ||
    i.recentReviews < ALERT_DEFAULTS.recentReviews ||
    i.baselineReviews < ALERT_DEFAULTS.baselineReviews ||
    i.baselineAvg - i.recentAvg < ALERT_DEFAULTS.reviewDropPoints
  )
    return null;
  return {
    type: "review_score_drop",
    propertyId: i.propertyId,
    key: i.propertyId,
    severity: "warning",
    title: `${i.propertyTitle}: review score ${i.recentAvg.toFixed(1)} vs ${i.baselineAvg.toFixed(1)} baseline`,
    detail: "The last 30 days of reviews score a full point below the previous year.",
    link: `/reviews?property=${i.propertyId}`,
    facts: {
      home: i.propertyTitle,
      now: i.recentAvg.toFixed(1),
      before: i.baselineAvg.toFixed(1),
    },
  };
}

const amount = (minor: number, currency: string): string =>
  `${Money.of(minor, currency).toDecimalString()} ${currency}`;

/**
 * An owner statement and the revenue report must agree (spec 11 §11.3). They stop agreeing in the most
 * ordinary way when a stay changes after its statement went out: the next statement puts that right
 * (17 STMT-4), so it is a piece of news. Anything else is wrong, and may cost an owner money.
 */
export function statementMismatch(i: {
  statementId: string;
  propertyId: string;
  propertyTitle: string;
  period: string;
  statementMinor: number;
  reportMinor: number;
  /** The stays changed since, and there will be another statement. */
  follows: boolean;
  currency: string;
}): AlertCandidate | null {
  if (i.statementMinor === i.reportMinor) return null;
  const [statement, report] = [i.statementMinor, i.reportMinor].map((m) => amount(m, i.currency));
  return {
    type: "statement_mismatch",
    propertyId: i.propertyId,
    key: i.statementId,
    severity: i.follows ? "info" : "critical",
    title: `${i.propertyTitle} ${i.period}: statement revenue ${statement!} ≠ report ${report!}`,
    detail: i.follows
      ? "A stay changed after the statement went out. The next statement to the owner carries the difference."
      : "The sum of statement booking-revenue lines must equal the revenue report on the same basis (spec 11 §11.3).",
    link: `/owners/statements/${i.statementId}`,
    facts: {
      home: i.propertyTitle,
      period: i.period,
      statementMinor: i.statementMinor,
      reportMinor: i.reportMinor,
      currency: i.currency,
      ...(i.follows ? { nextMinor: i.reportMinor - i.statementMinor } : {}),
    },
  };
}

/** ALRT-1: an alert type whose action rate is poor is flagged for tuning rather than silently kept. */
export function noisyTypes(
  stats: ReadonlyArray<{ type: AlertType; raised: number; actioned: number }>,
): AlertType[] {
  return stats.filter((s) => s.raised >= 10 && s.actioned / s.raised < 0.2).map((s) => s.type);
}
