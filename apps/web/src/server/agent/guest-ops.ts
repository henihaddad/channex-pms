import { z } from "zod";
import { withoutEnding } from "@pms/core";
import {
  DrizzleOperationsRepository,
  GUEST_ORDERS,
  GUEST_PILLS,
  saveArrivalHour,
  type GuestListRow,
} from "@pms/db";
import { given } from "@/api/given";
import { channelLabel } from "@/lib/format";
import { assertInProperty } from "../booking-scope";
import { container } from "../container";
import { badRequest } from "../errors";
import {
  barGuest,
  guestContact,
  guestHere,
  guestsFound,
  guestView,
  noteAboutGuest,
  personNamed,
  welcomeGuest,
  type GuestView,
} from "../guests";
import type { ActorCtx } from "../with-permission";
import { byProperty, hour, id, op } from "./op";

/**
 * What a guest said, for the people who prepare for them (spec 04 §4.7a, spec 05 BK-12, spec 08
 * OPS-19): when they are expected, and what the cleaners have to know.
 */

const reservation = {
  propertyId: id.describe("The property the reservation is in"),
  reservationId: id,
};
const about = (kind: string) => (i: { reservationId: string }) => ({ kind, id: i.reservationId });

export const setArrivalTime = op({
  name: "set_arrival_time",
  title: "Note when a guest arrives",
  description:
    "Note the time a guest is expected on the day of arrival, as they told the host. The check-in board, the arrivals report and the cleaners show it. It agrees nothing: an early check-in is agreed with agree_hours. A later word from the guest or the channel replaces it. Send null when nobody knows any more.",
  permission: "note:create",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: about("arrival_hour"),
  schema: z.object({
    ...reservation,
    expectedAt: hour.nullable().describe("HH:MM on the property's clock, or null"),
  }),
  rest: { method: "PUT", path: "/api/v1/reservations/{id}/arrival-time", idKey: "reservationId" },
  run: async (ctx, i) => {
    await assertInProperty(ctx, i.reservationId, i.propertyId);
    await saveArrivalHour(ctx.tx, i.reservationId, i.expectedAt);
    return { reservationId: i.reservationId, expectedAt: i.expectedAt };
  },
});

export const tellCleaners = op({
  name: "tell_cleaners",
  title: "Tell the cleaners something about a stay",
  description:
    "Leave a note the cleaners see on their task before these guests arrive and after they leave, for example that a cot is needed. Write only what the cleaner has to know, never a phone number or an e-mail address. The guest does not see it.",
  permission: "note:create",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: about("booking"),
  redact: ["text"],
  schema: z.object({ ...reservation, text: z.string().trim().min(1).max(2000) }),
  rest: {
    method: "POST",
    path: "/api/v1/reservations/{id}/cleaner-notes",
    idKey: "reservationId",
    status: 201,
  },
  run: async (ctx, i) => {
    await assertInProperty(ctx, i.reservationId, i.propertyId);
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).addNote({
      subjectType: "booking",
      subjectId: i.reservationId,
      body: i.text,
      authorId: ctx.userId,
      readers: "cleaners",
    });
    return { reservationId: i.reservationId, status: "told" };
  },
});

/**
 * The people who booked, for the host's assistant and for other programs (spec 08 §8.12): one guest
 * whatever channel each stay came through, what the team wrote about them, and who is not to be
 * hosted again. What is typed about a guest stays out of the activity log. Saying that two guests
 * are one person, and erasing somebody's data, are done by a person on the page at `link`: no key
 * may erase (spec 02 §2.8).
 */
const guestId = id.describe("The guest's id, from find_guests or guest.id of a reservation");
const aboutGuest = (i: { guestId: string }) => ({ kind: "guest", id: i.guestId });

const short = ({ figures: f, ...g }: GuestListRow) => ({
  id: g.id,
  name: g.name,
  country: g.country,
  language: g.language,
  // cancelled stays and no-shows are not in here, stays to come are
  stays: f.stays,
  staysToCome: f.toCome,
  nights: f.nights,
  cancelled: f.cancelled,
  noShows: f.noShows,
  worth: f.value,
  bookedVia: f.channels.map((c) => channelLabel(c)),
  firstArrival: f.first,
  lastLeft: f.left,
  nextArrival: f.next,
  hereNow: f.here,
  properties: g.properties,
  latestReservationId: g.bookingId,
  latestRating: g.rating,
  note: g.note,
  doNotHostAgain: g.barred,
  wantsNews: g.news,
});

