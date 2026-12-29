import {
  bookingReference,
  canForget,
  forgetOn,
  forgottenUntil,
  KEEP_MONTHS,
  mailbox,
  nobodyCame,
  phoneEnd,
  waysToBlock,
  type BlockThere,
  type Likeness,
} from "@pms/core";
import {
  DrizzleGuestRepository,
  DrizzleOperationsRepository,
  DrizzlePlatformRepository,
  DrizzleReservationRepository,
  forgetGuests,
  guestCopy,
  guestHoldings,
  guestsDue,
  guestsKept,
  GuestStory,
  holdGuests,
  inTurn,
  keepGuests,
  lastHeardOn,
  rawRows,
  sql,
  withdrawExports,
  withoutOurNotes,
  type BarredRow,
  type Barring,
  type Forgotten,
  type GuestCopy,
  type GuestCounts,
  type GuestDesk,
  type GuestHoldings,
  type GuestListRow,
  type GuestQuery,
  type GuestsDue,
  type GuestsKept,
  type GuestStanding,
  type OpenGuest,
  type ReservationRow,
  type StoryNote,
  type StoryReview,
  type StoryTalk,
} from "@pms/db";
import { watchBarredGuests } from "@pms/jobs";
import { namesCountry } from "@/lib/country-search";
import { container } from "./container";
import { forbidden, HttpProblem } from "./errors";
import { dayOfPage, portfolioToday } from "./portfolio-day";
import type { ActorCtx } from "./with-permission";

/**
 * What the pages about guests read and change (spec 08 §8.12). Persona: `property_manager`,
 * `reservations_agent`. A person is not one property's: whoever works with them has the whole
 * portfolio in scope.
 */

export const guestDesk = async (ctx: ActorCtx): Promise<GuestDesk> => ({
  tx: ctx.tx,
  orgId: ctx.orgId,
  crypto: (await container()).crypto,
});

export async function guestsOf(ctx: ActorCtx): Promise<DrizzleGuestRepository> {
  const { tx, orgId, crypto } = await guestDesk(ctx);
  return new DrizzleGuestRepository(tx, orgId, crypto);
}

/** The person a guest row belongs to; there is none for an id somebody made up. */
export async function personNamed(ctx: ActorCtx, id: string): Promise<string> {
  const person = await (await guestsOf(ctx)).personOf(id);
  if (!person) throw new HttpProblem(404, "not_found", "Guest not found");
  return person;
}

/** Whatever was said about a guest may raise an alert about a stay to come, or end one (GST-5). */
export async function alertAboutBarred(ctx: ActorCtx): Promise<void> {
  const { clock, crypto } = await container();
  await watchBarredGuests(ctx.tx, ctx.orgId, { clock, crypto });
}

/** The same for whoever wants to change something: nothing is left of somebody who was erased. */
export async function personOnFile(ctx: ActorCtx, id: string): Promise<string> {
  const person = await personNamed(ctx, id);
  if ((await (await guestsOf(ctx)).standing(person))?.erasedAt)
    throw new HttpProblem(409, "guest_erased", "The data of this guest was erased");
  return person;
}

/** Not to be hosted again, and why; said again it changes the reason (GST-5). Returns what stood. */
export async function barGuest(ctx: ActorCtx, id: string, why: string): Promise<BarredRow[]> {
  const person = await personOnFile(ctx, id);
  const guests = await guestsOf(ctx);
  const before = await guests.barredRows(person);
  const at = (await container()).clock.now().toString();
  await guests.bar(person, { why, by: ctx.userId, at });
  await alertAboutBarred(ctx);
  return before;
}

export async function welcomeGuest(ctx: ActorCtx, id: string): Promise<BarredRow[]> {
  const person = await personNamed(ctx, id);
  const guests = await guestsOf(ctx);
  const before = await guests.barredRows(person);
  await guests.welcomeBack(person);
  await alertAboutBarred(ctx);
  return before;
}

