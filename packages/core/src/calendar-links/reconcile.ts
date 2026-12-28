import { dayNumber } from "../shared/local-date.js";
import type { CalendarSite } from "./address.js";
import { siteChannel } from "./address.js";
import type { CalendarEntry, EntryKind } from "./types.js";

/**
 * What a range from another site's calendar means here:
 * - `adds`: it takes nights nobody had here;
 * - `same`: it is what we already have (the stay the host typed in, or our own nights closed
 *   there because the site reads our calendar);
 * - `clash`: a guest there and a guest here want the same nights;
 * - `left`: nights the site keeps closed, which the host chose not to close here.
 */
export type EntryOutcome = "adds" | "same" | "clash" | "left";

/** An entry as it was judged the last time. */
export interface StoredEntry {
  id: string;
  from: string;
  to: string;
  kind: EntryKind;
  summary: string;
  outcome: EntryOutcome;
  /** The stay here it equals or clashes with. */
  stayId: string | null;
  /** When it first showed up in the calendar, ISO. */
  firstSeenAt: string;
  /** Someone here looked and said "it is the same guest". */
  settled: boolean;
  /** Since when our own nights, which this range mirrored, are gone. */
  aloneSince: string | null;
}

/** A stay on this listing's calendar here. */
export interface StayHere {
  id: string;
  from: string;
  to: string;
  /** The channel it came through; null when it was typed in or booked on the own site. */
  channel: string | null;
  /** Typed in by the host. */
  typedIn: boolean;
  /** When it was made, ISO. */
  madeAt: string;
}

export interface JudgedEntry extends CalendarEntry {
  outcome: EntryOutcome;
  stayId: string | null;
  /** Whether it closes its nights here. */
  holds: boolean;
  aloneSince: string | null;
}

export interface LinkContext {
  today: string;
  /** This moment, ISO. */
  now: string;
  site: CalendarSite;
  /** How many rooms the listing has. Only with one room can two stays be told to clash. */
  rooms: number;
  stays: readonly StayHere[];
  /** Nights on which nothing is left here, leaving this calendar out of the count. */
  full: ReadonlySet<string>;
  /** Whether nights the site only keeps closed are closed here too. */
  takeClosed: boolean;
}

export interface LinkPlan {
  add: JudgedEntry[];
  keep: Array<{ id: string; entry: JudgedEntry; changed: boolean }>;
  /** No longer in the calendar: their nights are free again. */
  drop: string[];
}

/**
 * How long a closed range may outlive the stay it mirrored before it counts as closed for its
 * own reasons. A site reads our calendar every few hours, so for a while after a cancellation
 * it still shows our nights as closed; believing it would keep them closed for ever.
 */
const ECHO_HOURS = 48;

/**
 * Compares what the calendar says now with what it said before. Entries are recognised by
 * their nights, never by the site's own ids: some sites make up new ones for every reading.
 */
export function planCalendar(
  read: readonly CalendarEntry[],
  stored: readonly StoredEntry[],
  c: LinkContext,
): LinkPlan {
  // over: the site drops it from its calendar, and it stays in our history
  const known = stored.filter((s) => s.to > c.today).sort((a, b) => a.id.localeCompare(b.id));
  const byNights = new Map<string, StoredEntry[]>();
  for (const s of known) {
    const key = `${s.from}|${s.to}`;
    const list = byNights.get(key);
    if (list) list.push(s);
    else byNights.set(key, [s]);
  }
  const running = known.filter((s) => s.from < c.today);
  const matched = new Set<string>();
  const before = (e: CalendarEntry): StoredEntry | null =>
    byNights.get(`${e.from}|${e.to}`)?.find((s) => !matched.has(s.id)) ??
    // a stay that has begun: some sites cut off the nights that are over
    (e.from <= c.today
      ? running.find((s) => !matched.has(s.id) && s.to === e.to && s.from <= e.from)
      : null) ??
    null;

  const plan: LinkPlan = { add: [], keep: [], drop: [] };
  for (const e of read) {
    const was = before(e);
    if (!was) {
      plan.add.push(judge(e, null, c));
      continue;
    }
    matched.add(was.id);
    const entry = judge({ ...e, from: was.from }, was, c);
    plan.keep.push({
      id: was.id,
      entry,
      changed:
        entry.kind !== was.kind ||
        entry.summary !== was.summary ||
        entry.outcome !== was.outcome ||
        entry.stayId !== was.stayId ||
        entry.aloneSince !== was.aloneSince,
    });
  }
  plan.drop = known.filter((s) => !matched.has(s.id)).map((s) => s.id);
  return plan;
}

