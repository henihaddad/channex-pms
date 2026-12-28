"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { HttpProblem } from "@/server/errors";
import {
  applyOpportunities,
  putAsideOpportunities,
  restoreOpportunity,
  undoOpportunities,
  type FixResult,
} from "@/server/opportunities";
import { withPermission } from "@/server/with-permission";

const id = z.string().uuid();
const key = z.string().min(1).max(200);
const keys = z.array(key).min(1).max(500);
const atProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};

/** What the page shows: the result, or which rule said no (every check runs before any write). */
export type Outcome<T> = ({ ok: true } & T) | { ok: false; code: string };
async function outcome<T extends object>(fn: () => Promise<T>): Promise<Outcome<T>> {
  try {
    const r = await fn();
    revalidatePath("/", "layout");
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof HttpProblem && e.status < 500) return { ok: false, code: e.code };
    throw e;
  }
}

const applyInput = z.object({ propertyId: id, keys });

/** One listing's line: open its nights, use its smart prices, or take the discount. */
export const applyOpportunityAction = withPermission<
  [z.infer<typeof applyInput>],
  Outcome<FixResult>
>("ari:bulk_execute", { ...atProperty, schema: applyInput }, (ctx, i) =>
  outcome(() => applyOpportunities(ctx, i.keys, i.propertyId)),
);

const applyAllInput = z.object({ keys });

/** The whole card: the same fix at every listing on it, one undo for each property. */
export const applyOpportunitiesAction = withPermission<
  [z.infer<typeof applyAllInput>],
  Outcome<FixResult>
>("ari:bulk_execute", { scope: "organization", schema: applyAllInput }, (ctx, i) =>
  outcome(() => applyOpportunities(ctx, i.keys)),
);

const undoInput = z.object({ propertyId: id, operationId: id });

export const undoOpportunityAction = withPermission<
  [z.infer<typeof undoInput>],
  Outcome<{ nights: number }>
>("ari:bulk_execute", { ...atProperty, schema: undoInput }, (ctx, i) =>
  outcome(() => undoOpportunities(ctx, [i])),
);

const undoAllInput = z.object({ operations: z.array(undoInput).min(1).max(500) });

/** Take a whole card back: every property it changed. */
export const undoOpportunitiesAction = withPermission<
  [z.infer<typeof undoAllInput>],
  Outcome<{ nights: number }>
>("ari:bulk_execute", { scope: "organization", schema: undoAllInput }, (ctx, i) =>
  outcome(() => undoOpportunities(ctx, i.operations)),
);

const asideInput = z.object({ propertyId: id, keys, how: z.enum(["later", "never"]) });

/** "Not now" or "Never show it again": about the list only, nothing in the calendar changes. */
export const putAsideAction = withPermission<
  [z.infer<typeof asideInput>],
  Outcome<{ aside: number }>
>("ari:bulk_execute", { ...atProperty, schema: asideInput }, (ctx, i) =>
  outcome(() => putAsideOpportunities(ctx, i.propertyId, i.keys, i.how)),
);

const restoreInput = z.object({ propertyId: id, keys });

export const restoreOpportunityAction = withPermission<
  [z.infer<typeof restoreInput>],
  Outcome<object>
>("ari:bulk_execute", { ...atProperty, schema: restoreInput }, (ctx, i) =>
  outcome(async () => {
    for (const k of i.keys) await restoreOpportunity(ctx, i.propertyId, k);
    return {};
  }),
);