/** What the team should know the next time they come, whichever listing or channel it is. */
export async function noteAboutGuest(ctx: ActorCtx, id: string, body: string): Promise<string> {
  const subjectId = await personOnFile(ctx, id);
  return new DrizzleOperationsRepository(ctx.tx, ctx.orgId).addNote({
    subjectType: "guest",
    subjectId,
    body,
    authorId: ctx.userId,
    pinned: true,
  });
}

export interface GuestsView {
  today: string;
  rows: GuestListRow[];
  matching: number;
  counts: GuestCounts;
  /** Pairs of guests who may be one person. */
  doubles: number;
  can: { export: boolean; contact: boolean };
}

/** How far this person's search goes: a country by its name, and a part of a contact who may read it. */
export const searchReach = (ctx: ActorCtx, typed = "") => ({
  contacts: ctx.can("booking:read_pii"),
  country: namesCountry(typed, ctx.locale),
});

/** One page of the guests, on the portfolio's day. */
export async function guestsFound(ctx: ActorCtx, q: Omit<GuestQuery, "today">) {
  const today = await portfolioToday(ctx);
  const guests = await guestsOf(ctx);
  return { today, ...(await guests.list({ ...q, today, ...searchReach(ctx, q.q) })) };
}

export async function guestList(ctx: ActorCtx, q: Omit<GuestQuery, "today">): Promise<GuestsView> {
  return {
    ...(await guestsFound(ctx, q)),
    doubles: (await (await guestsOf(ctx)).pile()).length,
    can: { export: ctx.can("export:execute"), contact: ctx.can("booking:read_pii") },
  };
}

/** Two guests who may be one person, as the page shows them. */
export interface Double {
  one: GuestListRow;
  other: GuestListRow;
  by: Likeness;
}

export interface GuestDoublesView {
  today: string;
  doubles: Double[];
  can: { change: boolean };
}

export async function guestDoubles(ctx: ActorCtx): Promise<GuestDoublesView> {
  const guests = await guestsOf(ctx);
  const today = await portfolioToday(ctx);
  const pile = await guests.pile();
  const known = await byId(
    guests,
    pile.flatMap((p) => [p.one, p.other]),
    today,
  );
  return {
    today,
    doubles: pile.flatMap(({ one, other, by }) => {
      const [a, b] = [known.get(one), known.get(other)];
      return a && b ? [{ one: a, other: b, by }] : [];
    }),
    can: { change: ctx.can("booking:modify") },
  };
}

const byId = async (
  guests: DrizzleGuestRepository,
  persons: readonly string[],
  today: string,
): Promise<Map<string, GuestListRow>> =>
  new Map((await guests.of([...new Set(persons)], today)).map((g) => [g.id, g]));

/** A stay of a guest: the row of the reservation list, and what they asked for then. */
export type GuestStayLine = ReservationRow & { askedFor: string[] };

/** How to keep them away on a channel, by the stay that lets it happen. */
export type WayToBlock = BlockThere & { bookingId: string; reference: string };

export interface GuestView {
  today: string;
  zone: string;
  guest: GuestListRow;
  /** The day their data was erased, an ISO instant: only the stays are left. */
  erasedAt: string | null;
  barring: Barring | null;
  ways: WayToBlock[];
  stays: GuestStayLine[];
  notes: StoryNote[];
  /** Null when this person may not read them. */
  reviews: StoryReview[] | null;
  talks: StoryTalk[] | null;
  maybe: Array<{ guest: GuestListRow; by: Likeness }>;
  news: { agreedOn: string | null; refusedOn: string | null };
  /** For how long guests are kept here, and the day this one is forgotten by it. */
  kept: { guests: GuestsKept; until: string | null };
  can: Record<"change" | "note" | "contact" | "copy" | "erase" | "book", boolean>;
}