/** What one range means here, given what it meant before. */
export function judge(e: CalendarEntry, was: StoredEntry | null, c: LinkContext): JudgedEntry {
  const is = (
    outcome: EntryOutcome,
    holds: boolean,
    stayId: string | null = null,
    aloneSince: string | null = null,
  ): JudgedEntry => ({ ...e, outcome, holds, stayId, aloneSince });
  const over = c.rooms === 1 ? c.stays.filter((s) => s.from < e.to && s.to > e.from) : [];
  /** The host typed the site's stay in here by hand. */
  const isCopy = (s: StayHere): boolean =>
    s.typedIn && s.to === e.to && (s.from === e.from || (s.from < c.today && e.from <= c.today));

  if (was?.settled && over.length > 0)
    return is("same", true, over.find((s) => s.id === was.stayId)?.id ?? over[0]!.id);

  if (e.kind === "stay") {
    // the channel is connected as well, so its calendar repeats what we already have
    const channel = siteChannel(c.site);
    const others = over.filter((s) => s.channel === null || s.channel !== channel);
    if (over.length === 0) return is("adds", true);
    if (others.length === 0) return is("same", true, over[0]!.id);
    return over.length === 1 && isCopy(over[0]!)
      ? is("same", true, over[0]!.id)
      : is("clash", true, others[0]!.id);
  }

  if (e.kind === "closed" && !c.takeClosed) return is("left", false);
  const firstSight = was === null || was.outcome === "left";

  if (e.kind === "taken" && over.length > 0 && was?.outcome !== "same") {
    if (was && !firstSight) {
      if (was.outcome === "clash" && over.some((s) => s.id === was.stayId))
        return is("clash", true, was.stayId);
      // it was there before our stay was made, so it cannot be a copy of it
      const newer = over.find((s) => s.madeAt > was.firstSeenAt);
      if (newer) return isCopy(newer) ? is("same", true, newer.id) : is("clash", true, newer.id);
    } else {
      // had the site closed these nights because of our stay, it would have closed all of them
      const from = later(e.from, c.today);
      const cut = over.find((s) => s.to > e.to || later(s.from, c.today) < from);
      if (cut) return is("clash", true, cut.id);
    }
  }

  const nothingLeft = nights(later(e.from, c.today), e.to).every((n) => c.full.has(n));
  if (firstSight) return nothingLeft ? is("same", false, over[0]?.id ?? null) : is("adds", true);
  if (was.outcome === "same" && !was.settled) {
    // it mirrored our nights: when those are cancelled, wait for the site to open them again
    if (nothingLeft) return is("same", false, over[0]?.id ?? null);
    const since = was.aloneSince ?? c.now;
    return hoursBetween(since, c.now) < ECHO_HOURS
      ? is("same", false, null, since)
      : is("adds", true);
  }
  return is("adds", true);
}

/**
 * A calendar that had stays and suddenly has none is far more often a site with a problem than
 * a host whose guests all cancelled in the same ten minutes. Their nights stay closed until it
 * has said so for an hour.
 */
export const EMPTY_CALENDAR_MINUTES = 60;

export function emptyCalendar(
  /** Entries ahead that we know of. */
  known: number,
  /** Entries ahead in the calendar now. */
  read: number,
  emptySince: string | null,
  now: string,
): "believe" | "wait" {
  if (read > 0 || known === 0) return "believe";
  if (emptySince === null) return "wait";
  return hoursBetween(emptySince, now) * 60 >= EMPTY_CALENDAR_MINUTES ? "believe" : "wait";
}

/** Whether an entry stands for a guest somewhere else, for counting who sleeps where. */
export const isGuestElsewhere = (kind: EntryKind, outcome: EntryOutcome): boolean =>
  outcome === "clash" || (kind === "stay" && outcome === "adds");

const later = (a: string, b: string): string => (a > b ? a : b);

const hoursBetween = (from: string, to: string): number =>
  (Date.parse(to) - Date.parse(from)) / 3_600_000;

/** The nights of a range, up to five years of them. */
function nights(from: string, to: string): string[] {
  const first = dayNumber(from);
  const count = Math.min(Math.max(0, dayNumber(to) - first), 1827);
  return Array.from({ length: count }, (_, i) =>
    new Date((first + i) * 86_400_000).toISOString().slice(0, 10),
  );
}
