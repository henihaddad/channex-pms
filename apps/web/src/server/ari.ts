import {
  Id,
  planBulkUpdate,
  planRateImport,
  stated,
  takeBackCells,
  type BulkInput,
  type OpportunityKind,
  type PricingGuardRails,
  type RateCell,
  type RateImportRow,
  type RestrictionValues,
} from "@pms/core";
import { queueAriPush } from "@pms/jobs";
import {
  checkCellVersions,
  DrizzlePropertyRepository,
  DrizzleSmartPricingRepository,
  medianRate,
  rawRows,
  sql,
  type CellEdit,
  type CellEditOutcome,
} from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { HttpProblem } from "./errors";
import { listingToday } from "./portfolio-day";

export interface EditResult {
  outcomes: CellEditOutcome[];
  undoId: string | null;
}

/** What a press on Opportunities did to a listing (spec 11 OPP-2), as its operation keeps it. */
export interface OpportunityWritten {
  kind: "opportunity";
  opportunity: OpportunityKind;
  key: string;
}

/**
 * Calendar edits (CAL-3, CAL-4, CAL-5): version-checked, applied with derived
 * recompute, recorded as a reversible operation, and queued for push.
 */
export async function applyCellEdits(
  ctx: ActorCtx,
  propertyId: string,
  edits: readonly CellEdit[],
  source: string,
  /** An opportunity writes stay rules only: whoever set the price stays its author. */
  about?: OpportunityWritten,
): Promise<EditResult> {
  await assertPlansInProperty(
    ctx,
    propertyId,
    edits.map((e) => e.ratePlanId),
  );
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  // held before the look at its version, or somebody could still change a night in between
  const current = await repo.holdNights(propertyId, edits);
  const outcomes = await checkCellVersions(ctx.tx, edits);
  const conflicts = outcomes.filter((o) => !o.ok);
  if (conflicts.length > 0) return { outcomes, undoId: null };
  const inverse: RateCell[] = edits.map((e) => ({
    ratePlanId: e.ratePlanId,
    date: e.date,
    values: pick(
      current.get(`${e.ratePlanId}|${e.date}`) ?? {},
      Object.keys(e.values) as (keyof RestrictionValues)[],
    ),
  }));
  await repo.applyRateCells(
    propertyId,
    edits.map((e) => ({ ratePlanId: e.ratePlanId, date: e.date, values: e.values })),
    source,
    ctx.userId,
    { keepsPrice: about !== undefined },
  );
  const undoId = Id.next();
  await repo.insertBulkOperation({
    id: undoId,
    propertyId,
    input: { kind: "cell_edit", ...about, edits },
    cellCount: edits.length,
    inverse,
    createdBy: ctx.userId,
  });
  await queueAriPush(ctx.tx, ctx.orgId, propertyId, Date.now(), source);
  return { outcomes, undoId };
}

/** A price somebody saw beside a better one, and said yes to. */
export interface PriceChange {
  ratePlanId: string;
  date: string;
  /** The price the page showed as today's. */
  nowMinor: number;
  toMinor: number;
  /** A new minimum stay, where that changes with it. */
  minStay: number | null;
}

/**
 * Write prices from a preview (spec 11 §11.2a). A night whose price is no longer what the person
 * saw is left alone and counted, so an old page never undoes a colleague's work.
 */
export async function applyPrices(
  ctx: ActorCtx,
  propertyId: string,
  changes: readonly PriceChange[],
  source: string,
): Promise<{ nights: number; changed: number; undoId: string | null }> {
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const current = await repo.holdNights(propertyId, changes);
  const still = changes.filter(
    (c) => current.get(`${c.ratePlanId}|${c.date}`)?.rate === c.nowMinor,
  );
  if (still.length === 0) return { nights: 0, changed: changes.length, undoId: null };
  const { undoId } = await applyCellEdits(
    ctx,
    propertyId,
    still.map((c) => ({
      ratePlanId: c.ratePlanId,
      date: c.date,
      values: { rate: c.toMinor, ...(c.minStay ? { minStay: c.minStay } : {}) },
    })),
    source,
  );
  return { nights: still.length, changed: changes.length - still.length, undoId };
}

