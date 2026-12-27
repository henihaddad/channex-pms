import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { GROUP_OF, OPPORTUNITY_KINDS, type Opportunity } from "@pms/core";
import { lineText, nightRange } from "../../components/opportunity-text";
import type { Say } from "../../components/smart-pricing-text";
import { container } from "../container";
import { applyOpportunities, openOpportunities, putAsideOpportunities } from "../opportunities";
import { op } from "./op";

/**
 * The opportunities list for the host's assistant and scripts (spec 11 §11.8): the same lines
 * and the same sentences as the console, and the same buttons.
 */

const id = z.string().min(1).max(64);
const byProperty = (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId });
const chosen = {
  propertyId: id.describe("Property id of the opportunities"),
  keys: z
    .array(z.string().min(1).max(200))
    .min(1)
    .max(100)
    .describe("Keys from list_opportunities, all of this property"),
};

/** What the money means, said where the model reads it. */
const MEANING = {
  asking: "what the nights ask today; earned only if they are booked",
  increase: "how much more the open nights would ask; earned only if they are booked",
  behind: "what this listing is behind the account's other listings, at its own prices",
  due: "what guests still owe",
} as const;

function present(o: Opportunity, t: Say, today: string) {
  const { from, to } = o.detail;
  return {
    key: o.key,
    kind: o.kind,
    group: GROUP_OF[o.kind],
    propertyId: o.propertyId,
    listing: o.listing,
    summary: lineText({ items: [o], currency: o.currency }, o.kind, t, "en", today).join(". "),
    ...(from && to ? { nights: nightRange(String(from), String(to), "en") } : {}),
    value:
      o.valueMinor === null || o.value === null
        ? null
        : { minor: o.valueMinor, currency: o.currency, meaning: MEANING[o.value] },
    before: o.by,
    ...(o.fix.type === "link" ? { canApply: false, page: o.fix.href } : { canApply: true }),
  };
}

export const listOpportunities = op({
  name: "list_opportunities",
  title: "List opportunities",
  description:
    "List what is worth fixing now, most valuable and most urgent first: free nights nobody can book because of a stay rule, nights closed by mistake, smart prices waiting, listings that sell far less than the account's others, balances to collect, reviews to answer, missing channels and guides. Each has a sentence, its value in minor units and what that value means. With canApply true, apply_opportunities makes the fix; otherwise the host opens the page. A good answer to 'what should I do today?' or 'how can I earn more?'.",
  permission: "report:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("Only this property"),
    kind: z.enum(OPPORTUNITY_KINDS).optional().describe("Only this kind"),
    limit: z.coerce.number().int().min(1).max(200).default(25).describe("How many (default 25)"),
  }),
  rest: { method: "GET", path: "/api/v1/opportunities" },
  run: async (ctx, i) => {
    const [t, { clock }] = await Promise.all([
      getTranslations({ locale: "en", namespace: "opportunities" }),
      container(),
    ]);
    const list = (await openOpportunities(ctx)).filter(
      (o) => (!i.propertyId || o.propertyId === i.propertyId) && (!i.kind || o.kind === i.kind),
    );
    const today = clock.today("UTC").toString();
    return {
      total: list.length,
      opportunities: list.slice(0, i.limit).map((o) => present(o, t as unknown as Say, today)),
    };
  },
});

export const applyOpportunitiesOp = op({
  name: "apply_opportunities",
  title: "Apply opportunities",
  description:
    "Make the fix that list_opportunities proposes, for the keys given: open the free nights (only the stay rules of those nights change), reopen closed nights, use the smart prices, or take the discount on open nights. Prices and rules go to every channel. Tell the host what will change and get a yes first. alreadyGone counts keys that were booked or fixed in the meantime. Each undoId goes to POST /api/v1/ari/bulk/{id}/undo to take the change back.",
  permission: "ari:bulk_execute",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object(chosen),
  rest: { method: "POST", path: "/api/v1/opportunities/apply" },
  run: async (ctx, i) => {
    const r = await applyOpportunities(ctx, i.keys, i.propertyId);
    return {
      fixed: r.fixed,
      nightsChanged: r.nights,
      alreadyGone: r.gone,
      undoIds: r.operations.map((o) => o.operationId),
    };
  },
});

export const dismissOpportunities = op({
  name: "dismiss_opportunities",
  title: "Put opportunities aside",
  description:
    "Take opportunities off the list, for a week or for good, when the host says not now or never. Nothing in the calendar changes, and the host can bring them back in the console.",
  permission: "ari:bulk_execute",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    ...chosen,
    forGood: z.boolean().default(false).describe("true: never show these again"),
  }),
  rest: { method: "POST", path: "/api/v1/opportunities/dismiss" },
  run: (ctx, i) => putAsideOpportunities(ctx, i.propertyId, i.keys, i.forGood ? "never" : "later"),
});
