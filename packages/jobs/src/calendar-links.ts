import {
  calendarSiteName,
  DEFAULT_HORIZON_DAYS,
  DomainError,
  emptyCalendar,
  Id,
  LocalDate,
  planCalendar,
  readCalendar,
  siteTellsApart,
  type CalendarEntry,
  type CalendarProblem,
  type CalendarRead,
  type CalendarReader,
  type CalendarSite,
  type DomainEvent,
  type JudgedEntry,
  type LinkContext,
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleCalendarLinkRepository,
  DrizzleOperationsRepository,
  listingToday,
  portfolioToday,
  rawRows,
  sql,
  withoutTenant,
  type Tx,
} from "@pms/db";
import { fullNights, recomputeAvailability } from "./availability.js";
import { watchDoubleBookingsIn } from "./double-bookings.js";
import { eachOrg } from "./each-org.js";
import { notifyTeam } from "./notifications.js";
import { replanProperty, type OpsDeps } from "./operations.js";

export interface CalendarDeps extends OpsDeps {
  calendars: CalendarReader;
}

/** How often a calendar is read. Sites rebuild theirs every few minutes at best. */
export const READ_EVERY_MINUTES = 10;

export const CALENDARS_PATH = "/channels/calendars";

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
  opts: { believeEmpty?: boolean } = {},
): Promise<Fetched> {
  const answer = await deps.calendars.read(
    // whoever says "that is right, it is empty" gets a full answer
    opts.believeEmpty ? { url: q.url } : q,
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

type Listing = {
  site: CalendarSite;
  roomTypeId: string;
  rooms: number;
  timezone: string;
  takeClosed: boolean;
};

/** What the other site's nights are held against: the stays here, and the nights that are full. */
export async function linkContext(
  deps: Pick<CalendarDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  l: Listing & { id?: string },
  entries: readonly CalendarEntry[],
): Promise<LinkContext> {
  const today = deps.clock.today(l.timezone);
  const now = deps.clock.now().toString();
  const end = today.plusDays(DEFAULT_HORIZON_DAYS - 1).toString();
  const last = entries.reduce((max, e) => (e.to > max ? e.to : max), today.toString());
  return {
    today: today.toString(),
    now,
    site: l.site,
    rooms: l.rooms,
    takeClosed: l.takeClosed,
    stays: await new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto).staysHere(
      l.roomTypeId,
      today.toString(),
    ),
    full: await fullNights(tx, l.roomTypeId, {
      from: today.toString(),
      to: last < end ? last : end,
      nowIso: now,
      // somebody who is still typing a card number has booked nothing a site could have heard of
      holds: false,
      ...(l.id ? { exceptLinkId: l.id } : {}),
    }),
  };
}

export interface Applied {
  /** `waiting`: the calendar came back empty, and its nights stay closed for now. */
  state: "applied" | "waiting" | "gone";
  added: number;
  removed: number;
  /** Something about who sleeps where is different now. */
  changed: boolean;
}

/**
 * Carries out what a reading changes (LINK-1 to LINK-5): closes the nights of new stays, opens
 * those of stays that are gone, and works out availability once, so that a stay whose dates
 * moved never leaves its nights open in between. Without a reading, what we know is judged
 * again against the stays here.
 */
export async function applyCalendar(
  deps: Omit<CalendarDeps, "calendars">,
  tx: Tx,
  orgId: string,
  linkId: string,
  reading: Reading | null,
  opts: { believeEmpty?: boolean } = {},
): Promise<Applied> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  const link = await repo.forReading(linkId);
  if (!link) return { state: "gone", added: 0, removed: 0, changed: false };
  const now = deps.clock.now().toString();
  const today = deps.clock.today(link.timezone).toString();
  const known = await repo.entries(linkId);
  const ahead = known.filter((e) => e.to > today);
  const read: CalendarEntry[] = reading?.entries ?? ahead;

  if (
    reading &&
    !opts.believeEmpty &&
    emptyCalendar(ahead.length, read.length, link.emptySince, now) === "wait"
  ) {
    await repo.update(
      linkId,
      {
        readAt: now,
        emptySince: link.emptySince ?? now,
        failingSince: null,
        problem: null,
        // asked again in full next time: "nothing changed" would not say that it is empty
        etag: null,
        lastModified: null,
      },
      now,
    );
    return { state: "waiting", added: 0, removed: 0, changed: false };
  }

  const plan = planCalendar(
    read,
    ahead,
    await linkContext(deps, tx, orgId, { ...link, id: linkId }, [...read, ...ahead]),
  );
  const ops = new DrizzleOperationsRepository(tx, orgId);
  /** Nights that were closed or opened, for working out availability again. */
  const touched: Array<{ from: string; to: string }> = [];
  const close = async (e: JudgedEntry): Promise<string> => {
    const id = Id.next();
    await ops.insertBlock({
      id,
      propertyId: link.propertyId,
      roomTypeId: link.roomTypeId,
      unitId: null,
      dateFrom: e.from,
      dateTo: e.to,
      reason: "calendar_link",
      reducesAvailability: true,
      calendarLinkId: linkId,
    });
    touched.push(e);
    return id;
  };
  const open = async (e: { from: string; to: string; blockId: string | null }) => {
    if (!e.blockId) return;
    await ops.cancelBlock(e.blockId);
    touched.push(e);
  };

  const byId = new Map(ahead.map((e) => [e.id, e]));
  for (const id of plan.drop) await open(byId.get(id)!);
  await repo.dropEntries(plan.drop, now);
  for (const { id, entry, changed } of plan.keep) {
    const was = byId.get(id)!;
    if (!changed && entry.holds === (was.blockId !== null)) continue;
    const blockId = entry.holds ? (was.blockId ?? (await close(entry))) : null;
    if (!entry.holds) await open(was);
    await repo.updateEntry(id, entry, blockId);
  }
  for (const e of plan.add) await repo.addEntry(linkId, e, e.holds ? await close(e) : null, now);

  if (reading)
    await repo.update(
      linkId,
      {
        readAt: now,
        emptySince: null,
        failingSince: null,
        problem: null,
        leftOut: reading.left,
        etag: reading.etag,
        lastModified: reading.lastModified,
      },
      now,
    );

  for (const r of stretches(touched, today))
    await recomputeAvailability(
      tx,
      orgId,
      link.propertyId,
      link.roomTypeId,
      r.from,
      LocalDate.parse(r.to).minusDays(1).toString(),
      deps.clock.now().epochMilliseconds,
      "calendar_link",
    );
  const changed = plan.add.length > 0 || plan.drop.length > 0 || plan.keep.some((k) => k.changed);
  // a guest elsewhere leaves a flat to clean as well
  if (changed) await replanProperty(deps, tx, orgId, link.propertyId);
  return { state: "applied", added: plan.add.length, removed: plan.drop.length, changed };
}

