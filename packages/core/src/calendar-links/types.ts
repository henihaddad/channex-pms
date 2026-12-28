/**
 * Calendar links (spec 06 §6.7a): a listing that is also sold on a site without a connection
 * shares a calendar address with it, both ways. A calendar says little and says it late, so
 * everything read from one is judged before it closes a night, and nothing it says is ever
 * allowed to open a night by surprise.
 */

/**
 * What a site says about a range of nights. `taken` is a site that uses the same words for a
 * guest and for nights the host closed (Booking.com does), so nobody can tell which it is.
 */
export type EntryKind = "stay" | "closed" | "taken";

export interface CalendarEntry {
  /** First night. */
  from: string;
  /** The morning it ends: the night before is the last one (half-open, rule 5). */
  to: string;
  kind: EntryKind;
  /** What the site wrote, in one short line. It can hold a guest's name. */
  summary: string;
}

export interface CalendarRead {
  /** What the calendar calls itself, when it says. */
  name: string | null;
  entries: CalendarEntry[];
  /** What was in the calendar and is not in `entries`, so that a preview can say so. */
  left: {
    /** Our own nights that came back. */
    ours: number;
    /** Events that repeat: only the first time is read. */
    repeating: number;
    /** Events with no night in them: a dinner, an appointment. */
    withoutNight: number;
    /** Events whose dates make no sense. */
    unreadable: number;
    /** More events than a calendar of stays can have. */
    tooMany: number;
  };
}

/** Why an answer is not a calendar we can use. Every one of them keeps the last known nights. */
export type CalendarProblem =
  /** The address does not exist (any more). */
  | "not_found"
  /** The site wants a sign-in, or refuses us. */
  | "refused"
  /** The site has trouble, or asks us to slow down. */
  | "busy"
  /** Nobody answers at that address. */
  | "unreachable"
  | "timeout"
  | "too_big"
  /** It answers, but with a web page or something else. */
  | "not_calendar"
  /** The calendar stops in the middle. */
  | "cut_off"
  /** The address leads into somebody's private network. */
  | "private_address";

export type CalendarAnswer =
  | { kind: "text"; text: string; etag: string | null; lastModified: string | null }
  /** Nothing changed since the last time (HTTP 304). */
  | { kind: "unchanged" }
  | { kind: "problem"; problem: CalendarProblem };

/**
 * Port: fetches a calendar from an address somebody typed. An implementation never follows it
 * into a private network, never waits long and never reads more than a calendar's worth.
 */
export interface CalendarReader {
  read(request: {
    url: string;
    etag?: string | null;
    lastModified?: string | null;
  }): Promise<CalendarAnswer>;
}
