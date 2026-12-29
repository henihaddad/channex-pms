import type { UnreadableRevision } from "../connectivity/port.js";
import { mayHaveGone, refundRefusal } from "../operations/refund.js";
import { amountText } from "../shared/amount-text.js";
import { turnedAway } from "../guests/barred.js";
import type { Likeness } from "../guests/who.js";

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
  /** Smart pricing has prices waiting for a yes (spec 06 §6.5c). */
  "price_tips",
  /** Two stays want the same rooms on the same nights (spec 06 §6.2b). */
  "double_booking",
  /** Somebody is booked on nights that were closed, or in a unit that is out of order. */
  "booked_while_closed",
  /** A reservation, or a change to one, that reached us and could not be taken in (spec 05 BK-10). */
  "booking_not_taken",
  /** Another program on the same listing acknowledges reservations before we see them (BK-11). */
  "bookings_taken_elsewhere",
  /** A listing came with a calendar that stopped somewhere: later nights stay closed (spec 05 §5.3a). */
  "calendar_ended",
  /** The calendar of a site without a connection cannot be read (spec 06 §6.7a, LINK-6). */
  "calendar_unreadable",
  /** A guest has money to come that the card processor would not send back (spec 10 PAY-9). */
  "refund_refused",
  /** A guest the host does not want back has booked, or looks like it (spec 08 GST-5). */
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
  /** Tonight and the six nights after it. */
  lowOccupancyNights: 7,
  /** Fewer free nights than this in a place with one room are an ordinary week. */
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
 * which nothing is left to sell is no news: the owner has it, a repair closed it, or the villa was
 * sold as a whole and its floors go with it. In a place with one room a night is sold or it is not,
 * so there it is the week that has to be weak, not a single night of it.
 */
export function lowOccupancy(i: {
  propertyId: string;
  propertyTitle: string;
  /** How many rooms the place sells. */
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
    .sort((a, b) => a.date.localeCompare(b.date));
  const first = weak[0];
  if (!first) return null;
  const single = i.rooms === 1;
  if (single) {
    if (weak.length < ALERT_DEFAULTS.lowOccupancyFree) return null;
    const sold = week.filter((n) => (n.occupancyBps ?? 0) > 0).length;
    if (sold * 10_000 >= threshold * (sold + weak.length)) return null;
  }
  const next = `of the next ${String(ALERT_DEFAULTS.lowOccupancyNights)} nights`;
  const pctText = `${String(threshold / 100)}%`;
  return {
    type: "low_occupancy",
    propertyId: i.propertyId,
    key: i.propertyId,
    severity: "warning",
    title: single
      ? `${i.propertyTitle}: ${String(weak.length)} ${next} still free`
      : weak.length === 1
        ? `${i.propertyTitle}: ${nightText(first.date)} under ${pctText}`
        : `${i.propertyTitle}: ${String(weak.length)} ${next} under ${pctText}`,
    detail: `${single ? "Free" : `Below ${pctText}`} on ${nightsText(weak.map((n) => n.date))}. A lower price or a shorter minimum stay may fill them.`,
    link: `/calendar?propertyId=${i.propertyId}&from=${first.date}`,
    params: {
      place: i.propertyTitle,
      count: weak.length,
      percent: threshold / 100,
      dates: weak.map((n) => n.date).join(","),
      rooms: i.rooms,
    },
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
    title: `${i.propertyTitle}: no ${i.channel} booking for ${String(silentDays)} days`,
    detail: `It used to bring one every ${usual === 1 ? "day" : `${String(usual)} days`} and has gone quiet: often a silent mapping or connectivity failure.`,
    link: `/channels/${i.connectionId}`,
    params: { place: i.propertyTitle, channel: i.channel, days: silentDays, usual },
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
  /** Nights that should have been sent long ago. One that is on its way is no news. */
  pending: number;
}): AlertCandidate | null {
  if (i.failed + i.conflicted + i.pending === 0) return null;
  return {
    type: "sync_degraded",
    propertyId: i.propertyId,
    key: i.propertyId,
    severity: i.failed > 0 ? "critical" : "warning",
    title: `${i.propertyTitle}: ${String(i.failed)} failed, ${String(i.conflicted)} drifted, ${String(i.pending)} waiting cells`,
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
  /** The stay here that was booked last: usually the one that has to move. */
  bookingId: string | null;
  propertyId: string;
  propertyTitle: string;
  /** Every booking of ours involved, and how many guests of other sites. */
  bookings: string[];
  guestsElsewhere: number;
  /** The linked calendar such a guest is in (spec 06 §6.7a): only that site can let them go. */
  calendar: { linkId: string; site: string } | null;
  nights: string[];
}): AlertCandidate {
  const n = i.bookings.length + i.guestsElsewhere;
  const { calendar } = i;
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
      i.kind !== "stays"
        ? "The guest is still expected. Move the stay to another listing, or open the nights again."
        : !calendar
          ? "They cannot all stay there. Move one to another listing before the guests arrive."
          : i.bookingId
            ? `One of the guests booked on ${calendar.site}. Move the other one to another listing, or cancel the stay there.`
            : "Two other sites sold the same nights. Cancel one of the stays there.",
    // straight to the way out: both stays side by side, and where one of them could go
    link: i.bookingId
      ? `/reservations/${i.bookingId}/move`
      : `/channels/calendars/${calendar?.linkId ?? ""}`,
    params: {
      place: i.propertyTitle,
      stays: n,
      dates: i.nights.join(","),
      bookings: i.bookings.join(","),
      ...(calendar ? { site: calendar.site, calendar: calendar.linkId } : {}),
    },
  };
}

