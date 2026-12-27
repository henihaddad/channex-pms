import type { Opportunity } from "@pms/core";

/** Where to go for what a button cannot do by itself. */
export function wayThere(o: Pick<Opportunity, "facts" | "propertyId" | "nights">): string {
  const f = o.facts;
  switch (f.kind) {
    case "weekend":
      return `/calendar/rules/new?template=weekend&listing=${o.propertyId}`;
    case "rules":
      return `/calendar/rules/listing/${o.propertyId}`;
    case "channel_off":
      return `/channels/${f.connectionId}`;
    case "channel_missing":
      return `/channels/new?propertyId=${o.propertyId}&channel=${f.channel}`;
    case "extend":
    case "unpaid":
      return `/reservations/${f.bookingId}`;
    default:
      return `/calendar?propertyId=${o.propertyId}&from=${o.nights[0] ?? ""}`;
  }
}
