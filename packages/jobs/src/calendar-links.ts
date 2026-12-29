import {
  calendarSiteName,
  calendarUnreadable,
  DomainError,
  emptyCalendar,
  hourAt,
  Id,
  LocalDate,
  localTime,
  planCalendar,
  readCalendar,
  siteTellsApart,
  type AlertType,
  type CalendarEntry,
  type CalendarProblem,
  type CalendarRead,
  type CalendarReader,
  type CalendarSite,
  type JudgedEntry,
  type LinkContext,
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleCalendarLinkRepository,
  forgetCalendarEntries,
  isoAt,
  lockPlaces,
  portfolioToday,
  portfolioZone,
  rawRows,
  sql,
  withoutTenant,
  writeJudged,
  type LinkToJudge,
  type LinkToRead,
  type Tx,
} from "@pms/db";
import { closedForSite, recomputeNights } from "./availability.js";
import { holdNights, linkContext } from "./calendar-judge.js";
import { eachOrg } from "./each-org.js";
import { planAround, type OpsDeps } from "./operations.js";

/** Calendars shared with sites that have no connection (spec 06 §6.7a). */
export interface CalendarDeps extends OpsDeps {
  calendars: CalendarReader;
}
type Deps = Omit<CalendarDeps, "calendars">;

/** How often a calendar is read. Sites write theirs anew every few minutes at best. */
export const READ_EVERY_MINUTES = 10;

/** One reading of a site's calendar, ready to be compared with what we know. */
export interface Reading {
  entries: CalendarEntry[];
  left: CalendarRead["left"];
  etag: string | null;
  lastModified: string | null;
}

export type Fetched =
  | { ok: true; name: string | null; reading: Reading }
  | { ok: true; unchanged: true }
  | { ok: false; problem: CalendarProblem };

/** Asks a site for its calendar and reads it. Touches no database, so nothing waits for it. */
export async function fetchCalendar(
  deps: Pick<CalendarDeps, "calendars" | "clock">,
  q: {
    url: string;
    site: CalendarSite;
    timezone: string;
    etag?: string | null;
    lastModified?: string | null;
  },
  o: { believeEmpty?: boolean } = {},
): Promise<Fetched> {
  const answer = await deps.calendars.read(
    // whoever says "that is right, it is empty" gets a full answer
    o.believeEmpty ? { url: q.url } : q,
  );
  if (answer.kind === "problem") return { ok: false, problem: answer.problem };
  if (answer.kind === "unchanged") return { ok: true, unchanged: true };
  const read = readCalendar(answer.text, {
    timeZone: q.timezone,
    today: deps.clock.today(q.timezone).toString(),
    tellsApart: siteTellsApart(q.site),
  });
  if (!read.ok) return read;
  const { entries, left, name } = read.calendar;
  return {
    ok: true,
    name,
    reading: { entries, left, etag: answer.etag, lastModified: answer.lastModified },
  };
}

function contextOf(
  deps: Pick<Deps, "clock">,
  tx: Tx,
  orgId: string,
  link: LinkToJudge,
  entries: Parameters<typeof linkContext>[2],
): Promise<LinkContext> {
  const nowMs = deps.clock.now().epochMilliseconds;
  return linkContext(tx, link, entries, nowMs, (l, nights) =>
    closedForSite(tx, orgId, { ...l, linkId: l.id, ...nights, nowMs }),
  );
}

export interface Applied {
  /**
   * `waiting`: the calendar came back empty, and its nights stay closed for now. `skipped`: it is
   * gone, or somebody has asked the site again in the meantime.
   */
  state: "applied" | "waiting" | "skipped";
  added: number;
  removed: number;
  /** Something about who sleeps where is different now. */
  changed: boolean;
}
const nothing = (state: Applied["state"]): Applied => ({
  state,
  added: 0,
  removed: 0,
  changed: false,
});

/**
 * The link, for changing what it says. The rooms come first and the link after them, as everywhere
 * that counts nights: two who change the same listing wait for each other, and never both ways.
 */
async function hold(
  repo: DrizzleCalendarLinkRepository,
  tx: Tx,
  linkId: string,
): Promise<LinkToRead | null> {
  const link = await repo.get(linkId);
  if (!link) return null;
  await lockPlaces(tx, [link.propertyId]);
  return repo.get(linkId, { lock: true });
}

