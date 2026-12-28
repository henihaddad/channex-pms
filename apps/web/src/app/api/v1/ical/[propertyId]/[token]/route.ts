import { notFound } from "@/server/errors";
import { calendarExport } from "@/server/ical";
import { publicRoute } from "@/server/public";

/**
 * The iCal export (Channels board, spec 06 §6.7a): the next year's nights that cannot be sold,
 * as all-day events. The first part of the address is a property, or a calendar link, whose
 * site then does not get its own nights back. The second part is a hash of the property's
 * webhook token, so an address cannot be guessed and rotating that token revokes them all.
 */
export const GET = publicRoute("calendar_export", async (req, params) => {
  const token = String(params.token ?? "").replace(/\.ics$/, "");
  // only a browser says how it got here: the host having a look is not the site reading it
  const bySite = !req.headers.has("sec-fetch-mode");
  const body = await calendarExport(String(params.propertyId ?? ""), token, bySite);
  if (body === null) throw notFound();
  return new Response(body, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "cache-control": "private, max-age=300",
    },
  });
});
