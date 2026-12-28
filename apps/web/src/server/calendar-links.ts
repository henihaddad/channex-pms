import {
  baseUrl,
  calendarAddress,
  calendarSiteName,
  channelKey,
  planCalendar,
  siteChannel,
  siteTellsApart,
  type AddressProblem,
  type CalendarProblem,
  type CalendarRead,
  type CalendarSite,
  type EntryKind,
  type EntryOutcome,
} from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleCalendarLinkRepository,
  DrizzleDoubleBookingRepository,
  rawRows,
  sql,
  type CalendarLinkRow,
} from "@pms/db";
import {
  applyCalendar,
  closeCalendarLink,
  fetchCalendar,
  linkContext,
  listingNames,
  moveCalendarLink,
  openCalendarLink,
  readCalendarNow,
  READ_EVERY_MINUTES,
  watchDoubleBookingsIn,
  type CalendarDeps,
  type LinkReading,
} from "@pms/jobs";
import { container } from "./container";
import { HttpProblem, notFound } from "./errors";
import { icalPath, linkToken } from "./ical";
import type { ActorCtx } from "./with-permission";

/**
 * Calendar links for the console and the API (spec 06 §6.7a; persona: the owner-operator who
 * also sells on a site without a connection). Everything that is judged here is judged by the
 * same rules the ten-minute reading runs, so a preview says what will really happen.
 */

async function calendarDeps(): Promise<CalendarDeps> {
  const c = await container();
  return {
    db: c.db.db,
    clock: c.clock,
    crypto: c.crypto,
    lock: c.lock,
    log: c.log,
    calendars: c.calendars,
  };
}

const links = async (ctx: ActorCtx) =>
  new DrizzleCalendarLinkRepository(ctx.tx, ctx.orgId, (await container()).crypto);

// ---- what is linked ----------------------------------------------------------------------

/** How a link stands: what the page says first, and in which colour. */
export type LinkStanding = "fine" | "paused" | "failing" | "empty";

export interface CalendarLinkView {
  id: string;
  propertyId: string;
  roomTypeId: string;
  /** What people call the listing. */
  listing: string;
  name: string;
  site: CalendarSite;
  standing: LinkStanding;
  takeClosed: boolean;
  /** Whether the site has one word for a guest and another for closed nights. */
  tellsApart: boolean | null;
  readAt: string | null;
  failingSince: string | null;
  problem: CalendarProblem | null;
  emptySince: string | null;
  left: CalendarRead["left"] | null;
  ahead: CalendarLinkRow["ahead"];
  /** Our calendar, as this site may read it; null while the listing is not set up for it. */
  address: string | null;
  fetchedAt: string | null;
  /** The site has a real connection for this listing as well. */
  connected: boolean;
}

export interface CalendarListing {
  roomTypeId: string;
  propertyId: string;
  title: string;
  rooms: number;
}

export interface CalendarLinksView {
  links: CalendarLinkView[];
  listings: CalendarListing[];
  /** Double bookings that are open now, whatever they came from. */
  doubleBookings: number;
  everyMinutes: number;
}

const standingOf = (l: CalendarLinkRow): LinkStanding =>
  l.state === "paused" ? "paused" : l.failingSince ? "failing" : l.emptySince ? "empty" : "fine";

async function viewsOf(
  ctx: ActorCtx,
  rows: readonly CalendarLinkRow[],
): Promise<CalendarLinkView[]> {
  const c = await container();
  const names = await listingNames(ctx.tx, [...new Set(rows.map((r) => r.roomTypeId))]);
  const tokens = await webhookTokens(ctx);
  const connected = await connectedChannels(ctx);
  const base = baseUrl(c.config.NEXT_PUBLIC_APP_URL);
  return rows.map((l) => {
    const token = tokens.get(l.propertyId);
    const channel = siteChannel(l.site);
    return {
      id: l.id,
      propertyId: l.propertyId,
      roomTypeId: l.roomTypeId,
      listing: names.get(l.roomTypeId)?.title ?? l.propertyTitle,
      name: l.name,
      site: l.site,
      standing: standingOf(l),
      takeClosed: l.takeClosed,
      tellsApart: siteTellsApart(l.site),
      readAt: l.readAt,
      failingSince: l.failingSince,
      problem: l.problem,
      emptySince: l.emptySince,
      left: l.leftOut,
      ahead: l.ahead,
      address: token ? `${base}${icalPath(l.id, linkToken(c.crypto, l.id, token))}` : null,
      fetchedAt: l.fetchedAt,
      connected: channel !== null && connected.has(`${l.roomTypeId}|${channel}`),
    };
  });
}

