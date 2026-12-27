import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { problemText, type SayLinks } from "../../components/calendar-link-text";
import {
  calendarLinksView,
  calendarListings,
  linkCalendar,
  type CalendarLinkView,
} from "../calendar-links";
import {
  combinedListingsView,
  previewCombined,
  saveCombined,
  type CombinedPreview,
} from "../combined-listings";
import { doubleBookingsView, type DoubleParty } from "../double-bookings";
import { HttpProblem } from "../errors";
import { op } from "./op";

/**
 * Nothing sold twice, for the host's assistant (spec 04 §4.7a): the calendars of sites without
 * a connection (spec 06 §6.7a), listings that are the same rooms (spec 06 §6.7b) and double
 * bookings (spec 08 §8.11a). The assistant reads the same facts as the console, and a change
 * says what it did to the calendar.
 */

const byProperty = (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId });

// ---- calendars of other sites -------------------------------------------------------------

const STATUS: Record<CalendarLinkView["standing"], string> = {
  fine: "working",
  paused: "paused",
  failing: "cannot be read",
  empty: "suddenly empty: the last known nights stay closed until somebody confirms",
};

const linkRow = (l: CalendarLinkView, problem: string | null) => ({
  id: l.id,
  propertyId: l.propertyId,
  roomTypeId: l.roomTypeId,
  listing: l.listing,
  site: l.name,
  status: STATUS[l.standing],
  ...(problem ? { problem } : {}),
  weLastReadTheirs: l.readAt,
  theyLastReadOurs: l.fetchedAt,
  staysAhead: l.ahead.stays,
  closedAhead: l.ahead.closed,
  doubleBooked: l.ahead.clashes,
  ourAddress: l.address,
  ...(l.connected ? { alsoConnectedAsChannel: true } : {}),
});

export const listCalendarLinks = op({
  name: "list_calendar_links",
  title: "List calendar links",
  description:
    "The iCal calendars of booking sites that have no connection: what is linked to which listing, whether it can be read, and how many guests it brought. A link has two directions. weLastReadTheirs is when their bookings last closed nights here; theyLastReadOurs is when that site last read ourAddress, null means the host still has to paste ourAddress on that site, and until then guests can book nights there that are taken here. alsoConnectedAsChannel means the site brings its bookings through a real connection already, so the link adds nothing. Listings that can be linked are in listings.",
  permission: "channel:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: z.string().uuid().optional().describe("Only this property"),
  }),
  rest: { method: "GET", path: "/api/v1/channels/calendars" },
  run: async (ctx, i) => {
    const view = await calendarLinksView(ctx, i.propertyId ? { propertyId: i.propertyId } : {});
    const say = (await getTranslations({
      locale: "en",
      namespace: "calendarLinks",
    })) as unknown as SayLinks;
    return {
      everyMinutes: view.everyMinutes,
      links: view.links.map((l) =>
        linkRow(l, l.problem ? problemText(l.problem, l.name, say) : null),
      ),
      listings: view.listings.map((l) => ({
        propertyId: l.propertyId,
        roomTypeId: l.roomTypeId,
        listing: l.title,
      })),
    };
  },
});

export const addCalendarLink = op({
  name: "add_calendar_link",
  title: "Link a calendar",
  description:
    "Link the iCal calendar of a booking site that has no connection (Vrbo, Google Calendar, a local agency) to a listing. The address is read at once: guests booked there close their nights here on every channel, and it is read again every ten minutes. The answer says what came in, whether anybody is booked twice, and ourAddress, which the host has to paste on that site so that it hears about bookings from here. Never link a site that is connected as a channel already.",
  permission: "channel:create",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  redact: ["address"],
  schema: z.object({
    propertyId: z.string().uuid().describe("Property id from list_calendar_links"),
    roomTypeId: z
      .string()
      .uuid()
      .optional()
      .describe("Listing id from list_calendar_links; not needed when the property has only one"),
    address: z
      .string()
      .min(8)
      .max(2_000)
      .describe("The calendar's address, ending in .ics on most sites"),
    name: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("What the host calls it, such as the site's name"),
    takeClosed: z
      .boolean()
      .default(true)
      .describe("Also close nights that the host closed there, not only those of guests"),
  }),
  rest: { method: "POST", path: "/api/v1/channels/calendars", status: 201 },
  run: async (ctx, i) => {
    const own = (await calendarListings(ctx)).filter((l) => l.propertyId === i.propertyId);
    const at = i.roomTypeId ? own.find((l) => l.roomTypeId === i.roomTypeId) : own[0];
    if (!at || (!i.roomTypeId && own.length > 1))
      throw new HttpProblem(
        422,
        "which_listing",
        own.length > 1
          ? "This property has several listings: pass the roomTypeId of one"
          : "This property has no such listing",
      );
    const r = await linkCalendar(ctx, {
      propertyId: i.propertyId,
      roomTypeId: at.roomTypeId,
      address: i.address,
      name: i.name ?? "",
      takeClosed: i.takeClosed,
    });
    if (!r.ok) {
      const say = (await getTranslations({
        locale: "en",
        namespace: "calendarLinks",
      })) as unknown as SayLinks;
      throw new HttpProblem(422, r.problem, problemText(r.problem, r.site, say));
    }
    const link = (await calendarLinksView(ctx)).links.find((l) => l.id === r.id)!;
    return {
      ...linkRow(link, null),
      note: "Now paste ourAddress on the other site, where it asks for a calendar to import.",
    };
  },
});

