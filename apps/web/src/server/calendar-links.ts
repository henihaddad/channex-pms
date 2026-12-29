import {
  calendarAddress,
  calendarSiteName,
  channelKey,
  DomainError,
  Id,
  siteChannel,
  siteSells,
  siteTellsApart,
  withoutEnding,
  type AddressProblem,
  type CalendarAddress,
  type CalendarProblem,
  type CalendarRead,
  type CalendarSite,
  type EntryKind,
  type EntryOutcome,
} from "@pms/core";
import {
  DrizzleCalendarLinkRepository,
  loadDoubleBookings,
  rawRows,
  sql,
  uuids,
  type CalendarLinkRow,
  type DoubleBookingRow,
  type LinkToRead,
  type Tx,
} from "@pms/db";
import {
  changeCalendarLink,
  closeCalendarLink,
  fetchCalendar,
  moveCalendarLink,
  onlyLooking,
  openCalendarLink,
  READ_EVERY_MINUTES,
  settleGuest,
  settleReading,
  type LinkReading,
  type Reading,
} from "@pms/jobs";
import { placeName } from "@/lib/place";
import { container, opsDeps } from "./container";
import { notFound } from "./errors";
import { icalPath, linkToken } from "./ical";
import { guestsOf, type GuestShortName } from "./moves";
import type { ActorCtx, AfterCtx } from "./with-permission";

/**
 * Linked calendars, as the console and the API see them (spec 06 §6.7a, persona: the owner-operator
 * who also sells on a site without a connection). What a calendar does here is worked out in
 * @pms/jobs, for a look at it beforehand as well; here is who may do it and whose names stand by it.
 */

/** What reading needs of whoever asks; also once the transaction that let them in has ended. */
type Looking = Pick<ActorCtx, "tx" | "orgId" | "can">;

const linksOf = async (ctx: Pick<Looking, "tx" | "orgId">) =>
  new DrizzleCalendarLinkRepository(ctx.tx, ctx.orgId, (await container()).crypto);

const nowIso = async (): Promise<string> => (await container()).clock.now().toString();

// ---- what is linked -------------------------------------------------------------------------

/** How a link stands: what the page says first, and in which colour. */
export type LinkStanding = "fine" | "paused" | "failing" | "empty";

export interface CalendarLinkView {
  id: string;
  propertyId: string;
  roomTypeId: string;
  /** What people call the listing. */
  listing: string;
  /** How many rooms of the kind there are: a guest over there takes one of them. */
  rooms: number;
  name: string;
  site: CalendarSite;
  standing: LinkStanding;
  takeClosed: boolean;
  /** Whether the site has one word for a guest and another for closed nights; null when unknown. */
  tellsApart: boolean | null;
  /** Whether guests book there, or it is a calendar of the host's own. */
  sells: boolean;
  readAt: string | null;
  problem: CalendarProblem | null;
  left: CalendarRead["left"] | null;
  ahead: { stays: number; closed: number };
  /** Guests in it who are on the way to a room that somebody here has, or that is closed. */
  doubleBooked: number;
  /** Our calendar, as this site may read it; null while the property is not set up for it. */
  address: string | null;
  fetchedAt: string | null;
  /** The site is connected for real on this listing as well. */
  connected: boolean;
  may: { check: boolean; move: boolean; remove: boolean };
}

export interface CalendarListing {
  roomTypeId: string;
  propertyId: string;
  title: string;
}

export interface CalendarLinksView {
  links: CalendarLinkView[];
  mayLink: boolean;
  everyMinutes: number;
}

const standingOf = (l: CalendarLinkRow): LinkStanding =>
  l.state === "paused" ? "paused" : l.failingSince ? "failing" : l.emptySince ? "empty" : "fine";

