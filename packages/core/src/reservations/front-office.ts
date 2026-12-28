import { LocalDate } from "../shared/local-date.js";
import { byText } from "../shared/sort.js";
import type { RevisionDiff } from "./types.js";

/**
 * How a reservation reads at the front office (spec 08 §8.1, §8.2): the status, the balance and
 * where the stay is, in words a manager acts on. Pure, so the list, the detail, the check-in board
 * and the guest list say the same thing about the same booking.
 */

/**
 * Who owes what. `ota`: the channel collected and nothing is owed here. `back`: the guest has paid
 * more than the stay costs now (it was cancelled, shortened or paid twice), and the host has to
 * give that back. `none`: nothing charged.
 */
export type BalanceState =
  | { kind: "ota" }
  | { kind: "paid" }
  | { kind: "due"; dueMinor: number }
  | { kind: "back"; backMinor: number }
  | { kind: "none" };

export interface BalanceInput {
  status: string;
  /** Channex `payment_collect`: `ota` when the guest paid the channel. */
  paymentCollect: string | null;
  totalMinor: number;
  /** What of it is for rooms whose guests never came: nobody pays for those nights (spec 08 §8.10). */
  unusedMinor: number;
  /** Folio lines of kind `room` (posted at daily close). */
  roomChargesMinor: number;
  /** Every other folio line: extras, cleaning, tourist tax, fees, adjustments. */
  otherChargesMinor: number;
  /** What the guest has paid, less what was given back (`countsFor` of every payment). */
  paidMinor: number;
}

/**
 * Everything the guest is charged for here. The room counts from the moment of booking, not from
 * the daily close that posts it. A channel-collected booking is charged only for what was added
 * here (a tourist tax taken at the door), a cancelled one only for its fees. A room nobody came to
 * costs what the fee says, which is a line of its own.
 */
export function stayBill(i: Omit<BalanceInput, "paidMinor">): number {
  const room =
    i.paymentCollect === "ota"
      ? 0
      : i.status === "cancelled"
        ? i.roomChargesMinor
        : Math.max(i.totalMinor - i.unusedMinor, i.roomChargesMinor);
  return room + i.otherChargesMinor;
}

/** The bill less what the guest has paid, in the words a manager acts on. */
export function bookingBalance(i: BalanceInput): BalanceState {
  const due = stayBill(i) - i.paidMinor;
  if (due > 0) return { kind: "due", dueMinor: due };
  if (i.paymentCollect === "ota" && i.status !== "cancelled") return { kind: "ota" };
  // what the channel paid the host (its virtual card) is not the guest's money to have back
  if (due < 0 && i.paymentCollect !== "ota") return { kind: "back", backMinor: -due };
  if (i.paidMinor > 0) return { kind: "paid" };
  return { kind: "none" };
}

/** The same as one figure, for a file or another program: owed by the guest above zero, to them below. */
export function balanceMinor(b: BalanceState): number {
  return b.kind === "due" ? b.dueMinor : b.kind === "back" ? -b.backMinor : 0;
}

export type StayStatus =
  "cancelled" | "needs_room" | "changed" | "no_show" | "checked_out" | "checked_in" | "confirmed";

/** Nobody came for any room of the booking. */
export const nobodyCame = (stayStates: readonly string[]): boolean =>
  stayStates.length > 0 && stayStates.every((s) => s === "no_show");

/**
 * One word for the list. A guest who never came is a no-show, also when the channel cancels the
 * booking because of it. Otherwise a booking that needs a room says so before anything else, and a
 * change nobody acknowledged stays visible until someone does (RES-3).
 */
export function stayStatus(i: {
  status: string;
  mappingState: string;
  unassignedRooms: number;
  unacknowledged: boolean;
  /** Per room: expected | checked_in | checked_out | no_show. */
  stayStates: readonly string[];
}): StayStatus {
  if (nobodyCame(i.stayStates)) return "no_show";
  if (i.status === "cancelled") return "cancelled";
  if (i.mappingState !== "mapped" || i.unassignedRooms > 0) return "needs_room";
  if (i.unacknowledged) return "changed";
  const s = i.stayStates;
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

/** What can still be done to a stay, by its dates and by who has come and gone (spec 08 §8.4). */
export interface StayChoices {
  /** Move it to another place, or cancel it: only while there are nights left. */
  move: boolean;
  cancel: boolean;
  /** Until the guest has left. Somebody who stays on past the last day has their dates changed. */
  dates: boolean;
  /** A code for a door that somebody may still walk through. */
  code: boolean;
}

export function stayChoices(i: {
  status: string;
  /** Today on the property's calendar. */
  today: string;
  departureDate: string;
  stayStates: readonly string[];
}): StayChoices {
  const live = i.status !== "cancelled" && !nobodyCame(i.stayStates);
  const inHouse = i.stayStates.includes("checked_in");
  const here = i.today <= i.departureDate || inHouse;
  const gone =
    !inHouse &&
    i.stayStates.length > 0 &&
    i.stayStates.every((s) => s === "checked_out" || s === "no_show");
  const nightsLeft = live && i.today < i.departureDate;
  return { move: nightsLeft, cancel: nightsLeft, dates: live && here, code: live && here && !gone };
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
  const dates = Object.keys(nightly).sort(byText);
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
