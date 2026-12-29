import { z } from "zod";
import {
  groupOpportunities,
  OPPORTUNITY_KINDS,
  withinReach,
  withoutEnding,
  type OpportunityFacts,
  type OpportunityKind,
} from "@pms/core";
import { loadAllSharing } from "@pms/db";
import { given } from "@/api/given";
import { connectAt, lookAt } from "@/lib/opportunity-words";
import { undoOperation } from "../ari";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { questions, scanFor, seenAs, takeOpportunities, type Spotted } from "../opportunities";
import { byProperty, id, op } from "./op";

/**
 * Opportunities for the host's assistant (spec 11 §11.8, spec 04 §4.7a): the same search, press
 * and way back as the page. "What should I do about next weekend?" is a question people ask in
 * words, and the answer is one call away from being done.
 */

/** What each kind means and how it is done, for a reader who has never seen the page. */
const ABOUT: Readonly<Record<OpportunityKind, string>> = {
  gap: "Free nights between two stays, fewer (length) than the minimum stay (minStay): nobody can book them. take_opportunity lowers the minimum stay on those nights only.",
  late_stay:
    "Guests who book in the last week stay shorter (usual) than these nights ask for (minStay). take_opportunity lowers the minimum stay on them.",
  closed:
    "Nights somebody closed by hand, with nothing booked and no note saying why. Ask the host whether they should stay closed; take_opportunity opens them.",
  extend:
    "A guest leaves and the nights after are free. Show the host suggestedMessage, written in the guest's language. After they agree, get the conversation with start_conversation and send it with send_message, with reservationId as askedToStayLongerFor so that nobody asks twice. suggestedMessage is null when no message would reach the guest.",
  channel_missing:
    "The host's other places (earners says how many) earn on a channel that this one is not on. amountMinor is what they make there per month each. The host connects it on the page at link.",
};

/** The facts under the names the other tools use. */
function factsOf(
  { kind, ...facts }: OpportunityFacts,
  guests: ReadonlyMap<string, NonNullable<Spotted["guest"]>>,
): Record<string, unknown> {
  if (kind !== "extend") return facts;
  const { bookingId, ...stay } = facts as Omit<OpportunityFacts & { kind: "extend" }, "kind">;
  const guest = guests.get(bookingId);
  return {
    ...stay,
    reservationId: bookingId,
    guest: guest?.short || null,
    suggestedMessage: guest?.ask?.body ?? null,
  };
}

export const listOpportunities = op({
  name: "list_opportunities",
  title: "What is worth doing next",
  description:
    "Find money left on the table, from the host's own calendar and bookings: free nights nobody can book because the minimum stay is longer, nights closed with no reason noted, guests who could stay longer, channels a place is missing on. Most useful first. amountMinor is the most each one is worth, never a forecast; stillSellPercent says how many nights this close to today went on to sell in the past. What has doneWith take_opportunity is done in one call and can be undone. For prices, use get_price_suggestions.",
  permission: "ari:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("Only this property"),
    kind: z.enum(OPPORTUNITY_KINDS).optional().describe("Only this kind"),
    limit: given(z.number().int().min(1).max(100)).default(20),
  }),
  rest: { method: "GET", path: "/api/v1/opportunities" },
  run: async (ctx, i) => {
    const scan = await scanFor(ctx, i.propertyId ? [i.propertyId] : undefined);
    if (i.propertyId && !scan.listings.has(i.propertyId))
      throw new HttpProblem(404, "not_found", "No live property with this id", "Check propertyId");
    const asked = scan.opportunities.filter((o) => !i.kind || o.kind === i.kind);
    const { parts } = await loadAllSharing(ctx.tx);
    const groups = groupOpportunities(asked, parts);
    const shown = groups.flatMap((g) => g.items).slice(0, i.limit);
    const guests = await questions(ctx, shown);
    const base = withoutEnding((await container()).config.NEXT_PUBLIC_APP_URL, "/");
    return {
      total: asked.length,
      freeNightsAreWorthAtMost: withinReach(asked, parts).totals,
      about: Object.fromEntries(groups.map((g) => [g.kind, ABOUT[g.kind]])),
      opportunities: shown.map((o) => ({
        opportunityId: seenAs(o),
        kind: o.kind,
        propertyId: o.propertyId,
        property: scan.listings.get(o.propertyId)!.title,
        roomType: (o.roomTypeId && scan.roomTypes.get(o.roomTypeId)) ?? null,
        nights: o.nights,
        currency: o.currency,
        amountMinor: o.amountMinor,
        stillSellPercent: o.chancePct,
        doneWith: o.changes.length > 0 ? ("take_opportunity" as const) : null,
        ...factsOf(o.facts, guests),
        link: `${base}${o.facts.kind === "channel_missing" ? connectAt(o.propertyId, o.facts.channel) : lookAt(o)}`,
      })),
    };
  },
});

export const takeOpportunity = op({
  name: "take_opportunity",
  title: "Do one opportunity",
  description:
    "Do one opportunity from list_opportunities whose doneWith is take_opportunity: it lowers the minimum stay on exactly the nights listed, or opens them, on every connected channel. No price changes. If the calendar moved since, nothing is written and the answer says so: list again. Returns undoId for undo_change.",
  permission: "ari:update_restriction",
  scope: "property",
  resolveScope: byProperty,
  subject: (i) => ({ kind: "opportunity", id: i.propertyId }),
  write: true,
  schema: z.object({
    propertyId: id.describe("The opportunity's propertyId"),
    opportunityId: z.string().min(1).max(200).describe("opportunityId from list_opportunities"),
  }),
  rest: { method: "POST", path: "/api/v1/opportunities/take" },
  run: async (ctx, i) => {
    const r = await takeOpportunities(ctx, [i.opportunityId], [i.propertyId]);
    if (r.press === null)
      throw new HttpProblem(
        409,
        "opportunity_changed",
        "Nothing was written: this opportunity is gone or changed since it was listed",
        "Call list_opportunities again and use the new opportunityId",
      );
    return {
      done: true,
      kind: r.kind,
      propertyId: i.propertyId,
      nights: r.nights,
      undoId: r.undoIds[0]!,
      note: "Saved locally and queued for every connected channel; get_sync_health shows delivery.",
    };
  },
});

/** The way back for every calendar write of an assistant, and for what a person did on the calendar. */
export const undoChange = op({
  name: "undo_change",
  title: "Undo a calendar change",
  description:
    "Take back one change to prices, availability or minimum stays: pass the undoId that set_prices, set_availability, set_min_stay, apply_price_suggestions, put_prices_back or take_opportunity returned. Every night gets back what it had before that change, on every connected channel, even if it changed again since: undo the newest change first. Only after take_opportunity, nights that somebody has decided about since stay as they are, and kept counts them. Returns redoId, which undoes the undo.",
  permission: "ari:bulk_execute",
  scope: "property",
  resolveScope: byProperty,
  subject: (i) => ({ kind: "bulk_operation", id: i.undoId }),
  write: true,
  schema: z.object({
    propertyId: id.describe("The property the change was made on"),
    undoId: id.describe("undoId of the change"),
  }),
  rest: { method: "POST", path: "/api/v1/ari/bulk/{id}/undo", idKey: "undoId" },
  run: (ctx, i) => undoOperation(ctx, i.undoId, i.propertyId),
});

export const OPPORTUNITY_OPS = [listOpportunities, takeOpportunity, undoChange] as const;
