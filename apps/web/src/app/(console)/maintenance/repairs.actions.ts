"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { REPAIR_SEVERITIES, type RepairState } from "@pms/core";
import {
  backOnSale,
  giveRepair,
  repairsPage,
  reportRepair,
  saveRepair,
  type RepairsPage,
} from "@/server/repairs";
import { withPermission } from "@/server/with-permission";

/**
 * Repairs (spec 08 §8.8), for the operations coordinator (spec 02): who has them, what they cost,
 * and the room they keep off sale.
 */
const uuid = z.uuid();
const iso = z.iso.date();
const everywhere = { scope: "organization" as const };
const refused = (error: string) => ({ error });
const oneIssue = (i: { issueId: string }) => ({ kind: "maintenance_issue", id: i.issueId });
/** A repair shows on the operations board and on Today too. */
const changed = () => {
  revalidatePath("/maintenance");
  revalidatePath("/operations");
};

export const loadRepairs = withPermission<[string | null], RepairsPage>(
  "maintenance:read",
  { ...everywhere, audit: false },
  (ctx, issueId) => repairsPage(ctx, uuid.safeParse(issueId).data ?? null),
);

const report = z.object({
  propertyId: uuid,
  unitId: uuid.nullable(),
  severity: z.enum(REPAIR_SEVERITIES),
  description: z.string().trim().min(1).max(2000),
  assigneeId: uuid.nullable(),
  offSale: z
    .object({ from: iso, lastNight: iso })
    .refine((o) => o.from <= o.lastNight)
    .nullable(),
});

export const reportRepairAction = withPermission<
  [z.infer<typeof report>],
  { issueId: string } | { error: string }
>(
  "maintenance:create",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    schema: report,
    refused,
  },
  async (ctx, i) => {
    const issueId = await reportRepair(ctx, i);
    changed();
    return { issueId };
  },
);

const give = z.object({ issueId: uuid, to: uuid.nullable() });

/** The person who had it before comes back, so that it can be undone; null: it was fixed already. */
export const giveRepairAction = withPermission<
  [z.infer<typeof give>],
  { was: string | null } | { error: string } | null
>(
  "maintenance:assign",
  { ...everywhere, schema: give, subject: oneIssue, refused },
  async (ctx, i) => {
    const r = await giveRepair(ctx, i);
    changed();
    return r;
  },
);

const words = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullable();
const save = z.object({
  issueId: uuid,
  vendor: words(200),
  outcome: words(2000),
  costMinor: z.int().min(0).max(1_000_000_000).nullable(),
  rebillToOwner: z.boolean(),
  fixed: z.boolean().optional(),
  backOnSale: z.boolean().optional(),
});

export const saveRepairAction = withPermission<
  [z.input<typeof save>],
  { state: RepairState } | { error: string }
>(
  "maintenance:update",
  { ...everywhere, schema: save, subject: oneIssue, refused },
  async (ctx, i) => {
    const r = await saveRepair(ctx, save.parse(i));
    changed();
    return r;
  },
);

/** The room of a repair that is done, for sale again from tonight. */
export const backOnSaleAction = withPermission<[{ issueId: string }], boolean>(
  "block:manage",
  { ...everywhere, schema: z.object({ issueId: uuid }), subject: oneIssue },
  async (ctx, i) => {
    const done = await backOnSale(ctx, i.issueId);
    changed();
    return done;
  },
);