/** BULK-1..4: dry run or apply; the plan's inverse is the undo. */
export async function runBulk(
  ctx: ActorCtx,
  propertyId: string,
  /** Without the last night of the calendar, the property's own is taken. */
  asked: Omit<BulkInput, "horizonEnd"> & { horizonEnd?: string | undefined },
  dryRun: boolean,
) {
  await assertPlansInProperty(ctx, propertyId, asked.ratePlanIds);
  const today = await listingToday(ctx, propertyId);
  const input: BulkInput = {
    ...asked,
    horizonEnd: asked.horizonEnd ?? (await horizonEnd(ctx, propertyId)) ?? today,
  };
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const current = new Map<string, RestrictionValues>();
  for (const id of input.ratePlanIds)
    for (const c of await repo.rateCells(id, input.dateFrom, input.dateTo))
      current.set(`${id}|${c.date}`, c.values);
  const plan = planBulkUpdate(input, current, await medianRate(ctx.tx, propertyId, today));
  const summary = {
    cellCount: plan.cellCount,
    samples: plan.samples.slice(0, 5),
    warnings: plan.warnings,
    blocked: plan.blocked,
  };
  if (dryRun || (plan.blocked.length > 0 && !input.override))
    return { ...summary, applied: false, id: null };
  await repo.applyRateCells(propertyId, plan.changes, "bulk", ctx.userId);
  const id = Id.next();
  await repo.insertBulkOperation({
    id,
    propertyId,
    input,
    cellCount: plan.cellCount,
    inverse: plan.inverse,
    createdBy: ctx.userId,
  });
  await queueAriPush(ctx.tx, ctx.orgId, propertyId, Date.now(), "bulk");
  return { ...summary, applied: true, id };
}

/**
 * A rate import (spec 06 §6.5b): dry run or apply, through the same ARI path, undo record
 * and push queue as a bulk edit. Local state stays authoritative (rule 6) — the import is
 * a proposal, and the guard rails refuse rather than clamp.
 */
export async function runRateImport(
  ctx: ActorCtx,
  propertyId: string,
  args: {
    rows: readonly RateImportRow[];
    /** The engine's listing reference → one of this property's rate plans. */
    mapping: ReadonlyMap<string, string>;
    guardRails?: PricingGuardRails;
    holdHours?: number;
    override?: boolean;
    nowIso: string;
  },
  dryRun: boolean,
) {
  const ratePlanIds = [...new Set(args.mapping.values())];
  await assertPlansInProperty(ctx, propertyId, ratePlanIds);
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const dates = args.rows.map((r) => r.date).sort();
  const today = await listingToday(ctx, propertyId);
  const from = dates[0] ?? today;
  const to = dates.at(-1) ?? from;
  const current = new Map<string, RestrictionValues>();
  for (const id of ratePlanIds)
    for (const c of await repo.rateCells(id, from, to)) current.set(`${id}|${c.date}`, c.values);
  const plan = planRateImport(
    {
      ...args,
      today,
      horizonEnd: (await horizonEnd(ctx, propertyId)) ?? today,
      manualEditedAt: await repo.manualEditedAt(ratePlanIds, from, to),
    },
    current,
  );
  const summary = {
    cellCount: plan.cellCount,
    samples: plan.samples.slice(0, 5),
    warnings: plan.warnings,
    refused: plan.refused,
    unmapped: plan.unmapped,
    held: plan.held,
    outsideHorizon: plan.outsideHorizon,
  };
  if (dryRun || plan.cellCount === 0) return { ...summary, applied: false, id: null };
  await repo.applyRateCells(propertyId, plan.changes, "rate_import", ctx.userId);
  const id = Id.next();
  await repo.insertBulkOperation({
    id,
    propertyId,
    input: { kind: "rate_import", rows: plan.cellCount, guardRails: args.guardRails ?? {} },
    cellCount: plan.cellCount,
    inverse: plan.inverse,
    createdBy: ctx.userId,
  });
  await queueAriPush(ctx.tx, ctx.orgId, propertyId, Date.now(), "rate_import");
  return { ...summary, applied: true, id };
}