/**
 * Carries out what a reading changes (LINK-1 to LINK-5): closes the nights of new stays, opens those
 * of stays that are gone, and counts the rooms once, so that a stay whose dates moved never leaves
 * its nights open in between. Without a reading, what we know is judged again.
 */
async function applyReading(
  deps: Deps,
  tx: Tx,
  orgId: string,
  link: LinkToRead,
  reading: Reading | null,
  o: { believeEmpty?: boolean } = {},
): Promise<Applied> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  const nowMs = deps.clock.now().epochMilliseconds;
  const now = new Date(nowMs).toISOString();
  const { today } = hourAt(nowMs, link.timezone);
  const ahead = (await repo.entries(link.id)).filter((e) => e.to > today);
  const read: readonly CalendarEntry[] = reading?.entries ?? ahead;

  if (
    reading &&
    !o.believeEmpty &&
    emptyCalendar(ahead.length, read.length, link.emptySince, now) === "wait"
  ) {
    await repo.update(
      link.id,
      {
        emptySince: link.emptySince ?? now,
        // asked in full the next time: "nothing changed" would not say that it is empty
        etag: null,
        lastModified: null,
      },
      now,
    );
    return nothing("waiting");
  }

  const plan = planCalendar(
    read,
    ahead,
    await contextOf(deps, tx, orgId, link, [...read, ...ahead]),
  );
  const touched = new Set<string>();
  const touch = (e: { from: string; to: string }): void => {
    for (let d = later(e.from, today); d < e.to; d = nextDay(d)) touched.add(d);
  };
  /** Closes or opens the nights of an entry; what is behind us is somebody else's by now. */
  const held = async (
    e: JudgedEntry,
    blockId: string | null,
    from = e.from,
  ): Promise<string | null> => {
    const id = await holdNights(tx, orgId, link, { ...e, from }, blockId, today);
    if (id !== blockId) touch(e);
    return id;
  };

  const known = new Map(ahead.map((e) => [e.id, e]));
  for (const id of plan.drop) {
    const { blockId, ...was } = known.get(id)!;
    await held({ ...was, outcome: "left", holds: false }, blockId);
  }
  await repo.dropEntries(plan.drop, now);
  for (const { id, entry, changed } of plan.keep) {
    const was = known.get(id)!;
    if (!changed && entry.holds === (was.blockId !== null)) continue;
    const blockId = await held(entry, was.blockId, later(entry.from, today));
    // a guest there, or only closed: that decides whether somebody is booked twice
    if (was.kind !== entry.kind || was.outcome !== entry.outcome) touch(entry);
    if (was.kind !== entry.kind || was.summary !== entry.summary)
      await repo.rewriteEntry(id, entry);
    await writeJudged(tx, id, entry, blockId, now);
  }
  for (const e of plan.add) await repo.addEntry(link.id, e, await held(e, null), now);

  if (reading)
    await repo.update(
      link.id,
      {
        emptySince: null,
        leftOut: reading.left,
        etag: reading.etag,
        lastModified: reading.lastModified,
      },
      now,
    );
  const nights = [...touched].map((date) => ({ roomTypeId: link.roomTypeId, date }));
  await recomputeNights(tx, orgId, nights, nowMs, "calendar_link");
  const changed = plan.add.length > 0 || plan.drop.length > 0 || plan.keep.some((k) => k.changed);
  // a guest elsewhere leaves a flat to clean as well
  if (changed) await planAround(tx, deps.clock, orgId, [link.propertyId]);
  return { state: "applied", added: plan.add.length, removed: plan.drop.length, changed };
}

export type LinkReading =
  { state: "problem"; problem: CalendarProblem } | (Applied & { propertyId: string | null });

/**
 * Carries out what a site answered. `startedAt` is when it was asked: when somebody has asked again
 * since, that answer is the newer one, whichever comes in first.
 */
