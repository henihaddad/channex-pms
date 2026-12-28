import type { UnreadableRevision } from "../connectivity/port.js";
import { turnedAway } from "../guests/barred.js";
import type { Likeness } from "../guests/who.js";
import type { Reminder } from "../reservations/channel-reports.js";
import { channelKey, channelName } from "../pricing/defaults.js";
import { Money } from "../shared/money.js";

/** Spec 11 §11.4: threshold and anomaly rules, pure; the job supplies the numbers and applies ALRT-1 rate limits. */
export const ALERT_TYPES = [
  "low_occupancy",
  "pickup_behind_stly",
  "cancellation_spike",
  "zero_booking_channel",
  "sync_degraded",
  "unacked_bookings",
  "sla_breaches",
  "review_score_drop",
  "statement_mismatch",
  /** A scheduled rate import has something for a human to look at (spec 06 §6.5b, YR-4). */
  "rate_import_pending",
  /** Two stays want the same rooms on the same nights (spec 06 §6.2b). */
  "double_booking",
  /** Somebody is booked on nights that were closed, or in a unit that is out of order. */
  "booked_while_closed",
  /** A reservation, or a change to one, that reached us and could not be taken in (spec 05 BK-10). */
  "booking_not_taken",
  /** Another program on the same listing acknowledges reservations before we see them (BK-11). */
  "bookings_taken_elsewhere",
  /** Booking.com does not know yet that a guest never came (BK-13). */
  "no_show_not_told",
  /** The channel did not take in what it was told about a booking. */
  "channel_not_told",
  /** The guest gave no other card while they had time. */
  "card_not_replaced",
  /** A guest the host does not want back has booked, or looks like it (GST-5). */
  "barred_guest_booked",
  /** One tried to on the host's own page, and was not taken. */
  "barred_guest_refused",
] as const;

export type AlertType = (typeof ALERT_TYPES)[number];

export interface AlertCandidate {
  type: AlertType;
  /** The property the alert is about, when there is one (the FK on the alert row). */
  propertyId: string | null;
  /** Stable key per subject so the same condition is raised once per day (ALRT-1). */
  key: string;
  severity: "info" | "warning" | "critical";
  /** In English, for an email or a log line; a screen says it from `facts`, in the reader's language. */
  title: string;
  detail: string;
  link: string;
  facts: AlertFacts;
}

/** The numbers and names in an alert's sentence, by name. */
export type AlertFacts = Record<string, string | number | string[]>;

export const ALERT_DEFAULTS = {
  lowOccupancyBps: 4000,
  lowOccupancyDaysOut: 7,
  zeroBookingDays: 14,
  /** Quiet for this many times its usual pause between two bookings, on a channel that sells. */
  zeroBookingFactor: 4,
  zeroBookingMin: 5,
  cancellationSpikeFactor: 2,
  /** One guest who changed their mind is not a spike. */
  cancellationSpikeMin: 2,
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
    facts: { nights: weak.map((n) => n.date), pct: threshold / 100 },
  };
}

/**
 * A channel that sold and has gone quiet. Quiet compares with its own rhythm: three weeks without
 * a booking is normal where one comes a month, and a broken mapping where three come a week.
 */