async function viewsOf(
  ctx: Looking,
  rows: readonly CalendarLinkRow[],
  doubles: readonly DoubleBookingRow[],
): Promise<CalendarLinkView[]> {
  if (rows.length === 0) return [];
  const { config, crypto } = await container();
  const base = withoutEnding(config.NEXT_PUBLIC_APP_URL, "/");
  const tokens = await webhookTokens(
    ctx.tx,
    rows.map((r) => r.propertyId),
  );
  const connected = await connectedChannels(ctx.tx);
  const theirs = doubles.flatMap((d) => d.stays).filter((s) => s.link !== null);
  return rows.map((l) => {
    const token = tokens.get(l.propertyId);
    const at = { kind: "property", id: l.propertyId } as const;
    return {
      id: l.id,
      propertyId: l.propertyId,
      roomTypeId: l.roomTypeId,
      listing: placeName(l.propertyTitle, l.roomTypeTitle),
      rooms: l.rooms,
      name: l.name,
      site: l.site,
      standing: standingOf(l),
      takeClosed: l.takeClosed,
      tellsApart: siteTellsApart(l.site),
      sells: siteSells(l.site),
      readAt: l.readAt,
      problem: l.problem,
      left: l.leftOut,
      ahead: { stays: l.ahead.stays, closed: l.ahead.closed },
      doubleBooked: new Set(theirs.filter((s) => s.link.id === l.id).map((s) => s.entryId)).size,
      address: token ? `${base}${icalPath(l.id, linkToken(crypto, l.id, token))}` : null,
      fetchedAt: l.fetchedAt,
      connected: connected.has(`${l.roomTypeId}|${siteChannel(l.site) ?? ""}`),
      may: {
        check: ctx.can("channel:update_settings", at),
        move: ctx.can("channel:create", at),
        remove: ctx.can("channel:delete", at),
      },
    };
  });
}

async function webhookTokens(tx: Tx, propertyIds: readonly string[]): Promise<Map<string, string>> {
  const rows = await rawRows<{ id: string; token: string }>(
    tx,
    sql`select id, webhook_token as token from property where id = any(${uuids(propertyIds)}) and webhook_token is not null`,
  );
  return new Map(rows.map((r) => [r.id, r.token]));
}

/** Listings a channel really sells, as `<room type>|<channel>`. */
async function connectedChannels(tx: Tx): Promise<Set<string>> {
  const rows = await rawRows<{ roomTypeId: string; adapterCode: string }>(
    tx,
    sql`select distinct rp.room_type_id as "roomTypeId", c.adapter_code as "adapterCode" from channel_connection c
          join channel_mapping m on m.connection_id = c.id join rate_plan rp on rp.id = m.rate_plan_id
          where c.is_active and c.archived_at is null`,
  );
  return new Set(rows.map((r) => `${r.roomTypeId}|${channelKey(r.adapterCode)}`));
}

export async function calendarLinksView(
  ctx: Looking,
  only: { propertyId?: string } = {},
): Promise<CalendarLinksView> {
  const now = await nowIso();
  const rows = await (await linksOf(ctx)).list({ nowIso: now, ...only });
  const doubles = rows.length > 0 ? await loadDoubleBookings(ctx.tx, now) : [];
  return {
    links: await viewsOf(ctx, rows, doubles),
    mayLink: ctx.can("channel:create"),
    everyMinutes: READ_EVERY_MINUTES,
  };
}

export interface CalendarsAtAGlance {
  n: number;
  /** One of them cannot be read, or is suddenly empty. */
  trouble: boolean;
  mayLink: boolean;
}

/** What the Channels board says about linked calendars. */
export async function calendarsAtAGlance(ctx: Looking): Promise<CalendarsAtAGlance> {
  const [row] = await rawRows<Pick<CalendarsAtAGlance, "n" | "trouble">>(
    ctx.tx,
    sql`select count(*)::int as n,
          coalesce(bool_or(l.state = 'active' and (l.failing_since is not null or l.empty_since is not null)), false) as trouble
        from calendar_link l join property p on p.id = l.property_id
        where l.state <> 'removed' and p.archived_at is null`,
  );
  return { ...row!, mayLink: ctx.can("channel:create") };
}

/** Every listing that can be linked, by the name people know it by. */
export async function calendarListings(ctx: Pick<Looking, "tx">): Promise<CalendarListing[]> {
  const rows = await rawRows<{
    roomTypeId: string;
    propertyId: string;
    property: string;
    room: string;
  }>(
    ctx.tx,
    sql`select rt.id as "roomTypeId", rt.property_id as "propertyId", p.title as property, rt.title as room
          from room_type rt join property p on p.id = rt.property_id
          where rt.archived_at is null and p.archived_at is null order by p.title, rt.title, rt.id`,
  );
  return rows.map(({ property, room, ...ids }) => ({ ...ids, title: placeName(property, room) }));
}

// ---- what is in one of them -------------------------------------------------------------------

