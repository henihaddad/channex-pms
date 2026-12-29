"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DO_ALL } from "@/lib/opportunity-words";
import {
  askToStayOn,
  hideOpportunity,
  takeOpportunities,
  undoPress,
  type Taken,
} from "@/server/opportunities";
import { withPermission } from "@/server/with-permission";

/**
 * Opportunities (spec 11 §11.8), for the owner-operator, the property and the revenue manager
 * (spec 02). A press opens nights or accepts shorter stays on them, so it needs the right to do
 * that; the question to a guest needs the right to write to them.
 */
const id = z.string().uuid();
const refresh = () => {
  revalidatePath("/calendar", "layout");
  revalidatePath("/");
};

const takeInput = z.object({
  seen: z.array(z.string().min(1).max(200)).min(1).max(DO_ALL),
  propertyIds: z.array(id).min(1).max(DO_ALL),
});
/** One row, or every row of a kind that the person saw. */
export const takeOpportunitiesAction = withPermission<[z.infer<typeof takeInput>], Taken>(
  "ari:update_restriction",
  {
    scope: "organization",
    schema: takeInput,
    subject: ({ propertyIds: [one, ...more] }) => ({
      kind: "opportunity",
      id: more.length === 0 ? one! : "many",
    }),
  },
  async (ctx, i) => {
    const r = await takeOpportunities(ctx, i.seen, i.propertyIds);
    refresh();
    return r;
  },
);

const hideInput = z.object({ key: z.string().min(1).max(200), propertyId: id });
export const hideOpportunityAction = withPermission<
  [z.infer<typeof hideInput>],
  { press: string; until: string | null } | null
>(
  "ari:update_restriction",
  {
    scope: "organization",
    schema: hideInput,
    subject: (i) => ({ kind: "opportunity_hidden", id: i.propertyId }),
  },
  async (ctx, i) => {
    const r = await hideOpportunity(ctx, i);
    refresh();
    return r;
  },
);

/** One press back: every night it wrote, or what it put aside. */
export const undoPressAction = withPermission<[string], { kept: number }>(
  "ari:update_restriction",
  {
    scope: "organization",
    schema: id,
    subject: (press) => ({ kind: "opportunity_undone", id: press }),
  },
  async (ctx, press) => {
    const r = await undoPress(ctx, press);
    refresh();
    return r;
  },
);

const askInput = z.object({
  bookingId: id,
  propertyId: id,
  body: z.string().trim().min(1).max(8000),
});
/** The question to a guest, in the words somebody has read. Null when it is no longer to be asked. */
export const askToStayOnAction = withPermission<
  [z.infer<typeof askInput>],
  { threadId: string; messageId: string } | null
>(
  "message:send",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    schema: askInput,
    subject: (i) => ({ kind: "booking", id: i.bookingId }),
    redact: ["body"],
  },
  async (ctx, i) => {
    const r = await askToStayOn(ctx, i);
    refresh();
    return r;
  },
);