export type LinkReading =
  | { state: "skipped" }
  | { state: "problem"; problem: CalendarProblem }
  | (Applied & { propertyId: string });

/** Problems that do not go away by themselves are told sooner. */
const LASTING: readonly CalendarProblem[] = [
  "not_found",
  "refused",
  "not_calendar",
  "private_address",
  "too_big",
];

/** Reads one calendar when its turn has come, or because somebody asked (`anyTime`). */
export async function readCalendarLink(
  deps: CalendarDeps,
  orgId: string,
  linkId: string,
  opts: { anyTime?: boolean; believeEmpty?: boolean } = {},
): Promise<LinkReading> {
  const now = deps.clock.now().toString();
  const link = await asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
    return (await repo.claim(
      linkId,
      now,
      inMinutes(now, READ_EVERY_MINUTES),
      opts.anyTime === true,
    ))
      ? repo.forReading(linkId)
      : null;
  });
  if (!link) return { state: "skipped" };

  // the site is asked with no transaction open: it may take its time
  const fetched = await fetchCalendar(deps, link, opts);
  return asSystem(deps.db, orgId, (tx) => settleReading(deps, tx, orgId, link, fetched, opts));
}

/** The same at once and in the caller's transaction, for somebody who is waiting for the answer. */
export async function readCalendarNow(
  deps: CalendarDeps,
  tx: Tx,
  orgId: string,
  linkId: string,
  opts: { believeEmpty?: boolean } = {},
): Promise<LinkReading> {
  const now = deps.clock.now().toString();
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  if (!(await repo.claim(linkId, now, inMinutes(now, READ_EVERY_MINUTES), true)))
    return { state: "skipped" };
  const link = await repo.forReading(linkId);
  if (!link) return { state: "skipped" };
  return settleReading(deps, tx, orgId, link, await fetchCalendar(deps, link, opts), opts);
}

async function settleReading(
  deps: CalendarDeps,
  tx: Tx,
  orgId: string,
  link: { id: string; propertyId: string; name: string; failingSince: string | null },
  fetched: Fetched,
  opts: { believeEmpty?: boolean },
): Promise<LinkReading> {
  const now = deps.clock.now().toString();
  if (!fetched.ok) {
    await readingFailed(deps, tx, orgId, link, fetched.problem);
    return { state: "problem", problem: fetched.problem };
  }
  const applied = await applyCalendar(
    deps,
    tx,
    orgId,
    link.id,
    "unchanged" in fetched ? null : fetched.reading,
    opts,
  );
  if ("unchanged" in fetched)
    await new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto).update(
      link.id,
      { readAt: now, failingSince: null, problem: null },
      now,
    );
  if (link.failingSince)
    await new DrizzleAnalyticsRepository(tx, orgId).resolveAlert("calendar_unreadable", link.id);
  if (applied.changed) {
    deps.log.info(
      { orgId, linkId: link.id, added: applied.added, removed: applied.removed },
      "calendar_link.changed",
    );
    await watchDoubleBookingsIn(deps, tx, orgId);
  }
  return { ...applied, propertyId: link.propertyId };
}