/** A stay here that has to do with a guest over there. */
export interface StayHere {
  bookingId: string;
  /** The room of it that would have to go somewhere else; null when it is the same guest. */
  bookingRoomId: string | null;
  propertyId: string;
  /** Null when nobody knows, or when whoever looks may not know. */
  guest: GuestShortName | null;
  /** It is in this very listing, so it may be the same guest (LINK-4). */
  sameRoom: boolean;
}

/** One range of nights in a site's calendar, and what it does here. */
export interface CalendarNights {
  id: string;
  from: string;
  to: string;
  kind: EntryKind;
  /** What the site wrote, for whoever may read who the guests are. */
  summary: string;
  outcome: EntryOutcome;
  /** Somebody here said that it is the same guest. */
  said: boolean;
  /** The stay here it is. */
  same: StayHere | null;
  /** The room is wanted more often than it is there, or it is closed. */
  double: {
    kind: DoubleBookingRow["kind"];
    nights: string[];
    ours: StayHere[];
    /** Other linked sites with a guest on these nights. */
    others: string[];
  } | null;
}

export interface CalendarLinkPage {
  link: CalendarLinkView;
  nights: CalendarNights[];
  everyMinutes: number;
  /** Whoever looks may say that two stays are one guest, and move one of ours. */
  maySettle: boolean;
}

export async function calendarLinkPage(
  ctx: Looking,
  linkId: string,
): Promise<CalendarLinkPage | null> {
  if (!Id.is(linkId)) return null;
  const now = await nowIso();
  const [row] = await (await linksOf(ctx)).list({ nowIso: now, id: linkId });
  if (!row) return null;
  const doubles = await loadDoubleBookings(ctx.tx, now);
  const [link] = await viewsOf(ctx, [row], doubles);
  return {
    link: link!,
    nights: await nightsOf(ctx, row, doubles),
    everyMinutes: READ_EVERY_MINUTES,
    maySettle: ctx.can("booking:modify", { kind: "property", id: row.propertyId }),
  };
}

async function nightsOf(
  ctx: Looking,
  link: CalendarLinkRow,
  doubles: readonly DoubleBookingRow[],
): Promise<CalendarNights[]> {
  const { clock } = await container();
  const today = clock.today(link.timezone).toString();
  const at = { kind: "property", id: link.propertyId } as const;
  const entries = (await (await linksOf(ctx)).entries(link.id)).filter((e) => e.to > today);
  /** Two guests come before a room that is closed, for a range that has both. */
  const wanted = new Map<string, DoubleBookingRow>();
  for (const d of doubles)
    for (const s of d.stays)
      if (s.link && (d.kind === "stays" || !wanted.has(s.entryId))) wanted.set(s.entryId, d);
  const mine = entries.map((e) => ({ e, d: wanted.get(e.id) ?? null }));
  const guests = ctx.can("booking:read", at)
    ? await guestsOf(
        ctx,
        mine.flatMap(({ e, d }) => [e.stayId, ...(d?.stays.map((s) => s.bookingId) ?? [])]),
      )
    : new Map<string, GuestShortName>();
  const mayRead = ctx.can("booking:read_pii", at);
  const rows = mine.map(({ e, d }): CalendarNights => ({
    id: e.id,
    from: e.from,
    to: e.to,
    kind: e.kind,
    summary: mayRead ? e.summary : "",
    outcome: e.outcome,
    said: e.said,
    same:
      e.outcome === "same" && e.stayId !== null
        ? {
            bookingId: e.stayId,
            bookingRoomId: null,
            propertyId: link.propertyId,
            guest: guests.get(e.stayId) ?? null,
            sameRoom: true,
          }
        : null,
    double: d && {
      kind: d.kind,
      nights: d.nights,
      ours: d.stays.flatMap((s) =>
        s.link
          ? []
          : [
              {
                bookingId: s.bookingId,
                bookingRoomId: s.bookingRoomId,
                propertyId: s.propertyId,
                guest: guests.get(s.bookingId) ?? null,
                sameRoom: s.roomTypeId === link.roomTypeId,
              },
            ],
      ),
      others: [
        ...new Set(d.stays.flatMap((s) => (s.link && s.link.id !== link.id ? s.link.name : []))),
      ],
    },
  }));
  // whoever is booked twice is why somebody reads this list
  return rows.sort((a, b) => Number(b.double !== null) - Number(a.double !== null));
}

// ---- before it is linked ----------------------------------------------------------------------

