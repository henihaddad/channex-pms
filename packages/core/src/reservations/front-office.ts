import { LocalDate } from "../shared/local-date.js";
import type { RevisionDiff } from "./types.js";

/**
 * How a reservation reads at the front office (spec 08 §8.1, §8.2): the status, the balance and
 * where the stay is, in words a manager acts on. Pure, so the list, the detail, the check-in board
 * and the guest list say the same thing about the same booking.
 */

/**
 * Who owes what. `ota`: the channel collected and nothing is owed here; `none`: nothing charged;
 * `credit`: the guest paid more than the stay costs now, after a shorter stay or a cancellation.
 */
export type BalanceState =
  | { kind: "ota" }
  | { kind: "paid" }
  | { kind: "due"; dueMinor: number }
  | { kind: "credit"; creditMinor: number }
  | { kind: "none" };

export interface BalanceInput {
  status: string;
  /** Channex `payment_collect`: `ota` when the guest paid the channel. */
  paymentCollect: string | null;
  totalMinor: number;
  /** Folio lines of kind `room` (posted at daily close). */
  roomChargesMinor: number;
  /** Every other folio line: extras, cleaning, tourist tax, fees, adjustments. */
  otherChargesMinor: number;
  /** Captured minus refunded payments. */
  paidMinor: number;
}

/**
 * What a booking costs, whoever has paid what. The room is owed from the moment of booking, not
 * from the daily close that posts it, so a booking with nothing posted yet still owes its total.
 * A channel-collected booking owes only what was charged here on top (a tourist tax taken at the
 * door). A cancelled booking owes only its fees.
 */
export function owedMinor(i: Omit<BalanceInput, "paidMinor">): number {
  const room =
    i.paymentCollect === "ota"
      ? 0
      : i.status === "cancelled"
        ? i.roomChargesMinor
        : Math.max(i.totalMinor, i.roomChargesMinor);
  return room + i.otherChargesMinor;
}

/**
 * Everything the stay costs the guest, whoever collects it: what a list or a card calls its total,
 * so that what is still to collect is a part of the figure above it. A booking that was cancelled
 * keeps the price it had.
 */
export function stayTotalMinor(i: Omit<BalanceInput, "paidMinor" | "paymentCollect">): number {
  return i.status === "cancelled" ? i.totalMinor : owedMinor({ ...i, paymentCollect: null });
}

export function bookingBalance(i: BalanceInput): BalanceState {
  const due = owedMinor(i) - i.paidMinor;
  if (due > 0) return { kind: "due", dueMinor: due };
  if (i.paymentCollect === "ota" && i.status !== "cancelled") return { kind: "ota" };
  // what the channel collected is not ours to give back
  if (due < 0 && i.paymentCollect !== "ota") return { kind: "credit", creditMinor: -due };
  if (i.paidMinor > 0) return { kind: "paid" };
  return { kind: "none" };
}

export type StayStatus =
  "cancelled" | "needs_room" | "changed" | "no_show" | "checked_out" | "checked_in" | "confirmed";

/** Nobody turned up, in any of the rooms: `stayStates` is what was noted per room. */
export const nobodyCame = (stayStates: readonly string[]): boolean =>
  stayStates.length > 0 && stayStates.every((x) => x === "no_show");

/**
 * One word for the list. A booking that needs a room says so before anything else, and a
 * change nobody acknowledged stays visible until someone does (RES-3). A no-show stays one when
 * the channel cancels the booking because of it.
 */
export function stayStatus(i: {
  status: string;
  mappingState: string;
  unassignedRooms: number;
  unacknowledged: boolean;
  /** Per room: expected | checked_in | checked_out | no_show. */
  stayStates: readonly string[];
}): StayStatus {
  const s = i.stayStates;
  const absent = nobodyCame(s);
  if (i.status === "cancelled") return absent ? "no_show" : "cancelled";
  if (i.mappingState !== "mapped" || i.unassignedRooms > 0) return "needs_room";
  if (i.unacknowledged) return "changed";
  if (absent) return "no_show";
  if (s.length > 0 && s.every((x) => x === "checked_out")) return "checked_out";
  if (s.some((x) => x === "checked_in")) return "checked_in";
  return "confirmed";
}

/** Where the stay is relative to today, a property-local date. Stays are half-open. */
export type StayPhase =
  | { kind: "arrives"; inDays: number }
  | { kind: "in_house"; nightsLeft: number }
  | { kind: "departs_today" }
  | { kind: "departed"; daysAgo: number };

export function stayPhase(today: string, arrival: string, departure: string): StayPhase {
  const t = LocalDate.parse(today);
  const a = LocalDate.parse(arrival);
  const d = LocalDate.parse(departure);
  if (t.isBefore(a)) return { kind: "arrives", inDays: t.daysUntil(a) };
  if (t.equals(a)) return { kind: "arrives", inDays: 0 };
  if (t.isBefore(d)) return { kind: "in_house", nightsLeft: t.daysUntil(d) };
  if (t.equals(d)) return { kind: "departs_today" };
  return { kind: "departed", daysAgo: d.daysUntil(t) };
}

/**
 * Where the stay is, as it stands beside the nights in the list. Nothing for a stay that is off. A guest
 * who is here is in house until the last day, and after it as well when nobody saw them leave. One who
 * has gone does not leave today any more, and is not in house after an early departure.
 */
