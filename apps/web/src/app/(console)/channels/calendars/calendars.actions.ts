"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  askedCalendar,
  calendarLinkPage,
  calendarLinksView,
  calendarListings,
  calendarToCheck,
  changeLink,
  checkCalendar,
  linkCalendar,
  previewCalendar,
  removeLink,
  settleEntry,
  type AskedCalendar,
  type CalendarLinkPage,
  type CalendarLinksView,
  type CalendarLinkView,
  type CalendarListing,
  type CalendarToCheck,
  type LinkAnswer,
  type PreviewAnswer,
} from "@/server/calendar-links";
import { notFound } from "@/server/errors";
import { goTo, withPermission } from "@/server/with-permission";

/** Calendars of sites without a connection (spec 06 §6.7a, persona: the owner-operator). */

const id = z.string().uuid();
const atProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};
/** The nights, the bars on the calendar and the double bookings on Today all move with a reading. */
const calendarsChanged = () => revalidatePath("/", "layout");

export const loadCalendarLinks = withPermission<[], CalendarLinksView>(
  "channel:read",
  { scope: "organization", audit: false },
  (ctx) => calendarLinksView(ctx),
);

export const loadCalendarLink = withPermission<[string], CalendarLinkPage>(
  "channel:read",
  { scope: "organization", audit: false },
  async (ctx, linkId) => {
    const page = await calendarLinkPage(ctx, linkId);
    if (!page) throw notFound();
    return page;
  },
);

/** What the form for a new link offers, and the link whose address changes. */
export const loadLinkForm = withPermission<
  [string | null],
  { listings: CalendarListing[]; link: CalendarLinkView | null }
>("channel:create", { scope: "organization", audit: false }, async (ctx, linkId) => ({
  listings: await calendarListings(ctx),
  link: linkId === null ? null : ((await calendarLinkPage(ctx, linkId))?.link ?? null),
}));

const wanted = z.object({
  propertyId: id,
  roomTypeId: id,
  address: z.string().max(4_000),
  linkId: id.optional(),
});

/** Reads what somebody pasted and says what linking it would do. Saves nothing. */
export const previewCalendarAction = withPermission.outside<
  [z.infer<typeof wanted>],
  AskedCalendar,
  PreviewAnswer
>(
  "channel:create",
  { ...atProperty, schema: wanted, audit: false, kick: false },
  askedCalendar,
  previewCalendar,
);

const toLink = wanted.extend({ name: z.string().max(80), takeClosed: z.boolean() });
export const linkCalendarAction = withPermission.outside<
  [z.infer<typeof toLink>],
  AskedCalendar,
  LinkAnswer
>(
  "channel:create",
  {
    ...atProperty,
    schema: toLink,
    subject: (i) => ({ kind: "room_type", id: i.roomTypeId }),
    // whoever has the address can read the stays
    redact: ["address"],
  },
  askedCalendar,
  async (asked, after, i) => {
    const r = await linkCalendar(asked, after, i);
    if (r.ok) calendarsChanged();
    return r;
  },
);

const linkOf = (fd: FormData) => ({
  linkId: String(fd.get("linkId") ?? ""),
  propertyId: String(fd.get("propertyId") ?? ""),
});
const ofLink = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: linkOf(fd).propertyId }),
  subject: (fd: FormData) => ({ kind: "calendar_link", id: linkOf(fd).linkId }),
};

/** "Check now": what the clock does every ten minutes, for somebody who is waiting. */
export const checkCalendarAction = withPermission.outside<[FormData], CalendarToCheck, void>(
  "channel:update_settings",
  { ...ofLink, audit: false },
  (ctx, fd) => calendarToCheck(ctx, linkOf(fd)),
  async (link, after) => {
    await checkCalendar(link, after, { believeEmpty: false });
    calendarsChanged();
  },
);

/** "That’s right, open the nights", said about a calendar that is suddenly empty (LINK-3). */
export const openNightsAction = withPermission.outside<[FormData], CalendarToCheck, void>(
  "channel:update_settings",
  ofLink,
  (ctx, fd) => calendarToCheck(ctx, linkOf(fd)),
  async (link, after) => {
    await checkCalendar(link, after, { believeEmpty: true });
    calendarsChanged();
  },
);

export interface LinkSaved {
  saved?: true;
}
export const saveLinkAction = withPermission<[LinkSaved, FormData], LinkSaved>(
  "channel:update_settings",
  {
    scope: "property",
    resolveScope: (_p, fd) => ofLink.resolveScope(fd),
    subject: (_p, fd) => ofLink.subject(fd),
    auditInput: (_p, fd) => fd,
  },
  async (ctx, _prev, fd) => {
    await changeLink(ctx, linkOf(fd), {
      name: String(fd.get("name") ?? "").slice(0, 80),
      takeClosed: fd.get("takeClosed") === "on",
    });
    calendarsChanged();
    return { saved: true };
  },
);

export const pauseLinkAction = withPermission<[FormData], void>(
  "channel:update_settings",
  ofLink,
  async (ctx, fd) => {
    await changeLink(ctx, linkOf(fd), { paused: fd.get("paused") === "yes" });
    calendarsChanged();
  },
);

export const removeLinkAction = withPermission<[FormData], void>(
  "channel:delete",
  ofLink,
  async (ctx, fd) => {
    await removeLink(ctx, linkOf(fd));
    calendarsChanged();
    return goTo("/channels/calendars");
  },
);

/** "Same guest as Ana", and taking that back: without a stay it is nobody's we have (LINK-4). */
export const sameGuestAction = withPermission<[FormData], void>(
  "booking:modify",
  ofLink,
  async (ctx, fd) => {
    await settleEntry(ctx, {
      ...linkOf(fd),
      entryId: String(fd.get("entryId") ?? ""),
      bookingId: String(fd.get("bookingId") ?? "") || null,
    });
    calendarsChanged();
  },
);
