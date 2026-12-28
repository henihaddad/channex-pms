"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  calendarLinkPage,
  calendarLinksView,
  calendarListings,
  changeCalendarLink,
  checkCalendar,
  linkCalendar,
  previewCalendar,
  removeCalendarLink,
  type CalendarLinkPage,
  type CalendarLinksView,
  type CalendarListing,
  type LinkAnswer,
  type PreviewAnswer,
} from "@/server/calendar-links";
import { withPermission } from "@/server/with-permission";

const id = z.string().uuid();
const atProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};
const ofLink = (i: { linkId: string }) => ({ kind: "calendar_link", id: i.linkId });
/** The nights, the bars on the calendar and the count of double bookings all move with a reading. */
const calendarsChanged = () => {
  revalidatePath("/channels/calendars", "layout");
  revalidatePath("/calendar", "layout");
  revalidatePath("/reservations/double-bookings");
};

export const loadCalendarLinks = withPermission<[], CalendarLinksView>(
  "channel:read",
  { scope: "organization", audit: false },
  (ctx) => calendarLinksView(ctx),
);

export const loadCalendarLink = withPermission<[string], CalendarLinkPage | null>(
  "channel:read",
  { scope: "organization", audit: false },
  (ctx, linkId) => calendarLinkPage(ctx, linkId),
);

/** What the form for a new link offers, and the link whose address changes. */
export const loadLinkForm = withPermission<
  [string | null],
  { listings: CalendarListing[]; page: CalendarLinkPage | null }
>("channel:create", { scope: "organization", audit: false }, async (ctx, linkId) => ({
  listings: await calendarListings(ctx),
  page: linkId ? await calendarLinkPage(ctx, linkId) : null,
}));

const wanted = z.object({
  propertyId: id,
  roomTypeId: id,
  address: z.string().max(4_000),
  linkId: id.optional(),
});

/** Reads what somebody pasted and says what linking it would do. Saves nothing. */
export const previewCalendarAction = withPermission<[z.infer<typeof wanted>], PreviewAnswer>(
  "channel:create",
  { ...atProperty, schema: wanted, audit: false },
  (ctx, i) => previewCalendar(ctx, i),
);

const toLink = wanted.extend({ name: z.string().max(80), takeClosed: z.boolean() });
export const linkCalendarAction = withPermission<[z.infer<typeof toLink>], LinkAnswer>(
  "channel:create",
  {
    ...atProperty,
    schema: toLink,
    subject: (i) => ({ kind: "room_type", id: i.roomTypeId }),
    // whoever has the address can read the stays
    redact: ["address"],
  },
  async (ctx, i) => {
    const r = await linkCalendar(ctx, i);
    if (r.ok) calendarsChanged();
    return r;
  },
);

const linkOf = (fd: FormData) => ({
  linkId: String(fd.get("linkId") ?? ""),
  propertyId: String(fd.get("propertyId") ?? ""),
});
const formScope = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: linkOf(fd).propertyId }),
  subject: (fd: FormData) => ofLink(linkOf(fd)),
};

/** "Check now", and "That is right, free the nights" for a calendar that suddenly is empty. */
export const checkCalendarAction = withPermission<[FormData], void>(
  "channel:update_settings",
  formScope,
  async (ctx, fd) => {
    await checkCalendar(ctx, { ...linkOf(fd), believeEmpty: fd.get("believeEmpty") === "yes" });
    calendarsChanged();
  },
);

export const pauseCalendarAction = withPermission<[FormData], void>(
  "channel:update_settings",
  formScope,
  async (ctx, fd) => {
    await changeCalendarLink(ctx, { ...linkOf(fd), paused: fd.get("paused") === "yes" });
    calendarsChanged();
  },
);

const closedNights = z.object({ linkId: id, propertyId: id, takeClosed: z.boolean() });
export const takeClosedAction = withPermission<[z.infer<typeof closedNights>], void>(
  "channel:update_settings",
  { ...atProperty, schema: closedNights, subject: ofLink },
  async (ctx, i) => {
    await changeCalendarLink(ctx, i);
    calendarsChanged();
  },
);

export const removeCalendarAction = withPermission<[FormData], void>(
  "channel:delete",
  formScope,
  async (ctx, fd) => {
    await removeCalendarLink(ctx, linkOf(fd));
    calendarsChanged();
    ctx.goTo("/channels/calendars");
  },
);