/** LINK-6: the nights we know stay closed, the site is asked less often, and in time the team hears of it. */
async function readingFailed(
  deps: CalendarDeps,
  tx: Tx,
  orgId: string,
  link: { id: string; propertyId: string; name: string; failingSince: string | null },
  problem: CalendarProblem,
): Promise<void> {
  const now = deps.clock.now().toString();
  const since = link.failingSince ?? now;
  const hours = (Date.parse(now) - Date.parse(since)) / 3_600_000;
  await new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto).update(
    link.id,
    {
      failingSince: since,
      problem,
      nextReadAt: inMinutes(now, hours < 1 ? READ_EVERY_MINUTES : hours < 24 ? 30 : 120),
    },
    now,
  );
  deps.log.warn({ orgId, linkId: link.id, problem, since }, "calendar_link.unreadable");
  if (hours < (LASTING.includes(problem) ? 1 : 3)) return;
  const [p] = await rawRows<{ title: string }>(
    tx,
    sql`select title from property where id = ${link.propertyId}`,
  );
  const title = p?.title ?? "";
  const told = await new DrizzleAnalyticsRepository(tx, orgId).raiseNew(
    [
      {
        type: "calendar_unreadable",
        propertyId: link.propertyId,
        key: link.id,
        severity: "warning",
        title: `The ${link.name} calendar of ${title} cannot be read`,
        detail: "New stays there do not close nights here until it can be read again.",
        link: CALENDARS_PATH,
        facts: { site: link.name, home: title },
      },
    ],
    (await listingToday(tx, link.propertyId, deps.clock)).toString(),
  );
  if (told.length > 0)
    await notifyTeam(tx, orgId, now, {
      kind: "calendar_unreadable",
      to: null,
      propertyId: link.propertyId,
      params: { property: title, site: link.name },
      path: CALENDARS_PATH,
      text: `The ${link.name} calendar of ${title} cannot be read`,
      dedupeKey: `${link.id}:${since}`,
    });
}

/** The nights a link closed are free again, unless somebody else has them. */
export async function closeCalendarLink(
  deps: Omit<CalendarDeps, "calendars">,
  tx: Tx,
  orgId: string,
  linkId: string,
): Promise<boolean> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  const now = deps.clock.now().toString();
  // a reading of nothing, on purpose
  const nothing: Reading = {
    entries: [],
    left: { ours: 0, repeating: 0, withoutNight: 0, unreadable: 0, tooMany: 0 },
    etag: null,
    lastModified: null,
  };
  const r = await applyCalendar(deps, tx, orgId, linkId, nothing, { believeEmpty: true });
  if (r.state === "gone") return false;
  await repo.update(linkId, { state: "removed", removedAt: now }, now);
  await new DrizzleAnalyticsRepository(tx, orgId).resolveAlert("calendar_unreadable", linkId);
  await watchDoubleBookingsIn(deps, tx, orgId);
  return true;
}

/** Saves a link together with its first reading: from this moment on its nights are closed. */
export async function openCalendarLink(
  deps: Omit<CalendarDeps, "calendars">,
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
    userId?: string;
  },
): Promise<string> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  if (await repo.withAddress(l.roomTypeId, l.url))
    throw new DomainError("calendar_linked", "this listing already reads that calendar");
  const id = Id.next();
  const now = deps.clock.now().toString();
  await repo.insert({
    ...l,
    id,
    name: l.name.trim() || calendarSiteName(l.site, l.host),
    now: inMinutes(now, READ_EVERY_MINUTES),
  });
  await applyCalendar(deps, tx, orgId, id, l.reading);
  await watchDoubleBookingsIn(deps, tx, orgId);
  return id;
}

/**
 * The site handed out a new address for its calendar. The link stays, with everything it knows,
 * so no night opens between the old address and the first reading of the new one.
 */
