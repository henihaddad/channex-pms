import { LocalDate } from "../shared/local-date.js";
import { localToInstant } from "../shared/zone-time.js";
import type { AutomationRule, AutomationTrigger } from "./types.js";

/** Where in a stay each automatic message belongs (spec 09 §9.5). All hours are the place's. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Written after the booking itself, so that the confirmation is the first thing a guest reads. */
const AFTER_BOOKING_MS = 2 * MINUTE;
/** A door code goes out this long before it opens the door, unless the host chose a time. */
const CODE_BEFORE_MS = DAY;
/** From here on a stay is long enough to ask half way through it. */
const LONG_STAY_NIGHTS = 3;
/** "Tomorrow you leave" to somebody who stays one night: not before they have settled in. */
const SETTLED_IN = "20:00";
/** Nobody is told at dawn that the place is ready early. */
const MORNING = "08:00";

export interface MomentSpec {
  /** Days before or after that a host can choose; null where something that happens is the moment. */
  days: { min: number; max: number; usual: number } | null;
  /** The hour offered first; null where the message leaves as soon as it happens. */
  time: string | null;
}

const AT_ONCE: MomentSpec = { days: null, time: null };
export const MOMENTS: Readonly<Record<AutomationTrigger, MomentSpec>> = {
  booking_confirmed: AT_ONCE,
  before_arrival: { days: { min: 0, max: 90, usual: 3 }, time: "10:00" },
  access_window: { days: { min: 0, max: 3, usual: 1 }, time: "15:00" },
  place_ready: AT_ONCE,
  checked_in: AT_ONCE,
  after_arrival: { days: { min: 1, max: 30, usual: 1 }, time: "10:00" },
  mid_stay: { days: null, time: "10:00" },
  checkout_day: { days: { min: 0, max: 7, usual: 1 }, time: "18:00" },
  after_departure: { days: { min: 0, max: 30, usual: 1 }, time: "11:00" },
  booking_cancelled: AT_ONCE,
  inquiry_received: AT_ONCE,
  message_outside_hours: AT_ONCE,
};

/** The two that answer somebody who writes; every other one belongs to a stay. */
export const answersAGuest = (t: AutomationTrigger): boolean =>
  t === "inquiry_received" || t === "message_outside_hours";

/** One stay, as far as its messages are concerned. */
export interface JourneyStay {
  bookingId: string;
  propertyId: string;
  provider: string;
  status: "new" | "modified" | "cancelled";
  /** Nobody came: nothing more is written to them. */
  noShow: boolean;
  arrivalDate: string;
  departureDate: string;
  timezone: string;
  /** This guest's own hours where others were agreed, "HH:MM". */
  checkInTime: string;
  checkOutTime: string;
  bookedAt: string;
  /** The last change: for a cancelled stay, when it was cancelled. */
  changedAt: string;
  checkedInAt: string | null;
  /**
   * How this guest gets in (spec 08 §8.4a): from when on, and since when there is something to tell
   * them; or what is missing until there is.
   */
  wayIn: { id: string; validFrom: string; since: string } | NoWayIn;
  /** When the clean for this arrival was finished. */
  readyAt: string | null;
  /** Came along with a channel connected later: this guest booked long before we knew. */
  imported: boolean;
}

export interface Moment {
  /** When the host meant it to go, which also keeps several late ones in their order. */
  plannedMs: number;
  /** When it can go for this guest: later than planned for somebody who booked after that. */
  atMs: number;
  /** From here on the words are of no use any more. */
  untilMs: number;
}

/**
 * Why a guest cannot be told yet how to get in: nobody has said how, they have no room yet and each
 * room has its own code, or the door does not know their code.
 */
export type NoWayIn = "no_way_in" | "no_room" | "code_not_set";

/** Nothing to send yet, because something has not happened, or never for this stay. */
export type NotYet = NoWayIn | "not_checked_in" | "not_ready";
export type NotForThem =
  "no_show" | "imported" | "booked_late" | "too_short" | "not_early" | "asked_only";

const NOT_YET: ReadonlySet<string> = new Set<NotYet>([
  "no_way_in",
  "no_room",
  "code_not_set",
  "not_checked_in",
  "not_ready",
]);
export const isNotYet = (why: string): why is NotYet => NOT_YET.has(why);

/** The days a host chose, or the usual ones. */
export const daysOf = (rule: Pick<AutomationRule, "trigger" | "offsetDays">): number =>
  Math.abs(rule.offsetDays ?? MOMENTS[rule.trigger].days?.usual ?? 0);

/**
 * What a message is about, where it is worth sending again: the stay has new dates, or the door a
 * new code. Thanks for a booking are said once.
 */
export function occasionOf(trigger: AutomationTrigger, stay: JourneyStay): string | null {
  switch (trigger) {
    case "before_arrival":
    case "place_ready":
    case "after_arrival":
      return stay.arrivalDate;
    case "checkout_day":
      return stay.departureDate;
    case "access_window":
      // the same code on other days is news as well
      return typeof stay.wayIn === "string" ? null : `${stay.wayIn.id}:${stay.arrivalDate}`;
    default:
      return null;
  }
}

/** After a stay a message can still be sent this many days later than it was meant to. */
const AFTER_STAY_DAYS = 3;

/**
 * How far around today a stay can be for one of these messages to be due: whoever sends them reads
 * the stays from `behind` days after the departure to `ahead` days before the arrival. What a
 * booking or a cancellation starts comes on top, whenever the stay is.
 */