// ---- listings that are the same rooms ----------------------------------------------------

const changes = (p: CombinedPreview) => ({
  closes: p.changes
    .filter((c) => c.closes.length > 0)
    .map((c) => ({ listing: c.title, nights: c.closes })),
  opens: p.changes
    .filter((c) => c.opens.length > 0)
    .map((c) => ({ listing: c.title, nights: c.opens })),
  doubleBookings: p.clashes,
});

export const listCombinedListings = op({
  name: "list_combined_listings",
  title: "List combined listings",
  description:
    "Listings that are the same rooms sold in more than one way, such as a house that is rented whole and by the floor. A stay in the whole closes its parts and a stay in any part closes the whole. listings are all listings there are, with their ids.",
  permission: "room_type:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/properties/combined" },
  run: async (ctx) => {
    const view = await combinedListingsView(ctx);
    return {
      combined: view.combined.map((c) => ({
        listingId: c.whole.id,
        listing: c.whole.title,
        parts: c.parts.map((p) => ({
          listingId: p.id,
          listing: p.title,
          rooms: p.needs,
          ofRooms: p.rooms,
        })),
      })),
      listings: view.listings.map((l) => ({
        listingId: l.id,
        propertyId: l.propertyId,
        listing: l.title,
        address: l.address,
        sleeps: l.sleeps,
        rooms: l.rooms,
      })),
    };
  },
});

export const setCombinedListing = op({
  name: "set_combined_listing",
  title: "Combine listings",
  description:
    "Say which listings a whole place is made of, so that the same beds are never sold twice. parts replaces what was there; an empty list sells every listing on its own again. Call it with previewOnly first and tell the host which nights would close and which stays already want the same beds; nothing is saved then. Prices are not touched.",
  permission: "room_type:update",
  scope: "organization",
  write: true,
  orgWide: true,
  subject: (i) => ({ kind: "room_type", id: i.listingId }),
  schema: z.object({
    listingId: z
      .string()
      .uuid()
      .describe("The whole place: a listingId from list_combined_listings"),
    parts: z
      .array(
        z.object({
          listingId: z.string().uuid(),
          rooms: z
            .number()
            .int()
            .min(1)
            .max(999)
            .default(1)
            .describe("How many rooms of this listing one stay in the whole place takes"),
        }),
      )
      .max(100)
      .describe("Every listing a guest of the whole place has for themselves"),
    previewOnly: z.boolean().default(false).describe("Only say what would change"),
  }),
  rest: { method: "PUT", path: "/api/v1/properties/combined" },
  run: async (ctx, i) => {
    const wanted = {
      wholeId: i.listingId,
      parts: i.parts.map((p) => ({ partId: p.listingId, needs: p.rooms })),
    };
    const preview = await previewCombined(ctx, wanted);
    if (preview.problem !== null && preview.problem !== "nothing") {
      const t = await getTranslations({ locale: "en", namespace: "combined.problems" });
      throw new HttpProblem(422, `combine_${preview.problem}`, t(preview.problem));
    }
    if (!i.previewOnly) await saveCombined(ctx, wanted);
    return { saved: !i.previewOnly, ...changes(preview) };
  },
});

// ---- double bookings ---------------------------------------------------------------------

const partyRow = (p: DoubleParty) => ({
  kind:
    p.kind === "booking" ? "reservation" : p.kind === "calendar" ? "other site" : "closed nights",
  ...(p.booking
    ? {
        reservationId: p.booking.id,
        guest: p.booking.guest,
        bookedOn: p.booking.otaName,
        paidMinor: p.booking.paidMinor,
        currency: p.booking.currency,
      }
    : p.calendar
      ? { bookedOn: p.calendar.name, says: p.calendar.summary }
      : { reason: p.closed?.reason }),
  listing: p.listing,
  arrival: p.from,
  departure: p.to,
  since: p.at,
  cameLast: p.last,
});

export const listDoubleBookings = op({
  name: "list_double_bookings",
  title: "List double bookings",
  description:
    "Stays that want the same bed right now, however they were booked, and the host's other homes that are free for whoever came last. Usually empty. When it is not, tell the host at once: who is booked, who came last, and where they could sleep. Do not write to a guest about it unless the host asked for it, and never promise a home before it is kept free.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/reservations/double-bookings" },
  run: async (ctx) => {
    const view = await doubleBookingsView(ctx);
    return {
      doubleBookings: view.cases.map((c) => ({
        listing: c.title,
        propertyId: c.propertyId,
        from: c.from,
        to: c.to,
        roomsMissing: c.missing,
        leftAsItIs: c.left,
        stays: c.parties.map(partyRow),
        freeInstead: c.ways.flatMap((w) =>
          w.places.map((x) => ({
            listing: x.title,
            propertyId: x.propertyId,
            roomTypeId: x.roomTypeId,
            city: x.city,
            sleeps: x.sleeps,
            priceMinor: x.priceMinor,
            currency: x.currency,
          })),
        ),
        keptFree: c.ways.flatMap((w) =>
          w.kept.map((k) => ({ listing: k.title, from: k.from, to: k.to })),
        ),
      })),
    };
  },
});