/** Everything about the person this guest row belongs to, whose id may be another one. */
export async function guestView(ctx: ActorCtx, id: string): Promise<GuestView> {
  const desk = await guestDesk(ctx);
  const guests = await guestsOf(ctx);
  const person = await personNamed(ctx, id);
  const { today, zone } = await dayOfPage(ctx, null);
  const alike = await guests.maybeSame(person);
  const known = await byId(guests, [person, ...alike.map((m) => m.other)], today);
  const stays = await staysOf(desk, await guests.rowsOfPerson(person), today);
  const story = new GuestStory(ctx.tx, person);
  return {
    today,
    zone,
    guest: known.get(person)!,
    erasedAt: (await guests.standing(person))!.erasedAt,
    barring: await guests.barring(person),
    ways: waysToBlock(
      stays.map((s) => ({ ...s, nobodyCame: nobodyCame(s.stayStates) })),
      today,
    ).map(({ stay, ...way }) => ({
      ...way,
      bookingId: stay.id,
      reference: stay.otaReservationCode ?? bookingReference(stay.id),
    })),
    stays,
    notes: await story.notes(),
    reviews: ctx.can("review:read") ? await story.reviews() : null,
    talks: ctx.can("message:read") ? await story.talks() : null,
    maybe: alike.flatMap(({ other, by }) => {
      const guest = known.get(other);
      return guest ? [{ guest, by }] : [];
    }),
    news: await guests.news(person),
    kept: await keptUntil(desk, person),
    can: {
      change: ctx.can("booking:modify"),
      note: ctx.can("note:create"),
      contact: ctx.can("booking:read_pii"),
      copy: ctx.can("booking:read_pii") && ctx.can("export:execute"),
      erase: ctx.can("guest:erase"),
      book: mayBookAgain(ctx),
    },
  };
}

const MOST_STAYS = 200;

async function staysOf(
  { tx, orgId, crypto }: GuestDesk,
  rows: readonly OpenGuest[],
  today: string,
): Promise<GuestStayLine[]> {
  const reservations = new DrizzleReservationRepository(tx, orgId, crypto);
  const { rows: stays } = await reservations.list(
    { guestIds: rows.map((g) => g.id), limit: MOST_STAYS },
    today,
  );
  const wishes = await reservations.wishesOf(stays.map((s) => s.id));
  return stays.map((s) => {
    const said = wishes.get(s.id);
    return { ...s, askedFor: [...(said?.booking ?? []), ...(said?.form ?? [])] };
  });
}

async function keptUntil(desk: GuestDesk, person: string): Promise<GuestView["kept"]> {
  const guests = await guestsKept(desk);
  const heard = typeof guests === "number" ? await lastHeardOn(desk, person) : null;
  return { guests, until: heard && typeof guests === "number" ? forgetOn(heard, guests) : null };
}

/** What whoever opens a reservation should know about its guest (spec 08 §8.12). */
export interface GuestHere extends GuestStanding {
  /** What the team wrote about them, whichever stay it was. */
  notes: StoryNote[];
  /** They only look like somebody who is not wanted back: that one and this one, side by side. */
  unsure: Double | null;
  can: { change: boolean };
}

export async function guestHere(ctx: ActorCtx, id: string): Promise<GuestHere | null> {
  const guests = await guestsOf(ctx);
  const standing = await guests.standing(id);
  if (!standing) return null;
  const { person, unwanted, erasedAt } = standing;
  const written = erasedAt ? [] : await new GuestStory(ctx.tx, person).notes();
  const both =
    unwanted && unwanted.by !== "guest"
      ? await byId(guests, [unwanted.person, person], await portfolioToday(ctx))
      : null;
  const [one, other] = [unwanted && both?.get(unwanted.person), both?.get(person)];
  return {
    ...standing,
    notes: written.filter((n) => n.guestId !== null),
    unsure: one && other && unwanted ? { one, other, by: unwanted.by } : null,
    can: { change: ctx.can("booking:modify") },
  };
}

/** One way to reach somebody; one a channel lent for a stay stops working after it. */
export interface ContactLine {
  value: string;
  lent: boolean;
}

export interface GuestContactLines {
  emails: ContactLine[];
  phones: ContactLine[];
}