export const findGuests = op({
  name: "find_guests",
  title: "Find guests",
  description:
    "The people who booked, whoever booked last first. One guest is one person, also when they booked once on Airbnb and then directly: stays, nights and worth cover all of it. Search with q, or show only some: returning (came back at least once), news (agreed to offers by e-mail), noted (the team wrote something about them), barred (the host does not want to host them again). worth has one amount per currency, integers in minor units: never add up two currencies. latestRating is what they gave in their latest review, out of ten. The name is empty for a guest whose data was erased.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    q: z
      .string()
      .max(100)
      .optional()
      .describe(
        "A name or the start of one, an e-mail address, a phone number, a country or a booking code",
      ),
    show: z.enum(GUEST_PILLS).default("all").describe("Only some of them"),
    sort: z
      .enum(GUEST_ORDERS)
      .default("latest")
      .describe("latest: who booked last; stays, nights: who has the most"),
    limit: given(z.number().int().min(1).max(100)).default(25),
    offset: given(z.number().int().min(0)).default(0),
  }),
  rest: { method: "GET", path: "/api/v1/guests" },
  run: async (ctx, { q, show, sort, limit, offset }) => {
    const found = await guestsFound(ctx, { q, pill: show, order: sort, limit, offset });
    return { today: found.today, total: found.matching, guests: found.rows.map((g) => short(g)) };
  },
});

/** Why somebody is not wanted back, and how the channels keep them away. */
const barring = (v: GuestView) =>
  v.barring && {
    since: v.barring.since,
    by: v.barring.saidBy,
    why: v.barring.why,
    // our own page refuses them by itself; a channel only when a person asks for it there
    canBeBlockedOn: v.ways.map((w) => ({
      reservationId: w.bookingId,
      code: w.reference,
      ...(w.channel === "airbnb"
        ? { channel: "Airbnb", how: "Open their Airbnb profile and choose Block" }
        : {
            channel: "Booking.com",
            how: "In the extranet, open the reservation, report guest misconduct and block the guest",
            firstDay: w.from,
            lastDay: w.until,
            possibleNow: w.open,
          }),
    })),
  };

const stay = (s: GuestView["stays"][number]) => ({
  reservationId: s.id,
  code: s.otaReservationCode,
  propertyId: s.propertyId,
  property: s.propertyTitle,
  channel: s.otaName,
  status: s.status,
  arrival: s.arrivalDate,
  departure: s.departureDate,
  currency: s.currency,
  totalMinor: s.stayTotalMinor,
  askedFor: s.askedFor,
});

export const getGuest = op({
  name: "get_guest",
  title: "Read a guest",
  description:
    "Everything the team knows about one guest: every stay on every channel with what they asked for then, the notes about them, the reviews they wrote (out of ten), their conversations (open one with read_conversation), whether they agreed to offers by e-mail, whether the host does not want them back and why, and who else on file may be the same person (a person confirms that on the page at link). Read it before answering somebody who has been here before. erasedAt is set when their data was erased: only the stays are left. How to reach them is in get_guest_contact.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({ guestId }),
  rest: { method: "GET", path: "/api/v1/guests/{id}", idKey: "guestId" },
  run: async (ctx, i) => {
    const v = await guestView(ctx, i.guestId);
    const base = withoutEnding((await container()).config.NEXT_PUBLIC_APP_URL, "/");
    return {
      today: v.today,
      ...short(v.guest),
      erasedAt: v.erasedAt,
      doNotHostAgain: barring(v),
      notes: v.notes.map((n) => ({
        at: n.at,
        by: n.author,
        text: n.text,
        reservationId: n.stay?.bookingId ?? null,
      })),
      allStays: v.stays.map((s) => stay(s)),
      reviews: v.reviews?.map((r) => ({
        at: r.at,
        channel: channelLabel(r.ota),
        rating: r.rating,
        text: r.text,
        answer: r.answer,
        reservationId: r.stay?.bookingId ?? null,
      })),
      conversations: v.talks?.map((c) => ({
        conversationId: c.threadId,
        channel: channelLabel(c.provider),
        property: c.propertyTitle,
        lastMessageAt: c.lastAt,
        open: c.open,
        unread: c.unread,
      })),
      agreedToNewsOn: v.news.agreedOn,
      refusedNewsOn: v.news.refusedOn,
      mayBeTheSameAs: v.maybe.map((m) => ({ id: m.guest.id, name: m.guest.name, sameBy: m.by })),
      // the day the host's own rule forgets them, when there is one
      keptUntil: v.kept.until,
      link: `${base}/reservations/guests/${v.guest.id}`,
    };
  },
});

