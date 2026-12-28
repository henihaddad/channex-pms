/**
 * A repair, from "this is broken" to "it is fixed" (spec 08 §8.8): who has it, what they may say
 * about it from their phone, and when they can get into the place.
 */

export const REPAIR_STATES = ["open", "assigned", "in_progress", "closed"] as const;
export type RepairState = (typeof REPAIR_STATES)[number];
export const REPAIR_SEVERITIES = ["low", "normal", "high", "urgent"] as const;
export type RepairSeverity = (typeof REPAIR_SEVERITIES)[number];

export const isRepairState = (v: string): v is RepairState =>
  (REPAIR_STATES as readonly string[]).includes(v);

/**
 * Where a repair stands once somebody has it, or nobody does any more. An outside company counts
 * as somebody. Work that has begun stays begun whoever carries on with it, and what is fixed is
 * fixed.
 */
export function repairStateWith(
  state: RepairState,
  who: { assigneeId: string | null; vendor: string | null },
): RepairState {
  if (state === "closed" || state === "in_progress") return state;
  return who.assigneeId === null && !who.vendor?.trim() ? "open" : "assigned";
}

/** What the person who has a repair says about it: "I'm on it", or "it is fixed". */
export type RepairStep = "in_progress" | "closed";

/**
 * The state after a step, or null when it changes nothing: the phone sends what it saved without a
 * signal, sometimes twice, and a late "I'm on it" must not reopen what was fixed since.
 */
export const repairAfter = (state: RepairState, step: RepairStep): RepairStep | null =>
  state === "closed" || state === step ? null : step;

/** A moment on the place's own clock. */
export interface PlaceTime {
  date: string;
  /** "HH:MM" */
  time: string;
}
export interface GuestsThere {
  arrivalDate: string;
  departureDate: string;
  checkIn: string;
  checkOut: string;
}

const at = (t: PlaceTime): string => `${t.date} ${t.time}`;

/**
 * Whether guests are in the place, until when, and when the next ones come: what somebody with a
 * toolbox needs to know before ringing the bell.
 */
export function whoIsThere(
  stays: readonly GuestsThere[],
  now: PlaceTime,
): { guestsUntil: PlaceTime | null; nextGuests: PlaceTime | null } {
  const arrives = (s: GuestsThere): PlaceTime => ({ date: s.arrivalDate, time: s.checkIn });
  const leaves = (s: GuestsThere): PlaceTime => ({ date: s.departureDate, time: s.checkOut });
  const inOrder = [...stays].sort((a, b) => at(arrives(a)).localeCompare(at(arrives(b))));
  const inside = inOrder.filter((s) => at(arrives(s)) <= at(now) && at(now) < at(leaves(s)));
  // two guests at once is a mistake somewhere, but the place is taken until the last has left
  const last = inside.reduce<PlaceTime | null>(
    (max, s) => (max === null || at(leaves(s)) > at(max) ? leaves(s) : max),
    null,
  );
  const next = inOrder.find((s) => at(arrives(s)) > at(now));
  return { guestsUntil: last, nextGuests: next ? arrives(next) : null };
}
