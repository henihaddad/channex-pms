import { z } from "zod";
import {
  baseUrl,
  groupOpportunities,
  LocalDate,
  nightTotals,
  OPPORTUNITY_KINDS,
  stayOnMessage,
  type Opportunity,
  type OpportunityKind,
} from "@pms/core";
import { DrizzleReservationRepository, type GuestShortName } from "@pms/db";
import { wayThere } from "@/lib/opportunity-link";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { scanFor, seenAs, takeOpportunities } from "../opportunities";
import { op } from "./op";

/**
 * Opportunities for the host's assistant (spec 11 §11.8, spec 04 §4.7a): the same search, press
 * and way back as the page. "What should I do about next weekend?" is a question people ask in
 * words, and the answer is one call away from being done.
 */

const id = z.string().min(1).max(64);

/** What each kind means and how it is done, for a reader who has never seen the page. */
const ABOUT: Record<OpportunityKind, string> = {
  gap: "Free nights between two stays, fewer than the minimum stay: nobody can book them. take_opportunity lowers the minimum stay on those nights only.",
  late_stay:
    "Guests who book in the last days stay shorter (usual) than these nights allow (minStay). take_opportunity lowers the minimum stay on them.",
  closed:
    "Nights closed by hand with no note saying why, between nights on sale. Ask the host whether they are still meant to be closed; take_opportunity opens them.",
  soon: "Nights of the coming week that are still free at their full price. take_opportunity lowers them from averageMinor to newMinor.",
  low_price:
    "Nights priced well under what the same nights sold for a year ago (lastYearMinor). take_opportunity raises them to newMinor.",
  busy: "The last free nights when nearly everything around them is sold (bookedPct). take_opportunity raises them from averageMinor to newMinor.",
  weekend:
    "Weekends sell well ahead of weekdays and cost the same. A price rule is set up on the page at link.",
  extend:
    "A guest leaves and the nights after are free. Send suggestedMessage (or your own words) with send_message to conversationId (null: start_conversation gives one), and pass reservationId as askedToStayLongerFor so nobody asks twice.",
  rules: "Price rules propose changes nobody has looked at. The host decides on the page at link.",
  channel_off:
    "A channel this listing earned on is switched off or broken; amountMinor is per month. resume_channel, or the page at link.",
  channel_missing:
    "The other listings earn on a channel this one is not on; amountMinor is what they make there per month. Connect it on the page at link.",
  unpaid:
    "A guest who is in, or about to arrive, still owes the host amountMinor. The reservation at link says for what, and takes the payment; ask_guest_to_pay writes to them with a link.",
};

export const listOpportunities = op({
  name: "list_opportunities",
  title: "What is worth doing next",
  description:
    "Find money left on the table, from the host's own calendar, bookings and channels: nights nobody can book, nights still free this week, nights cheaper than last year, guests who could stay longer, money owed, channels that stopped. Most useful first. amountMinor is the most each one is worth, not a forecast; stillSellPercent says how many such nights went on to sell in the past. Kinds with doneWith take_opportunity can be done in one call and undone.",
  permission: "report:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("Only this property"),
    kind: z.enum(OPPORTUNITY_KINDS).optional().describe("Only this kind"),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
  rest: { method: "GET", path: "/api/v1/opportunities" },
  run: async (ctx, i) => {
    const scan = await scanFor(ctx, i.propertyId ? [i.propertyId] : undefined);
    if (i.propertyId && !scan.listings.has(i.propertyId))
      throw new HttpProblem(404, "not_found", "No live property with this id", "Check propertyId");
    const groups = groupOpportunities(
      scan.opportunities.filter((o) => !i.kind || o.kind === i.kind),
    );
    const all = groups.flatMap((g) => g.items);
    const shown = all.slice(0, i.limit);
    const c = await container();
    const leaving = shown.flatMap((o) => (o.facts.kind === "extend" ? [o.facts.bookingId] : []));
    const guests = ctx.can("booking:read")
      ? await new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto).shortNames(leaving)
      : new Map<string, GuestShortName>();
    const base = baseUrl(c.config.NEXT_PUBLIC_APP_URL);
    return {
      total: all.length,
      freeNightsAreWorthAtMost: nightTotals(all),
      about: Object.fromEntries(groups.map((g) => [g.kind, ABOUT[g.kind]])),
      opportunities: shown.map((o) => ({
        opportunityId: seenAs(o),
        kind: o.kind,
        propertyId: o.propertyId,
        property: scan.listings.get(o.propertyId)?.title ?? null,
        roomType: (o.roomTypeId && scan.roomTypes.get(o.roomTypeId)) ?? null,
        nights: o.nights,
        currency: o.currency,
        amountMinor: o.amountMinor,
        stillSellPercent: o.chancePct,
        doneWith: o.changes.length > 0 ? "take_opportunity" : null,
        ...factsOf(o, guests),
        link: `${base}${wayThere(o)}`,
      })),
    };
  },
});

/** The facts under the names the other tools use, with the message for a guest who could stay on. */
function factsOf(o: Opportunity, guests: Map<string, GuestShortName>): Record<string, unknown> {
  const { kind, ...facts } = o.facts;
  if (kind !== "extend" && kind !== "unpaid") return facts;
  const { bookingId, threadId, ...rest } = facts as {
    bookingId: string;
    threadId?: string | null;
  };
  const guest = guests.get(bookingId);
  return {
    ...rest,
    reservationId: bookingId,
    ...(kind === "extend"
      ? {
          conversationId: threadId ?? null,
          suggestedMessage: guest
            ? stayOnMessage({
                firstName: guest.first ?? "",
                language: guest.language,
                nights: o.nights.length,
                until: LocalDate.parse(o.nights.at(-1)!).plusDays(1).toString(),
              })
            : null,
        }
      : {}),
  };
}

export const takeOpportunity = op({
  name: "take_opportunity",
  title: "Do one opportunity",
  description:
    "Do one opportunity from list_opportunities whose doneWith is take_opportunity: it writes exactly the prices or minimum stays the list described, on every connected channel. If the calendar moved since, nothing is written and the answer says so: list again. Returns undoId for undo_change.",
  permission: "ari:bulk_execute",
  scope: "property",
  resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
  subject: (i) => ({ kind: "property", id: i.propertyId }),
  write: true,
  schema: z.object({
    propertyId: id.describe("The opportunity's propertyId"),
    opportunityId: z.string().min(1).max(200).describe("opportunityId from list_opportunities"),
  }),
  rest: { method: "POST", path: "/api/v1/opportunities/take" },
  run: async (ctx, i) => {
    const r = await takeOpportunities(ctx, [i.opportunityId], [i.propertyId]);
    const done = r.done[0];
    if (!done)
      throw new HttpProblem(
        409,
        "opportunity_changed",
        "Nothing was written: this opportunity is gone or changed since it was listed",
        "Call list_opportunities again and use the new opportunityId",
      );
    return {
      done: true,
      kind: done.kind,
      propertyId: i.propertyId,
      nights: done.nights,
      cells: done.changes.length,
      undoId: r.operations[0]!,
      note: "Saved locally and queued for every connected channel; get_sync_health shows delivery.",
    };
  },
});