/** The furthest night the horizon job has seeded for this property. */
async function horizonEnd(ctx: ActorCtx, propertyId: string): Promise<string | null> {
  const [r] = await rawRows<{ horizon_end: string | null }>(
    ctx.tx,
    sql`select max(date)::text as horizon_end from availability_day where property_id = ${propertyId}`,
  );
  return r?.horizon_end ?? null;
}

/**
 * CAL-4 / BULK-2: apply the recorded inverse; the undo is itself a new, reversible operation.
 * Opportunities offers its undo for weeks, so there the nights somebody has decided about since stay
 * as they are, and `kept` counts them.
 */
export async function undoOperation(
  ctx: ActorCtx,
  operationId: string,
  propertyId: string,
): Promise<{ cellCount: number; kept: number; redoId: string }> {
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const op = await repo.getBulkOperation(operationId);
  if (!op || op.propertyId !== propertyId)
    throw new HttpProblem(404, "not_found", "Operation not found");
  if (op.state === "undone")
    throw new HttpProblem(409, "already_undone", "Operation already undone");
  const current = await repo.holdNights(op.propertyId, op.inverse);
  const found = isOpportunity(op.input);
  const { cells, kept } = found
    ? takeBackCells(found.edits, op.inverse, current, await listingToday(ctx, op.propertyId))
    : { cells: op.inverse, kept: 0 };
  const before: RateCell[] = cells.map((c) => ({
    ratePlanId: c.ratePlanId,
    date: c.date,
    values: pick(
      current.get(`${c.ratePlanId}|${c.date}`) ?? {},
      Object.keys(c.values) as (keyof RestrictionValues)[],
    ),
  }));
  // prices a person accepted from smart pricing go back to being suggestions; undoing what
  // autopilot did on its own is the person's word on those nights, like a price set by hand
  const accepted = isAcceptedPricing(op.input);
  await repo.applyRateCells(
    op.propertyId,
    cells,
    accepted ? "smart_pricing_undo" : "undo",
    ctx.userId,
    { keepsPrice: found !== null },
  );
  if (accepted)
    await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).reopen(
      accepted.ratePlanId,
      cells.map((c) => c.date),
    );
  await repo.markBulkUndone(operationId);
  const redoId = Id.next();
  await repo.insertBulkOperation({
    id: redoId,
    propertyId: op.propertyId,
    input: { kind: "undo", of: operationId },
    cellCount: cells.length,
    inverse: before,
    createdBy: ctx.userId,
  });
  await queueAriPush(ctx.tx, ctx.orgId, op.propertyId, Date.now(), "undo");
  return { cellCount: cells.length, kept, redoId };
}

function isOpportunity(input: unknown): (OpportunityWritten & { edits: CellEdit[] }) | null {
  const i = (input ?? {}) as { kind?: string };
  return i.kind === "opportunity" ? (i as OpportunityWritten & { edits: CellEdit[] }) : null;
}

function isAcceptedPricing(input: unknown): { ratePlanId: string } | null {
  const i = (input ?? {}) as { kind?: string; how?: string; ratePlanId?: string };
  return i.kind === "smart_pricing" && i.how === "accepted" && i.ratePlanId
    ? { ratePlanId: i.ratePlanId }
    : null;
}

async function assertPlansInProperty(
  ctx: ActorCtx,
  propertyId: string,
  ratePlanIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(ratePlanIds)];
  if (ids.length === 0) return;
  const rows = await rawRows<{ n: number }>(
    ctx.tx,
    sql`select count(*)::int as n from rate_plan where property_id = ${propertyId} and id in (${sql.join(
      ids.map((i) => sql`${i}`),
      sql`, `,
    )})`,
  );
  if ((rows[0]?.n ?? 0) !== ids.length)
    throw new HttpProblem(422, "cross_property", "Rate plans must belong to the property (INV-8)");
}

/** What a night says in these fields. One that had no maximum stay says "none", never nothing. */
function pick(
  values: RestrictionValues,
  keys: readonly (keyof RestrictionValues)[],
): RestrictionValues {
  return stated(Object.fromEntries(keys.map((k) => [k, values[k] ?? null])));
}