export const getGuestContact = op({
  name: "get_guest_contact",
  title: "Read how to reach a guest",
  description:
    "The e-mail addresses and phone numbers of one guest. Every reading is recorded in the host's activity log, so ask only when the host needs them; to write to a guest use start_conversation or send_message instead. lentByChannel: the channel lent it for one stay and it stops working afterwards.",
  permission: "booking:read_pii",
  scope: "organization",
  write: false,
  subject: aboutGuest,
  schema: z.object({ guestId }),
  rest: { method: "GET", path: "/api/v1/guests/{id}/contact", idKey: "guestId" },
  run: async (ctx, i) => {
    const person = await personNamed(ctx, i.guestId);
    const { emails, phones } = await guestContact(ctx, person);
    const told = (l: { value: string; lent: boolean }) => ({
      value: l.value,
      lentByChannel: l.lent,
    });
    return { guestId: person, emails: emails.map(told), phones: phones.map(told) };
  },
});

export const addGuestNote = op({
  name: "add_guest_note",
  title: "Write a note about a guest",
  description:
    "Write down what the team should know about this guest at every later stay, for example that they are allergic to feathers. It shows on each of their reservations and beside their conversations; the guest does not see it. For one stay only, use tell_cleaners. Write it so that the guest could read it: they may ask for everything that is on file about them.",
  permission: "note:create",
  scope: "organization",
  write: true,
  orgWide: true,
  subject: aboutGuest,
  redact: ["text"],
  schema: z.object({ guestId, text: z.string().trim().min(1).max(2000) }),
  rest: { method: "POST", path: "/api/v1/guests/{id}/notes", idKey: "guestId", status: 201 },
  run: async (ctx, i) => {
    await noteAboutGuest(ctx, i.guestId, i.text);
    return { guestId: await personNamed(ctx, i.guestId), status: "written" };
  },
});

export const setDoNotHostAgain = op({
  name: "set_do_not_host_again",
  title: "Mark a guest as not wanted back",
  description:
    "Mark a guest the host does not want to host again, or take that back. Only when the host said so, with the reason in their words. From then on the host's own booking page refuses this guest, the host is alerted when they book through a channel, and whoever opens their reservation reads why. It cancels nothing: staysToCome are still on. canBeBlockedOn says how the channels keep them away, which a person does there.",
  permission: "booking:modify",
  scope: "organization",
  write: true,
  orgWide: true,
  subject: (i) => ({ kind: "guest_welcome", id: i.guestId }),
  redact: ["why"],
  schema: z.object({
    guestId,
    doNotHostAgain: z.boolean().describe("false takes it back, and forgets the reason"),
    why: z.string().trim().max(1000).optional().describe("What happened; needed to mark them"),
  }),
  rest: { method: "PUT", path: "/api/v1/guests/{id}/do-not-host-again", idKey: "guestId" },
  run: async (ctx, i) => {
    if (i.doNotHostAgain && !i.why) throw badRequest("why is needed: what happened, in one line");
    if (i.why && i.doNotHostAgain) await barGuest(ctx, i.guestId, i.why);
    else await welcomeGuest(ctx, i.guestId);
    const v = await guestView(ctx, i.guestId);
    return {
      guestId: v.guest.id,
      doNotHostAgain: barring(v),
      staysToCome: v.stays
        .filter((s) => s.status !== "cancelled" && s.arrivalDate > v.today)
        .map((s) => stay(s)),
    };
  },
});

/** Who a reservation's guest is, beside the stay itself. */
export async function guestFor(ctx: ActorCtx, guestRowId: string | null) {
  const here = guestRowId ? await guestHere(ctx, guestRowId) : null;
  return (
    here && {
      id: here.person,
      notes: here.notes.map((n) => n.text),
      // sameBy "guest": it is them. Anything else: they only look like somebody who is not wanted
      doNotHostAgain: here.unwanted && {
        why: here.unwanted.why,
        since: here.unwanted.since,
        guestId: here.unwanted.person,
        sameBy: here.unwanted.by,
      },
    }
  );
}

export const GUEST_OPS = [
  setArrivalTime,
  tellCleaners,
  findGuests,
  getGuest,
  getGuestContact,
  addGuestNote,
  setDoNotHostAgain,
] as const;