async function webhookTokens(ctx: ActorCtx): Promise<Map<string, string>> {
  const rows = await rawRows<{ id: string; webhook_token: string }>(
    ctx.tx,
    sql`select id, webhook_token from property where webhook_token is not null and archived_at is null`,
  );
  return new Map(rows.map((r) => [r.id, r.webhook_token]));
}

/** Listings a channel really sells, as `<room type>|<channel>`. */
async function connectedChannels(ctx: ActorCtx): Promise<Set<string>> {
  const rows = await rawRows<{ room_type_id: string; adapter_code: string }>(
    ctx.tx,
    sql`select distinct rp.room_type_id, c.adapter_code from channel_connection c
          join channel_mapping m on m.connection_id = c.id join rate_plan rp on rp.id = m.rate_plan_id
          where c.is_active and c.archived_at is null`,
  );
  return new Set(rows.map((r) => `${r.room_type_id}|${channelKey(r.adapter_code)}`));
}

export async function calendarLinksView(
  ctx: ActorCtx,
  only: { propertyId?: string } = {},
): Promise<CalendarLinksView> {
  const nowIso = (await container()).clock.now().toString();
  const rows = await (await links(ctx)).list({ nowIso, ...only });
  const open = await new DrizzleAnalyticsRepository(ctx.tx, ctx.orgId).alerts("open");
  return {
    links: await viewsOf(ctx, rows),
    listings: await calendarListings(ctx),
    doubleBookings: open.filter((a) => a.type === "double_booking").length,
    everyMinutes: READ_EVERY_MINUTES,
  };
}

/** Every listing that can be linked, by the name people know it by. */
export async function calendarListings(ctx: ActorCtx): Promise<CalendarListing[]> {
  const rows = await rawRows<{ id: string; property_id: string; rooms: number }>(
    ctx.tx,
    sql`select rt.id, rt.property_id, rt.count_of_rooms as rooms from room_type rt join property p on p.id = rt.property_id
          where rt.archived_at is null and p.archived_at is null and p.state <> 'archived'
          order by p.title, rt.title, rt.id`,
  );
  const names = await listingNames(
    ctx.tx,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    roomTypeId: r.id,
    propertyId: r.property_id,
    title: names.get(r.id)?.title ?? "",
    rooms: r.rooms,
  }));
}

// ---- one link ------------------------------------------------------------------------------

/** One range of nights in a site's calendar, and what it does here. */
export interface CalendarNights {
  /** Null in a preview: it is not saved yet. */
  id: string | null;
  from: string;
  to: string;
  kind: EntryKind;
  summary: string;
  outcome: EntryOutcome;
  /** Somebody here said "it is the same guest". */
  settled: boolean;
  /** The stay here it equals or clashes with. */
  stay: { id: string; guest: string; otaName: string | null } | null;
}

export interface CalendarLinkPage {
  link: CalendarLinkView;
  nights: CalendarNights[];
  everyMinutes: number;
}

export async function calendarLinkPage(
  ctx: ActorCtx,
  linkId: string,
): Promise<CalendarLinkPage | null> {
  if (!/^[0-9a-f-]{36}$/.test(linkId)) return null;
  const { clock } = await container();
  const repo = await links(ctx);
  const [row] = await repo.list({ nowIso: clock.now().toString(), id: linkId });
  if (!row) return null;
  const today = clock.today(row.timezone).toString();
  const entries = (await repo.entries(linkId)).filter((e) => e.to > today);
  const stays = await staysOf(
    ctx,
    entries.map((e) => e.stayId),
  );
  const [link] = await viewsOf(ctx, [row]);
  return {
    link: link!,
    everyMinutes: READ_EVERY_MINUTES,
    nights: entries.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      kind: e.kind,
      summary: e.summary,
      outcome: e.outcome,
      settled: e.settled,
      stay: e.stayId ? (stays.get(e.stayId) ?? null) : null,
    })),
  };
}