export function zeroBookingChannel(i: {
  connectionId: string;
  propertyId: string;
  propertyTitle: string;
  channel: string;
  /** Bookings of the last year, and the first and last of them. */
  bookings: number;
  firstBookingAt: string | null;
  lastBookingAt: string | null;
  now: string;
}): AlertCandidate | null {
  if (!i.firstBookingAt || !i.lastBookingAt || channelKey(i.channel) === "direct") return null;
  if (i.bookings < ALERT_DEFAULTS.zeroBookingMin) return null;
  const last = Date.parse(i.lastBookingAt);
  const pause = (last - Date.parse(i.firstBookingAt)) / (i.bookings - 1);
  const silence = Date.parse(i.now) - last;
  const silentDays = Math.floor(silence / 86_400_000);
  if (silentDays < ALERT_DEFAULTS.zeroBookingDays) return null;
  if (silence < pause * ALERT_DEFAULTS.zeroBookingFactor) return null;
  return {
    type: "zero_booking_channel",
    propertyId: i.propertyId,
    key: i.connectionId,
    severity: "critical",
    title: `${i.propertyTitle}: no ${channelName(i.channel)} booking for ${String(silentDays)} days`,
    detail:
      "This channel booked regularly and has gone quiet: usually a silent mapping or connectivity failure.",
    link: `/channels/${i.connectionId}`,
    facts: { channel: channelKey(i.channel), days: silentDays },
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
  const cancelled = Math.round((i.recentRateBps * i.recentBookings) / 10_000);
  if (cancelled < ALERT_DEFAULTS.cancellationSpikeMin) return null;
  const pct = Math.round(i.recentRateBps / 100);
  const usual = Math.round(i.baselineRateBps / 100);
  return {
    type: "cancellation_spike",
    propertyId: i.propertyId,
    key: `${i.propertyId}:${i.channel}`,
    severity: "warning",
    title: `${i.propertyTitle}: ${channelName(i.channel)} cancellations at ${String(pct)}% (usually ${String(usual)}%)`,
    detail:
      "Cancellations over the last 30 days are at least twice the 12-month baseline. Check the non-refundable mix and rate parity.",
    link: `/reservations?view=cancelled_this_week`,
    facts: { channel: channelKey(i.channel), cancelled, pct, usual },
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
    facts: { failed: i.failed, differ: i.conflicted, waiting: i.pending },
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
    facts: { stays: n, nights: i.nights, bookings: i.bookings },
  };
}

/**
 * A reservation the channel has and we do not. It tries again by itself every minute, but until it
 * is in, its nights look free: the host has to know at once. What it says is what could be read.
 */
export function bookingNotTaken(i: {
  propertyId: string;
  propertyTitle: string;
  booking: UnreadableRevision;
}): AlertCandidate {
  const { status, otaName, otaReservationCode: code } = i.booking;
  const { arrivalDate: arrival, departureDate: departure } = i.booking;
  const what = status === "modified" || status === "cancelled" ? status : "new";
  const dates = isDay(arrival) && isDay(departure) ? { arrival, departure } : null;
  const title = {
    new: "a reservation is not in the calendar",
    modified: "a changed reservation is not taken over",
    cancelled: "a cancellation is not taken over",
  }[what];
  return {
    type: "booking_not_taken",
    propertyId: i.propertyId,
    // one alert for one reservation, however many of its revisions are refused
    key: i.booking.bookingId ?? i.booking.revisionId,
    severity: "critical",
    title: `${i.propertyTitle}: ${title}${dates ? ` (${dates.arrival} to ${dates.departure})` : ""}`,
    detail:
      "It could not be read. We try again every minute; until then what the calendar says about these nights is not what the channel says.",
    link: `/calendar?propertyId=${i.propertyId}${dates ? `&from=${dates.arrival}` : ""}`,
    facts: {
      what,
      ...(otaName ? { channel: channelKey(otaName) } : {}),
      ...(code ? { code } : {}),
      ...dates,
    },
  };
}

const isDay = (x: string | undefined): x is string =>
  x !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(x);

/** For how long a listing whose reservations somebody else took first stays under watch. */
export const TAKEN_ELSEWHERE_DAYS = 7;

/** Reservations that only came to light by comparing, because another program had them first. */
export function bookingsTakenElsewhere(i: {
  propertyId: string;
  propertyTitle: string;
  /** How many since this alert was first raised. */
  bookings: number;
  /** The day it last happened. */
  last: string;
}): AlertCandidate {
  return {
    type: "bookings_taken_elsewhere",
    propertyId: i.propertyId,
    key: i.propertyId,
    severity: "critical",
    title: `${i.propertyTitle}: ${String(i.bookings)} reservation(s) had not reached us`,
    detail:
      "They are in the calendar now. Another program connected to this listing takes them first: disconnect it there. Until then we compare every hour.",
    link: `/properties/${i.propertyId}`,
    facts: { n: i.bookings, last: i.last },
  };
}

/**
 * Something the channel that sold a stay should know, or could do, and nobody has seen to (BK-13).
 * It says the dates and never the guest: alerts are read by more people than reservations.
 */
export function channelReminder(i: {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  otaName: string | null;
  arrivalDate: string;
  departureDate: string;
  reminder: Reminder;
}): AlertCandidate {
  const { reminder: r, arrivalDate: arrival, departureDate: departure } = i;
  const channel = channelName(i.otaName);
  const about = {
    ...{ type: r.kind, propertyId: i.propertyId, key: r.key, severity: "warning" as const },
    link: `/reservations/${i.bookingId}`,
  };
  const facts = { channel: channelKey(i.otaName), arrival, departure };
  const at = `${i.propertyTitle}, ${nightText(arrival)}`;
  if (r.kind === "no_show_not_told")
    return {
      ...about,
      title: `${at}: ${channel} does not know about the no-show`,
      detail: `Tell it by ${nightText(r.last)}, or you pay commission as if they had stayed.`,
      facts: { ...facts, last: r.last },
    };
  if (r.kind === "card_not_replaced")
    return {
      ...about,
      title: `${at}: no other card from the guest`,
      detail: `${channel} asked them for one and their time is over. You can end the booking now.`,
      facts,
    };
  const what = {
    no_show: "the no-show",
    invalid_card: "that the card does not work",
    cancel_invalid_card: "the end of the booking because of the card",
  }[r.report];
  return {
    ...about,
    title: `${at}: ${channel} did not take in ${what}`,
    detail: `${r.why === "late" ? "It never answered." : `It says: ${r.answer}`} Do it in its extranet.`,
    facts: { ...facts, report: r.report, why: r.why, answer: r.answer },
  };
}

/**
 * A channel never asks whether a guest is welcome, so the host hears of it with the booking (GST-5).
 * It does not say who it is or why: that stands on the reservation, for those who may read it.
 */
export function barredGuestBooked(i: {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  otaName: string | null;
  arrivalDate: string;
  departureDate: string;
  by: Likeness;
}): AlertCandidate {
  const sure = turnedAway(i.by);
  return {
    type: "barred_guest_booked",
    propertyId: i.propertyId,
    key: i.bookingId,
    severity: sure ? "critical" : "warning",
    title: `${i.propertyTitle}, ${nightText(i.arrivalDate)}: ${
      sure
        ? "a guest you do not want back has booked"
        : "somebody booked who has the name of a guest you do not want back"
    }`,
    detail: sure
      ? "The reservation says why, and what you can do about it."
      : "It may be somebody else. Compare them on the reservation.",
    link: `/reservations/${i.bookingId}`,
    facts: {
      ...{ channel: channelKey(i.otaName), arrival: i.arrivalDate, departure: i.departureDate },
      by: i.by,
    },
  };
}

/** For how long it is news that somebody tried. */
export const REFUSED_IS_NEWS_DAYS = 14;

/** The host's own page did not take a guest: they should know that it works, and who may write. */
export function barredGuestRefused(i: {
  person: string;
  propertyId: string;
  propertyTitle: string;
  arrivalDate: string;
  departureDate: string;
  /** The day they tried. */
  on: string;
}): AlertCandidate {
  return {
    type: "barred_guest_refused",
    propertyId: i.propertyId,
    // one alert for one guest, however often they try
    key: i.person,
    severity: "info",
    title: `${i.propertyTitle}: a guest you do not want back tried to book`,
    detail: `${nightText(i.arrivalDate)} to ${nightText(i.departureDate)}, on your own page. They were not taken and may write to you.`,
    link: `/reservations/guests/${i.person}`,
    facts: { arrival: i.arrivalDate, departure: i.departureDate, on: i.on },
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
    facts: { n: i.count, minutes: i.oldestMinutes },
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
    facts: { n: i.breaching },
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
    facts: { recent: i.recentAvg.toFixed(1), usual: i.baselineAvg.toFixed(1) },
  };
}

export function statementMismatch(i: {
  statementId: string;
  propertyId: string;
  propertyTitle: string;
  period: string;
  statementMinor: number;
  reportMinor: number;
  currency: string;
}): AlertCandidate | null {
  if (i.statementMinor === i.reportMinor) return null;
  const text = (minor: number) => Money.of(minor, i.currency).toString();
  return {
    type: "statement_mismatch",
    propertyId: i.propertyId,
    key: i.statementId,
    severity: "critical",
    title: `${i.propertyTitle} ${i.period}: the statement says ${text(i.statementMinor)}, the report ${text(i.reportMinor)}`,
    detail:
      "The sum of statement booking-revenue lines must equal the revenue report on the same basis (spec 11 §11.3).",
    link: `/owners/statements/${i.statementId}`,
    facts: {
      period: i.period,
      statementMinor: i.statementMinor,
      reportMinor: i.reportMinor,
      currency: i.currency,
    },
  };
}

/** ALRT-1: an alert type whose action rate is poor is flagged for tuning rather than silently kept. */
export function noisyTypes(
  stats: ReadonlyArray<{ type: AlertType; raised: number; actioned: number }>,
): AlertType[] {
  return stats.filter((s) => s.raised >= 10 && s.actioned / s.raised < 0.2).map((s) => s.type);
}