/** Every address and number they booked with, their own before the borrowed ones, the latest first. */
export async function guestContact(ctx: ActorCtx, person: string): Promise<GuestContactLines> {
  const rows = (await (await guestsOf(ctx)).rowsOfPerson(person)).reverse();
  const lines = (
    of: (g: OpenGuest) => [string | null, boolean],
    key: (value: string) => string | null,
  ): ContactLine[] => {
    const seen = new Map<string, ContactLine>();
    for (const g of rows) {
      const [value, lent] = of(g);
      if (value && !seen.has(key(value) ?? value)) seen.set(key(value) ?? value, { value, lent });
    }
    return [...seen.values()].sort((a, b) => Number(a.lent) - Number(b.lent));
  };
  return {
    emails: lines((g) => [g.email, g.emailLent], mailbox),
    phones: lines((g) => [g.phone, g.phoneLent], phoneEnd),
  };
}

/** The guests something typed is about, the latest booking first. */
export async function searchGuests(
  ctx: ActorCtx,
  typed: string,
  limit = 6,
): Promise<{ today: string; rows: GuestListRow[] }> {
  const today = await portfolioToday(ctx);
  const q = typed.trim().slice(0, 100);
  if (!q) return { today, rows: [] };
  const contacts = ctx.can("booking:read_pii");
  return { today, rows: await (await guestsOf(ctx)).search(q, { today, limit, contacts }) };
}

/** A guest to book for once more. */
export interface ReturningGuest {
  guestId: string;
  name: string;
  surname: string;
  /** Only an address and a number of their own: one that a channel lent reaches nobody any more. */
  email: string | null;
  phone: string | null;
  language: string | null;
  /** What tells them apart: "2 stays · Arrives 30 Dec · Canada". */
  line: string;
  /** Why they are not wanted back, when they are not (GST-5). */
  barred: string | null;
}

/** The line that tells a guest apart from others, in the reader's language. */
export type GuestLine = (g: GuestListRow, today: string) => string;

export async function returningGuests(
  ctx: ActorCtx,
  typed: string,
  line: GuestLine,
): Promise<ReturningGuest[]> {
  const { today, rows } = await searchGuests(ctx, typed);
  return asReturning(ctx, rows, (g) => line(g, today));
}

/** Booking for somebody who was here before starts with how to reach them. */
export const mayBookAgain = (ctx: ActorCtx): boolean =>
  ctx.can("booking:create") && ctx.can("booking:read_pii");

/** The guest somebody came from to book for; null when that guest is not on file any more. */
export async function guestToBook(
  ctx: ActorCtx,
  id: string,
  line: GuestLine,
): Promise<ReturningGuest | null> {
  const guests = await guestsOf(ctx);
  const person = await guests.personOf(id);
  if (!person || (await guests.standing(person))?.erasedAt) return null;
  const today = await portfolioToday(ctx);
  const rows = await guests.of([person], today);
  const [guest] = await asReturning(ctx, rows, (g) => line(g, today));
  return guest ?? null;
}

async function asReturning(
  ctx: ActorCtx,
  rows: readonly GuestListRow[],
  line: (g: GuestListRow) => string,
): Promise<ReturningGuest[]> {
  const guests = await guestsOf(ctx);
  const contacts = await guests.contacts(rows.map((g) => g.id));
  return inTurn(
    rows.map((g) => async () => {
      const { name, surname, email, phone } = contacts.get(g.id)!;
      return {
        guestId: g.id,
        name,
        surname,
        email: g.hasEmail ? email : null,
        phone: g.hasPhone ? phone : null,
        language: g.language,
        line: line(g),
        barred: g.barred ? ((await guests.barring(g.id))?.why ?? null) : null,
      };
    }),
  );
}

/** Everything that is on file about a guest, for the guest who asks for it (GST-7). */
export interface GuestCopyView {
  person: string;
  name: string;
  /** When it was put together, and by whom. */
  madeAt: string;
  by: string;
  zone: string;
  copy: GuestCopy;
  /** Who else has their data because of us. */
  given: Pick<GuestHoldings, "channels" | "processors" | "statements">;
  kept: GuestView["kept"];
}