async function staysOf(ctx: ActorCtx, ids: ReadonlyArray<string | null>) {
  const c = await container();
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  const rows = await new DrizzleDoubleBookingRepository(ctx.tx, ctx.orgId, c.crypto).guestsOf(
    wanted,
  );
  return new Map(rows.map((r) => [r.id, r]));
}

// ---- before it is linked ---------------------------------------------------------------------

/** Why an address cannot be linked. */
export type LinkProblem = AddressProblem | CalendarProblem | "own_address" | "already_linked";

export interface CalendarPreview {
  site: CalendarSite;
  /** What the link will be called. */
  name: string;
  /** What the calendar calls itself, when it says. */
  title: string | null;
  tellsApart: boolean | null;
  rooms: number;
  /** As if nights the site only keeps closed were closed here too; the form shows both. */
  nights: CalendarNights[];
  left: CalendarRead["left"];
  /** The same site is connected for real on this listing. */
  connected: boolean;
}

export type PreviewAnswer =
  { ok: true; preview: CalendarPreview } | { ok: false; problem: LinkProblem; site: string | null };

interface Wanted {
  propertyId: string;
  roomTypeId: string;
  address: string;
  /** The link whose address changes, when it is not a new one. */
  linkId?: string;
}

/** Reads what somebody pasted and says what linking it would do. Saves nothing. */
export async function previewCalendar(ctx: ActorCtx, w: Wanted): Promise<PreviewAnswer> {
  const r = await look(ctx, w);
  if (!r.ok) return r;
  const { address: a, fetched, listing } = r;
  const deps = await calendarDeps();
  const { entries, left } = fetched.reading;
  const plan = planCalendar(
    entries,
    [],
    await linkContext(
      deps,
      ctx.tx,
      ctx.orgId,
      { ...listing, site: a.site, takeClosed: true, ...(w.linkId ? { id: w.linkId } : {}) },
      entries,
    ),
  );
  const stays = await staysOf(
    ctx,
    plan.add.map((e) => e.stayId),
  );
  const channel = siteChannel(a.site);
  return {
    ok: true,
    preview: {
      site: a.site,
      name: calendarSiteName(a.site, a.host),
      title: fetched.name,
      tellsApart: siteTellsApart(a.site),
      rooms: listing.rooms,
      left,
      connected:
        channel !== null && (await connectedChannels(ctx)).has(`${listing.roomTypeId}|${channel}`),
      nights: plan.add.map((e) => ({
        id: null,
        from: e.from,
        to: e.to,
        kind: e.kind,
        summary: e.summary,
        outcome: e.outcome,
        settled: false,
        stay: e.stayId ? (stays.get(e.stayId) ?? null) : null,
      })),
    },
  };
}

async function look(ctx: ActorCtx, w: Wanted) {
  const no = (problem: LinkProblem, site: string | null = null) => ({
    ok: false as const,
    problem,
    site,
  });
  const listing = await listingAt(ctx, w);
  const a = calendarAddress(w.address);
  if (!a.ok) return no(a.problem, a.site ? calendarSiteName(a.site, "") : null);
  const c = await container();
  if (new URL(a.url).host === new URL(c.config.NEXT_PUBLIC_APP_URL).host) return no("own_address");
  const site = calendarSiteName(a.site, a.host);
  const known = await (await links(ctx)).withAddress(listing.roomTypeId, a.url);
  if (known && known !== w.linkId) return no("already_linked", site);
  const fetched = await fetchCalendar(await calendarDeps(), {
    url: a.url,
    site: a.site,
    timezone: listing.timezone,
  });
  if (!fetched.ok) return no(fetched.problem, site);
  // asked without saying what we have, so nobody answers "nothing changed"
  if ("unchanged" in fetched) return no("busy", site);
  return { ok: true as const, address: a, fetched, listing };
}

