/**
 * The morning brief (spec 11 §11.2a): what today needs, by e-mail, at the hour its reader chose.
 * Everything here is a fact; the words are the mail's (`packages/runtime/src/mail/brief-copy.ts`).
 * Homes, dates and numbers of guests, never a guest's name: a mail is read by whoever holds the
 * phone, and it stays in an inbox we cannot tidy.
 */

/** What somebody set for themselves, in the clock of the place they are in. */
export interface BriefSetting {
  enabled: boolean;
  /** The local hour it is sent at, one of `BRIEF_HOURS`. */
  hour: number;
  /** ISO weekdays, Monday = 1 … Sunday = 7. */
  weekdays: readonly number[];
  timezone: string;
}

/** Something a person has to do, in the order of the Today page (spec 11 §11.2). */
export type BriefNeedKind =
  | "double_booking"
  | "request"
  | "unmapped"
  | "waiting"
  | "quote"
  | "clean"
  | "room"
  | "registration"
  | "payout"
  | "statement"
  | "sync"
  | "calendar";

export interface BriefNeed {
  kind: BriefNeedKind;
  /** How many of the same kind; the rest of the row is about the first. */
  n: number;
  home?: string;
  /** ISO date: the night, the arrival, the clean. */
  day?: string;
  /** The hour on that day until which it can be done, "HH:MM" on the reader's clock. */
  at?: string;
  /** Of the guests who wait for an answer: how many have waited longer than was promised. */
  late?: number;
  /** The channel or the site it came from. */
  site?: string;
  /** Where in the console it is put right. */
  path: string;
}

export interface BriefStay {
  home: string;
  /** Null for a guest another site's calendar told us about: it does not say how many come. */
  guests: number | null;
  nights: number;
  channel: string | null;
  /** When they said they come, or the hour they must have left by; "HH:MM". */
  at: string | null;
  /** They were asked for the check-in form and something of it is missing. */
  formOpen: boolean;
  /** What they still owe, in minor units; 0 when nothing, or when the reader may not see money. */
  dueMinor: number;
  currency: string;
  path: string;
}

export interface BriefClean {
  home: string;
  from: string;
  /** Null when nobody is waiting for the home that day. */
  to: string | null;
  /** Null while nobody is down for it. */
  by: string | null;
  /** Cleans are given to people here, so one without anybody is worth a word. */
  asked: boolean;
  path: string;
}

export interface BriefBooked {
  home: string;
  arrival: string;
  departure: string;
  channel: string | null;
  totalMinor: number | null;
  currency: string;
  cancelled: boolean;
  path: string;
}

/** What the product did by itself since yesterday, so that nobody has to wonder. */
export interface BriefDone {
  /** Questions of guests the autopilot answered. */
  answers: number;
  /** Messages that rules sent. */
  messages: number;
  /** Nights whose price smart pricing changed. */
  nights: number;
  /** Money that came in by card without anybody's hand. */
  paid: ReadonlyArray<{ currency: string; amountMinor: number }>;
}

export interface Brief {
  /** The reader's own day, ISO. */
  day: string;
  /** The day the last one was made, or yesterday: what is new is new since then. */
  since: string;
  needs: readonly BriefNeed[];
  arrivals: readonly BriefStay[];
  departures: readonly BriefStay[];
  cleans: readonly BriefClean[];
  booked: readonly BriefBooked[];
  done: BriefDone;
}