/** Why an address cannot be linked. */
export type LinkProblem = AddressProblem | CalendarProblem | "own_address" | "already_linked";
interface No {
  ok: false;
  problem: LinkProblem;
  site: string | null;
}
const no = (problem: LinkProblem, site: string | null = null): No => ({ ok: false, problem, site });

export interface CalendarWanted {
  propertyId: string;
  roomTypeId: string;
  address: string;
  /** The link whose address changes, when it is not a new one. */
  linkId?: string | undefined;
}

/** An address somebody may link, checked as far as that goes without asking the site. */
export type AskedCalendar = Asked | No;
interface Asked extends Pick<CalendarWanted, "propertyId" | "roomTypeId"> {
  ok: true;
  address: CalendarAddress & { ok: true };
  site: string;
  timezone: string;
  linkId: string | null;
  can: ActorCtx["can"];
}

export async function askedCalendar(ctx: ActorCtx, w: CalendarWanted): Promise<AskedCalendar> {
  const { propertyId, roomTypeId } = w;
  const [listing] = await rawRows<{ timezone: string }>(
    ctx.tx,
    sql`select p.timezone from room_type rt join property p on p.id = rt.property_id
          where rt.id = ${roomTypeId} and p.id = ${propertyId} and rt.archived_at is null and p.archived_at is null`,
  );
  if (!listing) throw notFound();
  const repo = await linksOf(ctx);
  if (w.linkId && (await linkAt(ctx, { linkId: w.linkId, propertyId })).roomTypeId !== roomTypeId)
    throw notFound();
  const address = calendarAddress(w.address);
  if (!address.ok)
    return no(address.problem, address.site ? calendarSiteName(address.site, "") : null);
  const { config } = await container();
  if (new URL(address.url).host === new URL(config.NEXT_PUBLIC_APP_URL).host)
    return no("own_address");
  const site = calendarSiteName(address.site, address.host);
  const known = await repo.withAddress(roomTypeId, address.url);
  if (known !== null && known !== w.linkId) return no("already_linked", site);
  return {
    ok: true,
    address,
    site,
    propertyId,
    roomTypeId,
    timezone: listing.timezone,
    linkId: w.linkId ?? null,
    can: ctx.can,
  };
}

async function ask(a: Asked): Promise<{ ok: true; title: string | null; reading: Reading } | No> {
  const r = await fetchCalendar(await container(), { ...a.address, timezone: a.timezone });
  if (!r.ok) return no(r.problem, a.site);
  // asked without saying what we have, so nobody answers "nothing changed"
  if ("unchanged" in r) return no("busy", a.site);
  return { ok: true, title: r.name, reading: r.reading };
}

/** Links the calendar, or gives a link its new address, with what has just been read. */
async function save(
  tx: Tx,
  after: AfterCtx,
  a: Asked,
  as: { name: string; takeClosed: boolean; reading: Reading },
): Promise<string> {
  const deps = await opsDeps(after.log);
  const { url, host, site } = a.address;
  const link = { ...as, url, host, site };
  if (a.linkId === null)
    return openCalendarLink(deps, tx, after.orgId, {
      ...link,
      propertyId: a.propertyId,
      roomTypeId: a.roomTypeId,
    });
  if (!(await moveCalendarLink(deps, tx, after.orgId, a.linkId, link))) throw notFound();
  return a.linkId;
}

/** Somebody else has linked the same calendar in the meantime. */
const unlessLinked =
  (a: Asked) =>
  (e: unknown): No => {
    if (e instanceof DomainError && e.code === "calendar_linked")
      return no("already_linked", a.site);
    throw e;
  };

export interface CalendarPreview {
  /** What the link will be called. */
  name: string;
  /** What the calendar calls itself, when it says. */
  title: string | null;
  link: Pick<CalendarLinkView, "listing" | "rooms" | "site" | "tellsApart" | "connected" | "left">;
  /** With the nights the site only keeps closed closed here too; the form shows it both ways. */
  nights: CalendarNights[];
  /** Ranges of the old address that are not in this one: their nights open again. */
  gone: number;
}
export type PreviewAnswer = { ok: true; preview: CalendarPreview } | No;

/**
 * Reads what somebody pasted and says what linking it would do, by doing it and taking it back.
 * Saves nothing.
 */