export function reachOf(rules: ReadonlyArray<Pick<AutomationRule, "trigger" | "offsetDays">>): {
  ahead: number;
  behind: number;
} {
  const days = (triggers: readonly AutomationTrigger[]): number =>
    Math.max(0, ...rules.filter((r) => triggers.includes(r.trigger)).map(daysOf));
  return {
    // a door code opens the door an hour before check-in at the earliest, and is told a day before that
    ahead: Math.max(2, days(["before_arrival", "access_window"])),
    behind: rules.some((r) => r.trigger === "after_departure")
      ? days(["after_departure"]) + AFTER_STAY_DAYS
      : 0,
  };
}

const clockOf =
  (stay: JourneyStay) =>
  (day: LocalDate, time: string): number =>
    localToInstant(day.toString(), time, stay.timezone);

/**
 * When a message would go in this stay as the host has it, whether or not it will: where it stands
 * in the guest's journey. Of what has not happened yet, the hour it is expected at.
 */
export function plannedFor(rule: AutomationRule, stay: JourneyStay): number {
  const arrival = LocalDate.parse(stay.arrivalDate);
  const departure = LocalDate.parse(stay.departureDate);
  const on = clockOf(stay);
  const days = daysOf(rule);
  const time = rule.atLocalTime ?? MOMENTS[rule.trigger].time ?? "10:00";
  switch (rule.trigger) {
    case "booking_confirmed":
      return Date.parse(stay.bookedAt);
    case "before_arrival":
      return on(arrival.minusDays(days), time);
    case "access_window":
      return typeof stay.wayIn !== "string" &&
        rule.offsetDays === undefined &&
        rule.atLocalTime === undefined
        ? Date.parse(stay.wayIn.validFrom) - CODE_BEFORE_MS
        : on(arrival.minusDays(days), time);
    case "place_ready": {
      const morning = on(arrival, MORNING);
      return stay.readyAt === null ? morning : Math.max(Date.parse(stay.readyAt), morning);
    }
    case "checked_in":
      return stay.checkedInAt === null
        ? on(arrival, stay.checkInTime)
        : Date.parse(stay.checkedInAt);
    case "after_arrival":
      return on(arrival.plusDays(days), time);
    case "mid_stay":
      return on(arrival.plusDays(Math.floor(arrival.daysUntil(departure) / 2)), time);
    case "checkout_day": {
      const day = departure.minusDays(days);
      return day.equals(arrival) ? Math.max(on(day, time), on(arrival, SETTLED_IN)) : on(day, time);
    }
    case "after_departure":
      return on(departure.plusDays(days), time);
    case "booking_cancelled":
      return Date.parse(stay.changedAt);
    case "inquiry_received":
    case "message_outside_hours":
      return Date.parse(stay.bookedAt);
  }
}

/** The moment of one message in one stay, or why it has none. */
export function momentOf(rule: AutomationRule, stay: JourneyStay): Moment | NotYet | NotForThem {
  if (stay.noShow) return "no_show";
  const arrival = LocalDate.parse(stay.arrivalDate);
  const departure = LocalDate.parse(stay.departureDate);
  const on = clockOf(stay);
  const days = daysOf(rule);
  const booked = Date.parse(stay.bookedAt);
  const checkedIn = stay.checkedInAt === null ? Infinity : Date.parse(stay.checkedInAt);
  const planned = plannedFor(rule, stay);
  const until = (untilMs: number, from = planned): Moment => ({
    plannedMs: planned,
    atMs: Math.max(from, booked + AFTER_BOOKING_MS),
    untilMs,
  });
  // a stay typed in, checked in or cancelled when it was over already: nobody writes to them for that
  const over = on(departure, stay.checkOutTime);
  switch (rule.trigger) {
    case "booking_confirmed":
      return stay.imported
        ? "imported"
        : { plannedMs: booked, atMs: booked, untilMs: Math.min(booked + 2 * DAY, over) };
    case "before_arrival":
      return booked > planned && rule.conditions?.skipLate
        ? "booked_late"
        : until(Math.min(on(arrival.plusDays(1), "00:00"), checkedIn));
    case "access_window":
      return typeof stay.wayIn === "string"
        ? stay.wayIn
        : until(over, Math.max(planned, Date.parse(stay.wayIn.since)));
    case "place_ready": {
      if (stay.readyAt === null) return "not_ready";
      const early = Math.min(on(arrival, stay.checkInTime), checkedIn);
      return planned < early ? until(early) : "not_early";
    }
    case "checked_in":
      return stay.checkedInAt === null ? "not_checked_in" : until(Math.min(checkedIn + DAY, over));
    case "after_arrival":
      return days < 1 || !arrival.plusDays(days).isBefore(departure)
        ? "too_short"
        : until(Math.min(planned + DAY, on(departure, "00:00")));
    case "mid_stay":
      return arrival.daysUntil(departure) < LONG_STAY_NIGHTS ? "too_short" : until(planned + DAY);
    case "checkout_day":
      return departure.minusDays(days).isBefore(arrival)
        ? "too_short"
        : until(Math.max(planned + 3 * HOUR, over));
    case "after_departure":
      return until(planned + AFTER_STAY_DAYS * DAY);
    case "booking_cancelled":
      return until(Math.min(planned + DAY, over));
    case "inquiry_received":
    case "message_outside_hours":
      return "asked_only";
  }
}