/** A calendar of another site that has not been readable for a while: what is sold there is not seen here. */
export function calendarUnreadable(i: {
  linkId: string;
  site: string;
  propertyId: string;
  propertyTitle: string;
}): AlertCandidate {
  return {
    type: "calendar_unreadable",
    propertyId: i.propertyId,
    key: i.linkId,
    severity: "warning",
    title: `${i.propertyTitle}: the ${i.site} calendar cannot be read`,
    detail: "The nights we know of stay closed. New stays there do not close nights here.",
    link: `/channels/calendars/${i.linkId}`,
    params: { place: i.propertyTitle, site: i.site },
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
    title: `${i.propertyTitle}: ${
      sure
        ? "a guest you do not want back has booked"
        : "somebody booked who has the name of a guest you do not want back"
    } (${i.arrivalDate} to ${i.departureDate})`,
    detail: sure
      ? "The reservation says why, and what you can do about it."
      : "It may be somebody else. Compare them on the reservation.",
    link: `/reservations/${i.bookingId}`,
    params: {
      ...{ place: i.propertyTitle, arrival: i.arrivalDate, departure: i.departureDate },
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
    title: `${i.propertyTitle}: a guest you do not want back tried to book (${i.arrivalDate} to ${i.departureDate})`,
    detail: "It was on your own page. They were not taken and may write to you.",
    link: `/reservations/guests/${i.person}`,
    params: {
      ...{ place: i.propertyTitle, arrival: i.arrivalDate, departure: i.departureDate },
      on: i.on,
    },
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
    params: {
      place: i.propertyTitle,
      what,
      ...(otaName ? { channel: otaName } : {}),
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
    title: `${i.propertyTitle}: ${i.bookings === 1 ? "a reservation" : `${String(i.bookings)} reservations`} had not reached us`,
    detail:
      "They are in the calendar now. Another program connected to this listing takes them first: disconnect it there. Until then we compare every hour.",
    link: `/properties/${i.propertyId}`,
    params: { place: i.propertyTitle, count: i.bookings, last: i.last },
  };
}

/** Nothing goes on sale because a listing moved here, so somebody has to open what comes later. */
export function calendarEnded(i: {
  propertyId: string;
  propertyTitle: string;
  /** The last night that was on sale; null when none was. */
  last: string | null;
}): AlertCandidate {
  return {
    type: "calendar_ended",
    propertyId: i.propertyId,
    key: i.propertyId,
    severity: "warning",
    title: `${i.propertyTitle}: ${i.last ? `closed after ${i.last}` : "no night is on sale"}`,
    detail:
      "This is how its calendar was before it came here. Open the nights that guests may book.",
    link: `/calendar?propertyId=${i.propertyId}${i.last ? `&from=${i.last}` : ""}`,
    params: { place: i.propertyTitle, ...(i.last ? { last: i.last } : {}) },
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
    params: {
      place: i.propertyTitle,
      score: i.recentAvg.toFixed(1),
      usual: i.baselineAvg.toFixed(1),
    },
  };
}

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
  /** The next statement carries the whole difference. */
  follows: boolean;
  currency?: string;
}): AlertCandidate | null {
  if (i.statementMinor === i.reportMinor) return null;
  return {
    type: "statement_mismatch",
    propertyId: i.propertyId,
    key: i.statementId,
    severity: i.follows ? "info" : "critical",
    title: `${i.propertyTitle} ${i.period}: statement revenue ${String(i.statementMinor)} ≠ report ${String(i.reportMinor)}`,
    detail: i.follows
      ? "A stay changed after the statement went out. The next statement to the owner carries the difference."
      : "The sum of statement booking-revenue lines must equal the revenue report on the same basis (spec 11 §11.3).",
    link: `/owners/statements/${i.statementId}`,
    params: {
      place: i.propertyTitle,
      period: i.period,
      statementMinor: i.statementMinor,
      reportMinor: i.reportMinor,
      ...(i.currency ? { currency: i.currency } : {}),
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

/**
 * Money of a guest that did not go back to their card (spec 10 §10.4b, PAY-9): they have it to come
 * until somebody here tries again or gives it to them another way.
 */
export function moneyNotBack(i: {
  /** Which refund, deposit or payment it is. */
  key: string;
  /** None for a payment that never became a booking. */
  bookingId: string | null;
  propertyId: string;
  propertyTitle: string;
  amountMinor: number;
  currency: string;
  /** What the processor said. */
  why: string;
  /** It is asked for again tomorrow, by itself. */
  again: boolean;
}): AlertCandidate {
  const why = refundRefusal(i.why);
  return {
    type: "refund_refused",
    propertyId: i.propertyId,
    key: i.key,
    severity: "critical",
    title: `${i.propertyTitle}: ${amountText(i.amountMinor, i.currency, "en")} did not go back to a guest`,
    detail: mayHaveGone(why)
      ? "It may have gone back without a word from the card processor. Look there first."
      : "The card processor would not send it. The guest still has it to come.",
    link: i.bookingId ? `/reservations/${i.bookingId}` : "/financials#give-back",
    params: {
      place: i.propertyTitle,
      minor: i.amountMinor,
      currency: i.currency,
      why,
      ...(i.again ? { again: 1 } : {}),
      ...(i.bookingId ? { booking: i.bookingId } : {}),
    },
  };
}
