import { LocalDate } from "../shared/local-date.js";
import { byText } from "../shared/order.js";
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
  /** Since when our own nights, which this range mirrored, are open again. */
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
  /** Whether it closes nights here: what somebody here has already is not closed a second time. */
  holds: boolean;
  settled: boolean;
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
  /** Guests the other linked calendars of this listing brought. */
  elsewhere: ReadonlyArray<{ from: string; to: string }>;
  /** Nights our calendar shows this site as closed. */
  full: ReadonlySet<string>;
  /** When the site last fetched our calendar; null when it never did, as far as we know. */
  fetchedAt: string | null;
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
 * How long a closed range may outlive the nights it mirrored before it counts as closed for its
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
  const known = stored.filter((s) => s.to > c.today).sort((a, b) => byText(a.id, b.id));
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
      const echo = grownFrom(e, known, c);
      plan.add.push(judge(e, echo && { ...echo, from: e.from, to: e.to }, c));
      continue;
    }
    matched.add(was.id);
    const entry = judge({ ...e, from: was.from }, was, c);
    plan.keep.push({ id: was.id, entry, changed: differs(entry, was) });
  }
  plan.drop = known.filter((s) => !matched.has(s.id)).map((s) => s.id);
  return plan;
}

/** Whether an entry means something else now, or says something else. */
export const differs = (now: JudgedEntry, was: StoredEntry): boolean =>
  now.kind !== was.kind ||
  now.summary !== was.summary ||
  now.outcome !== was.outcome ||
  now.stayId !== was.stayId ||
  now.settled !== was.settled ||
  now.aloneSince !== was.aloneSince;

/**
 * The range this one grew from, when that was our own nights coming back and every night it won is
 * closed here as well. Sites move the far end of their calendar on by a day every day, so the
 * nights beyond how far ahead a host lets people book come back as a new range each morning. A
 * range that got shorter is never one of these: a guest may have taken those nights.
 */
const grownFrom = (
  e: CalendarEntry,
  known: readonly StoredEntry[],
  c: LinkContext,
): StoredEntry | null =>
  e.kind === "stay"
    ? null
    : (known.find(
        (s) =>
          s.kind !== "stay" &&
          s.outcome === "same" &&
          !s.settled &&
          s.from >= e.from &&
          s.to <= e.to &&
          nights(later(e.from, c.today), e.to).every(
            (n) => c.full.has(n) || (n >= s.from && n < s.to),
          ),
      ) ?? null);