/** Null for a guest whose data was erased: there is nothing left to give. */
export async function copyFor(
  ctx: ActorCtx,
  id: string,
  { notes }: { notes: boolean },
): Promise<GuestCopyView | null> {
  if (!ctx.can("export:execute")) throw forbidden("export:execute", "role");
  const desk = await guestDesk(ctx);
  const person = await personNamed(ctx, id);
  const { today, zone } = await dayOfPage(ctx, null);
  const guests = await guestsOf(ctx);
  if ((await guests.standing(person))?.erasedAt) return null;
  const [guest] = await guests.of([person], today);
  const copy = (await guestCopy(desk, person))!;
  const [org] = await rawRows<{ name: string }>(
    ctx.tx,
    sql`select name from organization where id = ${ctx.orgId}`,
  );
  return {
    person,
    name: guest!.name,
    madeAt: (await container()).clock.now().toString(),
    by: org?.name ?? "",
    zone,
    copy: notes ? copy : withoutOurNotes(copy),
    given: await guestHoldings(desk, person, today),
    kept: await keptUntil(desk, person),
  };
}

/** For how long guests are kept here, and what each choice would do tonight (GST-6). */
export interface RetentionView {
  kept: GuestsKept;
  choices: Array<GuestsDue & { months: number }>;
  can: { change: boolean };
}

export async function retention(ctx: ActorCtx): Promise<RetentionView> {
  const desk = await guestDesk(ctx);
  const today = await portfolioToday(ctx);
  const due = await guestsDue(
    desk,
    KEEP_MONTHS.map((months) => forgottenUntil(today, months)),
  );
  return {
    kept: await guestsKept(desk),
    choices: KEEP_MONTHS.map((months, i) => ({ months, ...due[i]! })),
    can: { change: ctx.can("guest:erase") && ctx.can("org:update") },
  };
}

export async function setRetention(ctx: ActorCtx, kept: number | "never"): Promise<void> {
  if (!ctx.can("org:update")) throw forbidden("org:update", "role");
  await keepGuests(await guestDesk(ctx), kept);
}

/** What is on file about somebody whom the host is about to forget (GST-6). */
export interface ErasureView {
  guest: GuestListRow;
  erasedAt: string | null;
  holdings: GuestHoldings;
  possible: boolean;
  /** An export of the whole account that waits to be downloaded still holds them. */
  exportWaiting: boolean;
}

export async function erasure(ctx: ActorCtx, id: string): Promise<ErasureView> {
  const { clock } = await container();
  const desk = await guestDesk(ctx);
  const guests = await guestsOf(ctx);
  const person = await personNamed(ctx, id);
  const today = await portfolioToday(ctx);
  const [guest] = await guests.of([person], today);
  const holdings = await guestHoldings(desk, person, today);
  const exports = new DrizzlePlatformRepository(ctx.tx, ctx.orgId, desk.crypto);
  return {
    guest: guest!,
    erasedAt: (await guests.standing(person))!.erasedAt,
    holdings,
    possible: canForget(holdings.needed),
    exportWaiting: (await exports.exports(clock.now().toString())).some((e) => e.state === "ready"),
  };
}

/**
 * Nothing brings them back: neither the next sync nor an export that was made before (GST-6). Null,
 * and nothing is done, as long as they are still needed.
 */
export async function eraseGuest(ctx: ActorCtx, id: string): Promise<Forgotten | null> {
  const { clock } = await container();
  const desk = await guestDesk(ctx);
  const person = await personNamed(ctx, id);
  await holdGuests(desk, [person]);
  const { needed } = await guestHoldings(desk, person, await portfolioToday(ctx));
  if (!canForget(needed)) return null;
  const gone = await forgetGuests(desk, [person], clock.now().toString());
  await withdrawExports(desk);
  await alertAboutBarred(ctx);
  return gone;
}