export async function settleReading(
  deps: Deps,
  tx: Tx,
  orgId: string,
  linkId: string,
  fetched: Fetched,
  o: { startedAt: string; believeEmpty?: boolean },
): Promise<LinkReading> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  const nowMs = deps.clock.now().epochMilliseconds;
  const now = new Date(nowMs).toISOString();
  const link = await hold(repo, tx, linkId);
  if (!link || (link.triedAt !== null && Date.parse(link.triedAt) > Date.parse(o.startedAt)))
    return { ...nothing("skipped"), propertyId: null };

  if (!fetched.ok) {
    // LINK-6: the nights we know of stay closed, and the site is asked less and less often
    const since = link.failingSince ?? now;
    const hours = hoursBetween(since, now);
    await repo.update(
      linkId,
      {
        triedAt: o.startedAt,
        failingSince: since,
        problem: fetched.problem,
        nextReadAt: inMinutes(now, hours < 1 ? READ_EVERY_MINUTES : hours < 24 ? 30 : 120),
      },
      now,
    );
    deps.log.warn({ orgId, linkId, problem: fetched.problem, since }, "calendar_link.unreadable");
    await watchCalendars(tx, orgId, nowMs);
    return { state: "problem", problem: fetched.problem };
  }

  const reading = "unchanged" in fetched ? null : fetched.reading;
  const applied = await applyReading(deps, tx, orgId, link, reading, o);
  await repo.update(
    linkId,
    {
      triedAt: o.startedAt,
      readAt: now,
      failingSince: null,
      problem: null,
      nextReadAt: inMinutes(o.startedAt, READ_EVERY_MINUTES),
    },
    now,
  );
  if (link.failingSince) await watchCalendars(tx, orgId, nowMs);
  if (applied.changed)
    deps.log.info(
      { orgId, linkId, added: applied.added, removed: applied.removed },
      "calendar_link.changed",
    );
  return { ...applied, propertyId: link.propertyId };
}

/** Reads one calendar when its turn has come. */
export async function readCalendarLink(
  deps: CalendarDeps,
  orgId: string,
  linkId: string,
): Promise<LinkReading> {
  const startedAt = new Date(deps.clock.now().epochMilliseconds).toISOString();
  const link = await asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
    const mine = await repo.claim(linkId, startedAt, inMinutes(startedAt, READ_EVERY_MINUTES));
    return mine ? repo.get(linkId) : null;
  });
  if (!link) return { ...nothing("skipped"), propertyId: null };
  // the site is asked with no transaction open: it may take its time
  const fetched = await fetchCalendar(deps, link);
  return asSystem(deps.db, orgId, (tx) =>
    settleReading(deps, tx, orgId, linkId, fetched, { startedAt }),
  );
}

/** Problems that do not go away by themselves are told sooner. */
const LASTING: ReadonlySet<CalendarProblem> = new Set([
  "not_found",
  "refused",
  "not_calendar",
  "private_address",
  "too_big",
]);
const UNREADABLE: AlertType = "calendar_unreadable";

/**
 * Raises an alert for every calendar that has not been readable for a while, and closes those of
 * the ones that are read again or no longer linked (LINK-6).
 */
async function watchCalendars(tx: Tx, orgId: string, nowMs: number): Promise<void> {
  const now = new Date(nowMs).toISOString();
  const failing = await rawRows<{
    linkId: string;
    site: string;
    propertyId: string;
    propertyTitle: string;
    problem: CalendarProblem;
    since: string;
  }>(
    tx,
    sql`select l.id as "linkId", l.name as site, p.id as "propertyId", p.title as "propertyTitle", l.problem, ${isoAt(sql`l.failing_since`)} as since
      from calendar_link l join property p on p.id = l.property_id
      where l.org_id = ${orgId} and l.state = 'active' and l.failing_since is not null and p.archived_at is null order by l.id`,
  );
  const live = failing
    .filter((l) => hoursBetween(l.since, now) >= (LASTING.has(l.problem) ? 1 : 3))
    .map(calendarUnreadable);
  const alerts = new DrizzleAnalyticsRepository(tx, orgId);
  if (live.length > 0)
    await alerts.raise(live, localTime(nowMs, await portfolioZone(tx, orgId)).date);
  if (live.length > 0 || (await alerts.hasLiveAlert([UNREADABLE])))
    await alerts.resolveStale(
      UNREADABLE,
      live.map((a) => a.key),
    );
}

// ---- what the host does --------------------------------------------------------------------------

