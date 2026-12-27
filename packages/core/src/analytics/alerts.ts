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
  /** Smart pricing has prices waiting for a yes (spec 06 §6.5c). */
  | "price_tips"
  /** Two stays want the same rooms on the same nights (spec 06 §6.2b). */
  | "double_booking"
  /** Somebody is booked on nights that were closed, or in a unit that is out of order. */
  | "booked_while_closed";

export interface AlertCandidate {
  type: AlertType;
  /** The property the alert is about, when there is one (the FK on the alert row). */
  propertyId: string | null;
  /** Stable key per subject so the same condition is raised once per day (ALRT-1). */
  key: string;
  severity: "info" | "warning" | "critical";
  /** English, for the log and for alerts raised before `params` existed. */
  title: string;
  detail: string;
  link: string;
  /** What the sentence is made of, so the console can write it in the reader's language. */
  params?: AlertParams;
}
export type AlertParams = Record<string, string | number>;

export const ALERT_DEFAULTS = {
  lowOccupancyBps: 4000,
  lowOccupancyDaysOut: 7,
  zeroBookingDays: 14,
  cancellationSpikeFactor: 2,
  slaBreaches: 3,
  reviewDropPoints: 1,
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
  for (const iso of [...isos].sort()) {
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

export function lowOccupancy(i: {
  propertyId: string;
  propertyTitle: string;
  nights: Array<{ date: string; occupancyBps: number | null; daysOut: number }>;
  thresholdBps?: number;
}): AlertCandidate | null {
  const threshold = i.thresholdBps ?? ALERT_DEFAULTS.lowOccupancyBps;
  const weak = i.nights
    .filter(
      (n) =>
        n.occupancyBps !== null &&
        n.daysOut >= 0 &&
        n.daysOut <= ALERT_DEFAULTS.lowOccupancyDaysOut &&
        n.occupancyBps < threshold,
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const first = weak[0];
  if (!first) return null;
  const pctText = `${String(threshold / 100)}%`;
  return {
    type: "low_occupancy",
    propertyId: i.propertyId,
    key: i.propertyId,
    severity: "warning",
    title:
      weak.length === 1
        ? `${i.propertyTitle}: ${nightText(first.date)} under ${pctText}`
        : `${i.propertyTitle}: ${String(weak.length)} of the next ${String(ALERT_DEFAULTS.lowOccupancyDaysOut)} nights under ${pctText}`,
    detail: `Below ${pctText} on ${nightsText(weak.map((n) => n.date))}. A lower price or a shorter minimum stay may fill them.`,
    link: `/calendar?propertyId=${i.propertyId}&from=${first.date}`,
    params: {
      place: i.propertyTitle,
      count: weak.length,
      percent: threshold / 100,
      dates: weak.map((n) => n.date).join(","),
    },
  };
}

export function zeroBookingChannel(i: {
  connectionId: string;
  propertyId: string;
  propertyTitle: string;
  channel: string;
  lastBookingAt: string | null;
  activeSince: string;
  now: string;
  days?: number;
}): AlertCandidate | null {
  const days = i.days ?? ALERT_DEFAULTS.zeroBookingDays;
  const since = i.lastBookingAt ?? i.activeSince;
  const silentDays = Math.floor((Date.parse(i.now) - Date.parse(since)) / 86_400_000);
  if (i.lastBookingAt === null || silentDays < days) return null;
  return {
    type: "zero_booking_channel",
    propertyId: i.propertyId,
    key: i.connectionId,
    severity: "critical",
    title: `${i.propertyTitle}: no ${i.channel} booking for ${String(silentDays)} days`,
    detail:
      "This channel produced bookings before and has gone quiet: usually a silent mapping or connectivity failure.",
    link: `/channels/${i.connectionId}`,
    params: { place: i.propertyTitle, channel: i.channel, days: silentDays },
  };
}

export function cancellationSpike(i: {
  propertyId: string;
  propertyTitle: string;
  channel: string;
  recentRateBps: number | null;
  baselineRateBps: number | null;
  recentBookings: number;
}): AlertCandidate | null {
  if (i.recentRateBps === null || i.baselineRateBps === null || i.recentBookings < 5) return null;
  if (i.recentRateBps < Math.max(1000, i.baselineRateBps * ALERT_DEFAULTS.cancellationSpikeFactor))
    return null;
  return {
    type: "cancellation_spike",
    propertyId: i.propertyId,
    key: `${i.propertyId}:${i.channel}`,
    severity: "warning",
    title: `${i.propertyTitle}: ${i.channel} cancellations at ${String(Math.round(i.recentRateBps / 100))}% (baseline ${String(Math.round(i.baselineRateBps / 100))}%)`,
    detail:
      "Cancellations over the last 30 days are at least twice the 12-month baseline. Check the non-refundable mix and rate parity.",
    link: `/reservations?view=cancelled_this_week`,
    params: {
      place: i.propertyTitle,
      channel: i.channel,
      percent: Math.round(i.recentRateBps / 100),
      usual: Math.round(i.baselineRateBps / 100),
    },
  };
}

export function syncDegraded(i: {
  propertyId: string;
  propertyTitle: string;
  failed: number;
  conflicted: number;
  pending: number;
}): AlertCandidate | null {
  if (i.failed + i.conflicted === 0 && i.pending < 500) return null;
  return {
    type: "sync_degraded",
    propertyId: i.propertyId,
    key: i.propertyId,
    severity: i.failed > 0 ? "critical" : "warning",
    title: `${i.propertyTitle}: ${String(i.failed)} failed, ${String(i.conflicted)} drifted, ${String(i.pending)} pending cells`,
    detail:
      "Rates or availability are not what the channels show. Open Sync Health and force a resync if needed.",
    link: `/sync-health`,
    params: {
      place: i.propertyTitle,
      failed: i.failed,
      conflicted: i.conflicted,
      pending: i.pending,
    },
  };
}

/**
 * Two parties on the way to one door, or one on the way to a closed one. Raised the moment it
 * happens, not on the hour, and about bookings, not people: names stay in the reservation.
 */
export function doubleBooked(i: {
  kind: "stays" | "closed";
  /** The same for as long as it is the same stays, whichever of their nights are left. */
  key: string;
  /** The stay that was booked last: usually the one that has to move. */
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  /** Every booking involved. */
  bookings: string[];
  nights: string[];
}): AlertCandidate {
  const n = i.bookings.length;
  return {
    type: i.kind === "stays" ? "double_booking" : "booked_while_closed",
    propertyId: i.propertyId,
    key: i.key,
    severity: "critical",
    title:
      i.kind === "stays"
        ? `${i.propertyTitle}: ${n > 1 ? `${String(n)} bookings` : "more rooms booked than there are"} on ${nightsText(i.nights)}`
        : `${i.propertyTitle}: booked on nights that are closed, ${nightsText(i.nights)}`,
    detail:
      i.kind === "stays"
        ? "They cannot all stay there. Move one to another listing before the guests arrive."
        : "The guest is still expected. Move the stay to another listing, or open the nights again.",
    // straight to the way out: both stays side by side, and where one of them could go
    link: `/reservations/${i.bookingId}/move`,
    params: {
      place: i.propertyTitle,
      stays: n,
      dates: i.nights.join(","),
      bookings: i.bookings.join(","),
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
    params: { count: i.count, minutes: i.oldestMinutes },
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
    params: { count: i.breaching },
  };
}

export function reviewScoreDrop(i: {
  propertyId: string;
  propertyTitle: string;
  recentAvg: number | null;
  baselineAvg: number | null;
}): AlertCandidate | null {
  if (
    i.recentAvg === null ||
    i.baselineAvg === null ||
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
    params: {
      place: i.propertyTitle,
      score: i.recentAvg.toFixed(1),
      usual: i.baselineAvg.toFixed(1),
    },
  };
}

export function statementMismatch(i: {
  statementId: string;
  propertyId: string;
  propertyTitle: string;
  period: string;
  statementMinor: number;
  reportMinor: number;
  currency?: string;
}): AlertCandidate | null {
  if (i.statementMinor === i.reportMinor) return null;
  return {
    type: "statement_mismatch",
    propertyId: i.propertyId,
    key: i.statementId,
    severity: "critical",
    title: `${i.propertyTitle} ${i.period}: statement revenue ${String(i.statementMinor)} ≠ report ${String(i.reportMinor)}`,
    detail:
      "The sum of statement booking-revenue lines must equal the revenue report on the same basis (spec 11 §11.3).",
    link: `/owners/statements/${i.statementId}`,
    params: {
      place: i.propertyTitle,
      period: i.period,
      statementMinor: i.statementMinor,
      reportMinor: i.reportMinor,
      ...(i.currency ? { currency: i.currency } : {}),
    },
  };
}

/** ALRT-1: an alert type whose action rate is poor is flagged for tuning rather than silently kept. */
export function noisyTypes(
  stats: ReadonlyArray<{ type: AlertType; raised: number; actioned: number }>,
): AlertType[] {
  return stats.filter((s) => s.raised >= 10 && s.actioned / s.raised < 0.2).map((s) => s.type);
}