export async function previewCalendar(a: AskedCalendar, after: AfterCtx): Promise<PreviewAnswer> {
  if (!a.ok) return a;
  const r = await ask(a);
  if (!r.ok) return r;
  return after
    .write((tx) =>
      onlyLooking(tx, async (inner): Promise<PreviewAnswer> => {
        const ctx = { tx: inner, orgId: after.orgId, can: a.can };
        const before = a.linkId === null ? null : await calendarLinkPage(ctx, a.linkId);
        const id = await save(inner, after, a, { name: "", takeClosed: true, reading: r.reading });
        const { link, nights } = (await calendarLinkPage(ctx, id))!;
        const { listing, rooms, site, tellsApart, connected, left } = link;
        const still = new Set(nights.map((n) => n.id));
        return {
          ok: true,
          preview: {
            name: a.site,
            title: r.title,
            link: { listing, rooms, site, tellsApart, connected, left },
            nights,
            gone: before?.nights.filter((n) => !still.has(n.id)).length ?? 0,
          },
        };
      }),
    )
    .catch(unlessLinked(a));
}

// ---- changing something -----------------------------------------------------------------------

export type LinkAnswer = { ok: true; id: string } | No;

/** Links the calendar, or gives a link its new address; its nights are closed from this moment on. */
export async function linkCalendar(
  a: AskedCalendar,
  after: AfterCtx,
  as: { name: string; takeClosed: boolean },
): Promise<LinkAnswer> {
  if (!a.ok) return a;
  const r = await ask(a);
  if (!r.ok) return r;
  return after
    .write(async (tx): Promise<LinkAnswer> => {
      const { name, takeClosed } = as;
      return { ok: true, id: await save(tx, after, a, { name, takeClosed, reading: r.reading }) };
    })
    .catch(unlessLinked(a));
}

export interface WhichLink {
  linkId: string;
  propertyId: string;
}

/** The link somebody asks about, at the property they were let in for. */
async function linkAt(ctx: Pick<Looking, "tx" | "orgId">, i: WhichLink): Promise<LinkToRead> {
  const link = Id.is(i.linkId) ? await (await linksOf(ctx)).get(i.linkId) : null;
  if (link?.propertyId !== i.propertyId) throw notFound();
  return link;
}

export interface CalendarToCheck {
  link: LinkToRead;
  startedAt: string;
}
export const calendarToCheck = async (ctx: ActorCtx, i: WhichLink): Promise<CalendarToCheck> => ({
  link: await linkAt(ctx, i),
  startedAt: await nowIso(),
});

/** Reads it now, for somebody who is waiting. `believeEmpty`: "that is right, nobody is left". */
export async function checkCalendar(
  { link, startedAt }: CalendarToCheck,
  after: AfterCtx,
  o: { believeEmpty: boolean },
): Promise<LinkReading> {
  const fetched = await fetchCalendar(await container(), link, o);
  const deps = await opsDeps(after.log);
  return after.write((tx) =>
    settleReading(deps, tx, after.orgId, link.id, fetched, { ...o, startedAt }),
  );
}

export async function changeLink(
  ctx: ActorCtx,
  i: WhichLink,
  patch: { name?: string; takeClosed?: boolean; paused?: boolean },
): Promise<void> {
  await linkAt(ctx, i);
  await changeCalendarLink(await opsDeps(ctx.log), ctx.tx, ctx.orgId, i.linkId, patch);
}

export async function removeLink(ctx: ActorCtx, i: WhichLink): Promise<void> {
  await linkAt(ctx, i);
  await closeCalendarLink(await opsDeps(ctx.log), ctx.tx, ctx.orgId, i.linkId);
}

/** "It is the same guest" as the stay somebody was looking at, or taking that back (LINK-4). */
export async function settleEntry(
  ctx: ActorCtx,
  i: WhichLink & { entryId: string; bookingId: string | null },
): Promise<void> {
  const page = await calendarLinkPage(ctx, i.linkId);
  const entry = page?.nights.find((n) => n.id === i.entryId);
  if (page?.link.propertyId !== i.propertyId || !entry) throw notFound();
  const { bookingId } = i;
  // the nights mean something else by now: the page shows what
  if (bookingId === null ? !entry.said : !isSameRoom(entry, bookingId)) return;
  await settleGuest(
    await opsDeps(ctx.log),
    ctx.tx,
    ctx.orgId,
    entry.id,
    bookingId === null ? { same: false } : { same: true, bookingId },
  );
}
const isSameRoom = (n: CalendarNights, bookingId: string): boolean =>
  n.double?.ours.some((s) => s.sameRoom && s.bookingId === bookingId) ?? false;