/** Saves a link together with its first reading: from this moment on its nights are closed. */
export async function openCalendarLink(
  deps: Deps,
  tx: Tx,
  orgId: string,
  l: {
    propertyId: string;
    roomTypeId: string;
    name: string;
    site: CalendarSite;
    url: string;
    host: string;
    takeClosed: boolean;
    reading: Reading;
  },
): Promise<string> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  await lockPlaces(tx, [l.propertyId]);
  if (await repo.withAddress(l.roomTypeId, l.url)) throw alreadyLinked();
  const id = Id.next();
  const now = new Date(deps.clock.now().epochMilliseconds).toISOString();
  await repo.insert({
    ...l,
    id,
    name: l.name.trim() || calendarSiteName(l.site, l.host),
    nextReadAt: inMinutes(now, READ_EVERY_MINUTES),
    now,
  });
  await settleReading(
    deps,
    tx,
    orgId,
    id,
    { ok: true, name: null, reading: l.reading },
    { startedAt: now },
  );
  return id;
}

/**
 * The site handed out a new address for its calendar. The link stays, with everything it knows, so
 * no night opens between the old address and the first reading of the new one.
 */
export async function moveCalendarLink(
  deps: Deps,
  tx: Tx,
  orgId: string,
  linkId: string,
  a: {
    name: string;
    site: CalendarSite;
    url: string;
    host: string;
    takeClosed: boolean;
    reading: Reading;
  },
): Promise<boolean> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  const link = await hold(repo, tx, linkId);
  if (!link) return false;
  const other = await repo.withAddress(link.roomTypeId, a.url);
  if (other && other !== linkId) throw alreadyLinked();
  const now = new Date(deps.clock.now().epochMilliseconds).toISOString();
  await repo.setAddress(
    linkId,
    { ...a, name: a.name.trim() || calendarSiteName(a.site, a.host) },
    now,
  );
  await repo.update(linkId, { state: "active", takeClosed: a.takeClosed }, now);
  // somebody has just looked at what is in it
  await settleReading(
    deps,
    tx,
    orgId,
    linkId,
    { ok: true, name: null, reading: a.reading },
    { startedAt: now, believeEmpty: true },
  );
  return true;
}

/**
 * How a link is called, whether nights the site only keeps closed are closed here too, and whether
 * it is read at the moment. While it is paused, the nights we know of stay closed.
 */
export async function changeCalendarLink(
  deps: Deps,
  tx: Tx,
  orgId: string,
  linkId: string,
  patch: { name?: string; takeClosed?: boolean; paused?: boolean },
): Promise<boolean> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  const link = await hold(repo, tx, linkId);
  if (!link) return false;
  const name = patch.name?.trim() || link.name;
  const takeClosed = patch.takeClosed ?? link.takeClosed;
  const nowMs = deps.clock.now().epochMilliseconds;
  const now = new Date(nowMs).toISOString();
  await repo.update(linkId, { name, takeClosed }, now);
  if (takeClosed !== link.takeClosed)
    await applyReading(deps, tx, orgId, { ...link, name, takeClosed }, null);
  if (patch.paused !== undefined) {
    // read again as soon as it goes on: something may have been booked there in the meantime
    await repo.update(linkId, { state: patch.paused ? "paused" : "active", nextReadAt: now }, now);
    await watchCalendars(tx, orgId, nowMs);
  }
  return true;
}

/** The nights a link closed are free again, unless somebody else has them. */
export async function closeCalendarLink(
  deps: Deps,
  tx: Tx,
  orgId: string,
  linkId: string,
): Promise<boolean> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  const link = await hold(repo, tx, linkId);
  if (!link) return false;
  // a reading of nothing, on purpose
  await applyReading(deps, tx, orgId, link, NOTHING_READ, { believeEmpty: true });
  const now = new Date(deps.clock.now().epochMilliseconds).toISOString();
  await repo.update(linkId, { state: "removed", removedAt: now }, now);
  await watchCalendars(tx, orgId, deps.clock.now().epochMilliseconds);
  return true;
}
const NOTHING_READ: Reading = {
  entries: [],
  left: { ours: 0, repeating: 0, withoutNight: 0, unreadable: 0, tooMany: 0 },
  etag: null,
  lastModified: null,
};

/**
 * "It is the same guest", said by somebody who looked, or taken back (spec 06 §6.7a). `bookingId`
 * is the stay here; null when it is the guest of another linked calendar.
 */