/** What one range means here, given what it meant before. */
export function judge(e: CalendarEntry, was: StoredEntry | null, c: LinkContext): JudgedEntry {
  const is = (
    outcome: EntryOutcome,
    holds: boolean,
    stayId: string | null = null,
    o: { aloneSince?: string; settled?: boolean } = {},
  ): JudgedEntry => ({
    ...e,
    outcome,
    holds,
    stayId,
    settled: o.settled ?? false,
    aloneSince: o.aloneSince ?? null,
  });
  const overlaps = (s: { from: string; to: string }): boolean => s.from < e.to && s.to > e.from;
  const over = c.rooms === 1 ? c.stays.filter(overlaps) : [];
  /** The very same nights; of a stay that has begun, a site may have forgotten the first ones. */
  const sameNights = (s: StayHere): boolean =>
    s.to === e.to && (s.from === e.from || (s.from < c.today && e.from <= c.today));
  /** The host typed the site's stay in here by hand. */
  const isCopy = (s: StayHere): boolean => s.typedIn && sameNights(s);
  /** It is one guest, and the site has them on nights that none of these stays covers. */
  const more = (those: ReadonlyArray<{ from: string; to: string }>): boolean =>
    !nights(later(e.from, c.today), e.to).every((n) => those.some((s) => n >= s.from && n < s.to));

  // said about one guest, and true for as long as that guest is here: the next one is somebody else
  if (was?.settled) {
    const theirs = c.stays.filter((s) => s.id === was.stayId && overlaps(s));
    if (theirs[0]) return is("same", more(theirs), theirs[0].id, { settled: true });
    if (was.stayId === null && c.elsewhere.some(overlaps))
      return is("same", more(c.elsewhere), null, { settled: true });
  }

  if (e.kind === "stay") {
    // the channel is connected as well, so its calendar repeats what we already have
    const channel = siteChannel(c.site);
    const own = over.filter((s) => s.channel !== null && s.channel === channel);
    // whoever else wants these nights clashes with that stay already
    const copy = over.find(isCopy) ?? own.find(sameNights);
    if (copy) return is("same", false, copy.id);
    const other = over.find((s) => !own.includes(s));
    if (other) return is("clash", true, other.id);
    // the dates changed over there, and the channel has not told us yet
    return own[0] ? is("same", more(own), own[0].id) : is("adds", true);
  }

  if (e.kind === "closed" && !c.takeClosed) return is("left", false);
  const firstSight = was === null || was.outcome === "left";

  // what mirrored our nights says nothing about who came since; a guest somebody vouched for does
  const mirrored = was?.outcome === "same" && !was.settled;
  if (e.kind === "taken" && over.length > 0 && !mirrored) {
    // Typed in with exactly these nights: that is how the guest of such a site gets here. The site
    // may also have closed them because of this stay, and nobody can tell. As the guest over there
    // the nights stay closed when the copy goes; as an echo they would open under that guest.
    const typed = over.find(isCopy);
    if (typed) return is("same", false, typed.id, { settled: true });
    if (was && !firstSight) {
      if (was.outcome === "clash" && over.some((s) => s.id === was.stayId))
        return is("clash", true, was.stayId);
      // it was there before our stay was made, so it cannot be a copy of it
      const newer = over.find((s) => s.madeAt > was.firstSeenAt);
      if (newer) return is("clash", true, newer.id);
    } else {
      // had the site closed these nights because of our stay, it would have closed all of them
      const from = later(e.from, c.today);
      const cut = over.find((s) => s.to > e.to || later(s.from, c.today) < from);
      if (cut) return is("clash", true, cut.id);
    }
  }

  const nothingLeft = nights(later(e.from, c.today), e.to).every((n) => c.full.has(n));
  if (firstSight) return nothingLeft ? is("same", false, over[0]?.id ?? null) : is("adds", true);
  if (mirrored) {
    // when the nights it mirrored open here, wait for the site to open them as well
    if (nothingLeft) return is("same", false, over[0]?.id ?? null);
    const since = was.aloneSince ?? c.now;
    // a site that has not looked at our calendar since cannot know that they are open
    const knows = c.fetchedAt === null || c.fetchedAt > since;
    return knows && hoursBetween(since, c.now) >= ECHO_HOURS
      ? is("adds", true)
      : is("same", false, null, { aloneSince: since });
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

/**
 * How the nights an entry closes count against the rooms here (spec 06 §6.7a). A guest takes a room,
 * whoever else has one. Everything else takes only what is left: where the site does not say
 * whether it is a guest it may be one, so the nights to prepare the place are kept for them too;
 * closed nights are only closed.
 */
export const countsAs = (
  kind: EntryKind,
  outcome: EntryOutcome,
): "guest" | "maybe_guest" | "closed" =>
  isGuestElsewhere(kind, outcome)
    ? "guest"
    : kind === "taken" && outcome === "adds"
      ? "maybe_guest"
      : "closed";

const later = (a: string, b: string): string => (a > b ? a : b);

const hoursBetween = (from: string, to: string): number =>
  (Date.parse(to) - Date.parse(from)) / 3_600_000;

/** The nights of a range, up to five years of them. */
function nights(from: string, to: string): string[] {
  const first = LocalDate.parse(from);
  const count = Math.min(Math.max(0, first.daysUntil(LocalDate.parse(to))), 1827);
  return Array.from({ length: count }, (_, i) => first.plusDays(i).toString());
}
