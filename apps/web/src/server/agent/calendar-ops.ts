import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { LocalDate } from "@pms/core";
import { doesText, problemText, sumsOf, withoutClosed, type SayLinks } from "@/lib/calendar-links";
import {
  askedCalendar,
  calendarLinksView,
  calendarListings,
  linkCalendar,
  previewCalendar,
  type CalendarLinkView,
  type CalendarPreview,
} from "../calendar-links";
import { HttpProblem } from "../errors";
import type { Later } from "../with-permission";
import { byProperty, id, op } from "./op";

/**
 * Calendars of sites that have no connection, for the host's assistant (spec 04 §4.7a, spec 06
 * §6.7a): what is linked and how it stands, and linking one, seen before it is saved as in the console.
 */

const say = async () =>
  (await getTranslations({ locale: "en", namespace: "calendarLinks" })) as unknown as SayLinks;

const STATUS: Record<CalendarLinkView["standing"], string> = {
  fine: "working",
  paused: "paused by the host",
  failing: "cannot be read",
  empty:
    "suddenly empty: the nights known before stay closed for an hour, or until the host opens them",
};

const linkRow = (l: CalendarLinkView, t: SayLinks) => ({
  id: l.id,
  propertyId: l.propertyId,
  roomTypeId: l.roomTypeId,
  listing: l.listing,
  site: l.name,
  status: STATUS[l.standing],
  ...(l.problem ? { problem: problemText(l.problem, l.name, t) } : {}),
  weLastReadTheirs: l.readAt,
  theyLastReadOurs: l.fetchedAt,
  ourAddress: l.address,
  staysAhead: l.ahead.stays,
  closedAhead: l.ahead.closed,
  doubleBooked: l.doubleBooked,
  ...(l.sells ? {} : { hostsOwnCalendar: true as const }),
  ...(l.connected ? { alsoConnectedAsChannel: true as const } : {}),
});

export const listCalendarLinks = op({
  name: "list_calendar_links",
  title: "List linked calendars",
  description:
    "The iCal calendars of sites that have no connection: what is linked to which listing, whether it can be read, how many guests and closed ranges are ahead in it, and how many of those guests are booked twice (list_double_bookings says who). A link has two directions. weLastReadTheirs is when their bookings last closed nights here. theyLastReadOurs is when that site last read ourAddress: null means the host still has to paste ourAddress there, and until then guests can book nights there that are taken here (a calendar of the host's own, hostsOwnCalendar, needs none). alsoConnectedAsChannel means the site brings its bookings through a real connection already, so the link adds nothing. listings are those a calendar can be linked to. The host pauses, changes or removes a link on its page under Channels > Linked calendars.",
  permission: "channel:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({ propertyId: id.optional().describe("Only this property") }),
  rest: { method: "GET", path: "/api/v1/channels/calendars" },
  run: async (ctx, i) => {
    const t = await say();
    const only = i.propertyId ? { propertyId: i.propertyId } : {};
    const { links, everyMinutes } = await calendarLinksView(ctx, only);
    const listings = await calendarListings(ctx);
    return {
      everyMinutes,
      links: links.map((l) => linkRow(l, t)),
      listings: listings
        .filter((l) => !i.propertyId || l.propertyId === i.propertyId)
        .map(({ propertyId, roomTypeId, title }) => ({ propertyId, roomTypeId, listing: title })),
    };
  },
});

/** How many ranges of nights an answer names; the counts stand for all of them. */
const MOST = 40;

const wouldDo = (p: CalendarPreview, takeClosed: boolean, t: SayLinks) => {
  const nights = takeClosed ? p.nights : withoutClosed(p.nights);
  const { rooms, listing, connected } = p.link;
  return {
    saved: false as const,
    listing,
    site: p.name,
    inShort: sumsOf(nights, p.gone).map((s) => t(`form.sums.${s.key}`, { n: s.n, rooms })),
    nights: nights.slice(0, MOST).map((n) => ({
      firstNight: n.from,
      lastNight: LocalDate.parse(n.to).minusDays(1).toString(),
      there: n.summary || t(`nights.kind.${n.kind}`),
      here: doesText(n, rooms, t, "en"),
    })),
    ...(connected ? { alsoConnectedAsChannel: true as const } : {}),
    note: "Nothing was saved. Call again with confirm true when the host agrees.",
  };
};

export const addCalendarLink = op({
  name: "add_calendar_link",
  title: "Link a calendar",
  description:
    "Link the iCal calendar of a site that has no connection (a local agency, a small booking site, the host's own Google Calendar) to a listing. First call it without confirm: it reads the calendar and changes nothing, and says which nights would close here and which guests would be booked twice. After the host agrees, call it again with confirm true: from then on nights booked there are closed here on every channel, and the calendar is read again every ten minutes. The answer has ourAddress, which the host pastes on that site so that nights booked here close there. Do not link a site that is connected as a channel already.",
  permission: "channel:create",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "room_type", id: i.roomTypeId ?? "new" }),
  // whoever has the address can read the stays
  redact: ["address"],
  schema: z.object({
    propertyId: id.describe("Property id, from the listings of list_calendar_links"),
    roomTypeId: id
      .optional()
      .describe("Which listing of the property; not needed when it has only one"),
    address: z
      .string()
      .min(1)
      .max(4_000)
      .describe("The calendar's address, which ends in .ics on most sites"),
    name: z
      .string()
      .max(80)
      .optional()
      .describe("What the host calls it; the site's name if absent"),
    takeClosed: z
      .boolean()
      .default(true)
      .describe("Also close nights the host closed there without a guest"),
    confirm: z.boolean().default(false).describe("false: only say what it would do. true: link it"),
  }),
  looks: (i) => !i.confirm,
  rest: { method: "POST", path: "/api/v1/channels/calendars" },
  run: async (ctx, i) => {
    const own = (await calendarListings(ctx)).filter((l) => l.propertyId === i.propertyId);
    const at = i.roomTypeId ? own.filter((l) => l.roomTypeId === i.roomTypeId) : own;
    if (at.length !== 1)
      throw new HttpProblem(
        422,
        "which_listing",
        i.roomTypeId || own.length === 0
          ? "No such listing at this property"
          : "This property has several listings: pass the roomTypeId of one",
        own.map((l) => `${l.title} (${l.roomTypeId})`).join(", "),
      );
    const { propertyId, address, takeClosed } = i;
    const asked = await askedCalendar(ctx, {
      propertyId,
      roomTypeId: at[0]!.roomTypeId,
      address,
    });
    const answer: Later<
      ReturnType<typeof wouldDo> | { saved: true; link: ReturnType<typeof linkRow>; note: string }
    > = async (after) => {
      const t = await say();
      const r = i.confirm
        ? await linkCalendar(asked, after, { name: i.name ?? "", takeClosed })
        : await previewCalendar(asked, after);
      if (!r.ok) throw new HttpProblem(422, r.problem, problemText(r.problem, r.site, t));
      if ("preview" in r) return wouldDo(r.preview, takeClosed, t);
      const { links } = await after.write((tx) =>
        calendarLinksView({ tx, orgId: after.orgId, can: ctx.can }, { propertyId }),
      );
      const link = links.find((l) => l.id === r.id)!;
      return {
        saved: true,
        link: linkRow(link, t),
        note: link.sells
          ? "Its nights are closed here from now on. Now the host pastes ourAddress on that site, where it asks for a calendar to import: without it, nights booked here can still be sold there."
          : "Its nights are closed here from now on.",
      };
    };
    return answer;
  },
});

export const CALENDAR_OPS = [listCalendarLinks, addCalendarLink] as const;