export async function settleGuest(
  deps: Deps,
  tx: Tx,
  orgId: string,
  entryId: string,
  said: { same: true; bookingId: string | null } | { same: false },
): Promise<boolean> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  const found = await repo.entry(entryId);
  if (!found) return false;
  await lockPlaces(tx, [found.propertyId]);
  const e = await repo.entry(entryId);
  if (!e) return false;
  const nowMs = deps.clock.now().epochMilliseconds;
  await repo.settle(entryId, said, new Date(nowMs).toISOString());
  const { today } = await placeOf(tx, e.propertyId, nowMs);
  const nights = [];
  for (let date = later(e.from, today); date < e.to; date = nextDay(date))
    nights.push({ roomTypeId: e.roomTypeId, date });
  // counting the nights judges what is in the calendars first
  await recomputeNights(tx, orgId, nights, nowMs, "calendar_link");
  await planAround(tx, deps.clock, orgId, [e.propertyId]);
  return true;
}

async function placeOf(tx: Tx, propertyId: string, nowMs: number): Promise<{ today: string }> {
  const [p] = await rawRows<{ timezone: string }>(
    tx,
    sql`select timezone from property where id = ${propertyId}`,
  );
  return hourAt(nowMs, p!.timezone);
}

// ---- the worker ----------------------------------------------------------------------------------

/** Every link whose turn it is, in every organization (`calendar.sweep`). */
export async function readDueCalendars(
  deps: CalendarDeps,
): Promise<{ read: number; changed: Array<{ orgId: string; propertyId: string }> }> {
  const now = deps.clock.now().toString();
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct l.org_id as id from calendar_link l join property p on p.id = l.property_id
          where l.state = 'active' and l.next_read_at <= ${now} and p.archived_at is null`,
    ),
  );
  let read = 0;
  const changed = new Map<string, { orgId: string; propertyId: string }>();
  await eachOrg(
    deps.log,
    "calendar.sweep",
    orgs.map((o) => o.id),
    async (orgId) => {
      const due = await asSystem(deps.db, orgId, (tx) =>
        new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto).due(now, MOST),
      );
      // a few at a time: most of the wait is for the other site
      for (let i = 0; i < due.length; i += AT_ONCE)
        for (const r of await Promise.all(due.slice(i, i + AT_ONCE).map((id) => one(orgId, id)))) {
          if (r === null || r.state === "skipped") continue;
          read++;
          if (r.state !== "problem" && r.changed && r.propertyId)
            changed.set(r.propertyId, { orgId, propertyId: r.propertyId });
        }
    },
  );
  return { read, changed: [...changed.values()] };

  /** One calendar must not keep the others waiting. */
  async function one(orgId: string, linkId: string): Promise<LinkReading | null> {
    try {
      return await readCalendarLink(deps, orgId, linkId);
    } catch (err) {
      deps.log.error({ orgId, linkId, err }, "calendar_link.failed");
      return null;
    }
  }
}
const AT_ONCE = 4;
/** The most of one organization in a round; the next one is two minutes away. */
const MOST = 200;

/** What the sites had written about stays that are long over is nobody's business any more. */
export async function forgetOldCalendarEntries(
  deps: Pick<CalendarDeps, "db" | "clock" | "log">,
): Promise<number> {
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(tx, sql`select distinct org_id as id from calendar_link`),
  );
  const gone = await eachOrg(
    deps.log,
    "retention.calendar_entries",
    orgs.map((o) => o.id),
    (orgId) =>
      asSystem(deps.db, orgId, async (tx) =>
        forgetCalendarEntries(
          tx,
          orgId,
          (await portfolioToday(tx, orgId, deps.clock)).minusDays(KEPT_DAYS).toString(),
        ),
      ),
  );
  return gone.reduce((n, k) => n + k, 0);
}
const KEPT_DAYS = 90;

const alreadyLinked = (): DomainError =>
  new DomainError("calendar_linked", "this listing already reads that calendar");
const later = (a: string, b: string): string => (a > b ? a : b);
const nextDay = (iso: string): string => LocalDate.parse(iso).plusDays(1).toString();
const inMinutes = (iso: string, minutes: number): string =>
  new Date(Date.parse(iso) + minutes * 60_000).toISOString();
const hoursBetween = (from: string, to: string): number =>
  (Date.parse(to) - Date.parse(from)) / 3_600_000;