export async function moveCalendarLink(
  deps: Omit<CalendarDeps, "calendars">,
  tx: Tx,
  orgId: string,
  linkId: string,
  a: { name: string; site: CalendarSite; url: string; host: string; reading: Reading },
): Promise<boolean> {
  const repo = new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto);
  const link = await repo.forReading(linkId);
  if (!link) return false;
  const other = await repo.withAddress(link.roomTypeId, a.url);
  if (other && other !== linkId)
    throw new DomainError("calendar_linked", "this listing already reads that calendar");
  const now = deps.clock.now().toString();
  await repo.setAddress(
    linkId,
    { ...a, name: a.name.trim() || calendarSiteName(a.site, a.host) },
    now,
  );
  await repo.update(
    linkId,
    { state: "active", nextReadAt: inMinutes(now, READ_EVERY_MINUTES) },
    now,
  );
  // somebody has just looked at what is in it
  await applyCalendar(deps, tx, orgId, linkId, a.reading, { believeEmpty: true });
  await new DrizzleAnalyticsRepository(tx, orgId).resolveAlert("calendar_unreadable", linkId);
  await watchDoubleBookingsIn(deps, tx, orgId);
  return true;
}

/** Every link whose turn it is, in every organization (`calendar.sweep`). */
export async function readDueCalendars(
  deps: CalendarDeps,
): Promise<{ read: number; changed: Array<{ orgId: string; propertyId: string }> }> {
  const now = deps.clock.now().toString();
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from calendar_link where state = 'active' and next_read_at <= ${now}`,
    ),
  );
  let read = 0;
  const changed = new Map<string, { orgId: string; propertyId: string }>();
  const readAll = async (orgId: string) => {
    const due = await asSystem(deps.db, orgId, (tx) =>
      new DrizzleCalendarLinkRepository(tx, orgId, deps.crypto).due(now),
    );
    // a few at a time: most of the wait is for the other site
    for (let i = 0; i < due.length; i += PARALLEL)
      for (const r of await Promise.all(
        due.slice(i, i + PARALLEL).map((id) =>
          readCalendarLink(deps, orgId, id).catch((err: unknown) => {
            // one calendar must not keep the others waiting
            deps.log.error({ orgId, linkId: id, err }, "calendar_link.failed");
            return { state: "skipped" as const };
          }),
        ),
      )) {
        if (r.state === "skipped") continue;
        read++;
        if ("propertyId" in r && r.changed)
          changed.set(r.propertyId, { orgId, propertyId: r.propertyId });
      }
  };
  await eachOrg(
    deps.log,
    "calendar.sweep",
    orgs.map((o) => o.id),
    readAll,
  );
  return { read, changed: [...changed.values()] };
}

const PARALLEL = 4;

/**
 * Consumer of booking.revision_applied: a stay here came, moved or went, so what the linked
 * calendars said about those nights may mean something else now.
 */
export async function judgeCalendarsAgain(
  deps: Omit<CalendarDeps, "calendars">,
  event: Pick<DomainEvent, "orgId" | "payload">,
): Promise<boolean> {
  const { propertyId } = event.payload as { propertyId?: string };
  if (!propertyId) return false;
  return asSystem(deps.db, event.orgId, async (tx) => {
    const links = await rawRows<{ id: string }>(
      tx,
      sql`select id from calendar_link where property_id = ${propertyId} and state <> 'removed'`,
    );
    let changed = false;
    for (const l of links)
      changed = (await applyCalendar(deps, tx, event.orgId, l.id, null)).changed || changed;
    return changed;
  });
}

/** Stays of last year, and what the sites had written about them, are nobody's business any more. */
export async function forgetOldCalendarEntries(
  deps: Pick<CalendarDeps, "db" | "clock" | "crypto" | "log">,
): Promise<number> {
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(tx, sql`select distinct org_id as id from calendar_link`),
  );
  const gone = await eachOrg(
    deps.log,
    "retention.calendar_entries",
    orgs.map((o) => o.id),
    (id) =>
      asSystem(deps.db, id, async (tx) =>
        new DrizzleCalendarLinkRepository(tx, id, deps.crypto).forgetGone(
          (await portfolioToday(tx, id, deps.clock)).minusDays(90).toString(),
        ),
      ),
  );
  return gone.reduce((n, k) => n + k, 0);
}

const inMinutes = (iso: string, minutes: number): string =>
  new Date(Date.parse(iso) + minutes * 60_000).toISOString();

/**
 * The nights that changed, as few ranges as it takes: availability of a month in one go is
 * cheaper than of four weekends one by one, and of a whole year for two of them it is not.
 */
function stretches(
  ranges: ReadonlyArray<{ from: string; to: string }>,
  today: string,
): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  const sorted = ranges
    .map((r) => ({ from: r.from < today ? today : r.from, to: r.to }))
    .filter((r) => r.to > r.from)
    .sort((a, b) => a.from.localeCompare(b.from));
  for (const r of sorted) {
    const last = out.at(-1);
    if (last && LocalDate.parse(last.to).plusDays(30).toString() >= r.from) {
      if (r.to > last.to) last.to = r.to;
    } else out.push({ ...r });
  }
  return out;
}