async function listingAt(ctx: ActorCtx, w: { propertyId: string; roomTypeId: string }) {
  const [r] = await rawRows<{ rooms: number; timezone: string }>(
    ctx.tx,
    sql`select rt.count_of_rooms as rooms, p.timezone from room_type rt join property p on p.id = rt.property_id
          where rt.id = ${w.roomTypeId} and p.id = ${w.propertyId} and rt.archived_at is null and p.archived_at is null`,
  );
  if (!r) throw notFound();
  return { ...r, propertyId: w.propertyId, roomTypeId: w.roomTypeId };
}

// ---- changing something ------------------------------------------------------------------------

export type LinkAnswer =
  { ok: true; id: string } | { ok: false; problem: LinkProblem; site: string | null };

/** Links the calendar, or gives a link its new address, with a first reading right away. */
export async function linkCalendar(
  ctx: ActorCtx,
  w: Wanted & { name: string; takeClosed: boolean },
): Promise<LinkAnswer> {
  if (w.linkId) await linkAt(ctx, { linkId: w.linkId, propertyId: w.propertyId });
  const r = await look(ctx, w);
  if (!r.ok) return r;
  const deps = await calendarDeps();
  const link = {
    name: w.name,
    site: r.address.site,
    url: r.address.url,
    host: r.address.host,
    reading: r.fetched.reading,
  };
  if (w.linkId) {
    await (
      await links(ctx)
    ).update(w.linkId, { takeClosed: w.takeClosed }, deps.clock.now().toString());
    if (!(await moveCalendarLink(deps, ctx.tx, ctx.orgId, w.linkId, link))) throw notFound();
    return { ok: true, id: w.linkId };
  }
  const id = await openCalendarLink(deps, ctx.tx, ctx.orgId, {
    ...link,
    propertyId: w.propertyId,
    roomTypeId: w.roomTypeId,
    takeClosed: w.takeClosed,
    userId: ctx.userId,
  });
  return { ok: true, id };
}

async function linkAt(ctx: ActorCtx, i: { linkId: string; propertyId: string }) {
  const link = await (await links(ctx)).forReading(i.linkId);
  if (link?.propertyId !== i.propertyId) throw notFound();
  return link;
}

/** Reads it now, for somebody who is waiting. `believeEmpty`: "that is right, nobody is left". */
export async function checkCalendar(
  ctx: ActorCtx,
  i: { linkId: string; propertyId: string; believeEmpty?: boolean },
): Promise<LinkReading> {
  await linkAt(ctx, i);
  return readCalendarNow(await calendarDeps(), ctx.tx, ctx.orgId, i.linkId, {
    believeEmpty: i.believeEmpty === true,
  });
}

export async function changeCalendarLink(
  ctx: ActorCtx,
  i: { linkId: string; propertyId: string; paused?: boolean; takeClosed?: boolean },
): Promise<void> {
  await linkAt(ctx, i);
  const deps = await calendarDeps();
  const now = deps.clock.now().toString();
  await (
    await links(ctx)
  ).update(
    i.linkId,
    {
      ...(i.paused === undefined ? {} : { state: i.paused ? "paused" : "active", nextReadAt: now }),
      ...(i.takeClosed === undefined ? {} : { takeClosed: i.takeClosed }),
    },
    now,
  );
  // what we already know means something else now
  if (i.takeClosed !== undefined) {
    await applyCalendar(deps, ctx.tx, ctx.orgId, i.linkId, null);
    await watchDoubleBookingsIn(deps, ctx.tx, ctx.orgId);
  }
}

export async function removeCalendarLink(
  ctx: ActorCtx,
  i: { linkId: string; propertyId: string },
): Promise<void> {
  await linkAt(ctx, i);
  if (!(await closeCalendarLink(await calendarDeps(), ctx.tx, ctx.orgId, i.linkId)))
    throw new HttpProblem(409, "already_removed", "This calendar is no longer linked");
}