export function phaseShown(
  status: StayStatus,
  today: string,
  arrival: string,
  departure: string,
): StayPhase | null {
  if (status === "cancelled" || status === "no_show") return null;
  const phase = stayPhase(today, arrival, departure);
  if (status === "checked_out") return phase.kind === "departed" ? phase : null;
  if (status !== "checked_in" || phase.kind === "departs_today") return phase;
  const left = LocalDate.parse(today).daysUntil(LocalDate.parse(departure));
  return { kind: "in_house", nightsLeft: Math.max(0, left) };
}

/** How far a stay is; `no_show` and `cancelled`: it is off. */
export type StayStands = "ahead" | "today" | "in_house" | "over" | "no_show" | "cancelled";

/** What was noted per room counts; where nobody notes who comes and goes, the calendar does. */
export function stayStands(
  s: {
    status: string;
    stayStates: readonly string[];
    arrivalDate: string;
    departureDate: string;
  },
  today: string,
): StayStands {
  const all = (...states: string[]): boolean =>
    s.stayStates.length > 0 && s.stayStates.every((x) => states.includes(x));
  if (nobodyCame(s.stayStates)) return "no_show";
  if (s.status === "cancelled") return "cancelled";
  if (all("no_show", "checked_out") || today > s.departureDate) return "over";
  const came = s.stayStates.some((x) => x === "checked_in" || x === "checked_out");
  if (came || today > s.arrivalDate) return "in_house";
  return today === s.arrivalDate ? "today" : "ahead";
}

/** The online check-in form (spec 10 §10.6): done, short of guests, or not started. */
export type CheckinFormState =
  | { kind: "done"; listed: number }
  | { kind: "missing_guests"; missing: number; listed: number }
  | { kind: "not_started"; listed: 0 };

/**
 * A saved form with no names on it still lists the person who booked: they filled it in.
 * Everyone else the booking expects has to be named for the registration.
 */
export function checkinFormState(i: {
  completedAt: string | null;
  guestsListed: number;
  guestsExpected: number;
}): CheckinFormState {
  if (!i.completedAt) return { kind: "not_started", listed: 0 };
  const listed = Math.max(1, i.guestsListed);
  const missing = Math.max(0, i.guestsExpected - listed);
  return missing > 0 ? { kind: "missing_guests", missing, listed } : { kind: "done", listed };
}

/**
 * "Ana Silva" → Ana / Silva; "Maria do Carmo Silva" → Maria / do Carmo Silva. One box for the
 * name on the staff form; the given name is the first word, the rest is the surname, which is what
 * the dedupe key and the OTAs use. Null when there is only one word.
 */
export function splitFullName(full: string): { name: string; surname: string } | null {
  const words = full.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  return { name: words[0]!, surname: words.slice(1).join(" ") };
}

/** One timeline entry per revision, as data the screen words: what changed, from what, to what. */
export type RevisionEvent =
  | { kind: "booked" }
  | { kind: "cancelled" }
  | {
      kind: "dates_changed";
      from: { arrival: string; departure: string };
      to: { arrival: string; departure: string };
    }
  | { kind: "guests_changed"; from: number; to: number }
  | { kind: "amount_changed"; fromMinor: number | null; toMinor: number }
  | { kind: "arrival_changed"; from: string | null; to: string }
  | { kind: "wishes_changed" }
  | { kind: "updated" };

export function revisionEvent(i: {
  diff: RevisionDiff | null;
  revisionType: string;
  amountMinor: number;
  previousAmountMinor: number | null;
  guests: number;
  previousGuests: number | null;
}): RevisionEvent {
  const d = i.diff;
  if (i.revisionType === "cancelled" || d?.statusChanged?.to === "cancelled")
    return { kind: "cancelled" };
  if (!d || d.first || i.previousGuests === null) return { kind: "booked" };
  if (d.datesChanged?.from)
    return { kind: "dates_changed", from: d.datesChanged.from, to: d.datesChanged.to };
  if (i.guests !== i.previousGuests)
    return { kind: "guests_changed", from: i.previousGuests, to: i.guests };
  if (
    d.amountChanged ||
    (i.previousAmountMinor !== null && i.previousAmountMinor !== i.amountMinor)
  )
    return { kind: "amount_changed", fromMinor: i.previousAmountMinor, toMinor: i.amountMinor };
  if (d.arrivalHourChanged) return { kind: "arrival_changed", ...d.arrivalHourChanged };
  return { kind: d.wishesChanged ? "wishes_changed" : "updated" };
}

/**
 * A total typed over the rate plan's price (the staff form's "Total" box): spread across the
 * nights in proportion to their prices, in whole minor units, the remainder on the last night,
 * so the nights always sum to exactly the total asked for.
 */
export function spreadTotal(
  nightly: Readonly<Record<string, number>>,
  totalMinor: number,
): Record<string, number> {
  const dates = Object.keys(nightly).sort();
  if (dates.length === 0) return {};
  const base = dates.reduce((a, d) => a + Math.max(0, nightly[d] ?? 0), 0);
  const out: Record<string, number> = {};
  let used = 0;
  dates.forEach((d, i) => {
    if (i === dates.length - 1) {
      out[d] = totalMinor - used;
      return;
    }
    const share =
      base > 0
        ? Math.floor((totalMinor * Math.max(0, nightly[d] ?? 0)) / base)
        : Math.floor(totalMinor / dates.length);
    out[d] = share;
    used += share;
  });
  return out;
}

/** Bookings this system sold itself; a channel's booking is changed on the channel (spec 08 §8.4). */
export const DIRECT_SOURCES: readonly string[] = ["direct", "staff", "phone", "walk_in"];
export const soldHere = (otaName: string | null | undefined): boolean =>
  DIRECT_SOURCES.includes(otaName ?? "");
