import {
  Id,
  planBulkUpdate,
  planRateImport,
  type BulkInput,
  type PricingGuardRails,
  type RateCell,
  type RateImportRow,
  type RestrictionValues,
} from "@pms/core";
import { queueAriPush, undoBulkOperation } from "@pms/jobs";
import {
  checkCellVersions,
  DrizzlePropertyRepository,
  medianRate,
  rawRows,
  sql,
  type CellEdit,
  type CellEditOutcome,
} from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { HttpProblem } from "./errors";

export interface EditResult {
  outcomes: CellEditOutcome[];
  undoId: string | null;
}

/**
 * Every change to prices and restrictions a person makes goes through here: what was there is kept
 * as the undo, the change is applied with its derived plans, and the push is queued. `touched`
 * names the fields to remember when the change clears some that `changes` leaves out.
 */
export async function writeReversibly(
  ctx: ActorCtx,
  propertyId: string,
  changes: readonly RateCell[],
  source: string,
  input: unknown = { kind: source },
  touched: readonly RateCell[] = changes,
): Promise<string> {
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const inverse = await repo.snapshot(touched);
  await repo.applyRateCells(propertyId, changes, source, ctx.userId);
  const id = Id.next();
  await repo.insertBulkOperation({
    id,
    propertyId,
    input,
    cellCount: changes.length,
    inverse,
    createdBy: ctx.userId,
  });
  await queueAriPush(ctx.tx, ctx.orgId, propertyId, Date.now(), source);
  return id;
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
): Promise<EditResult> {
  await assertPlansInProperty(
    ctx,
    propertyId,
    edits.map((e) => e.ratePlanId),
  );
  const outcomes = await checkCellVersions(ctx.tx, edits);
  const conflicts = outcomes.filter((o) => !o.ok);
  if (conflicts.length > 0) return { outcomes, undoId: null };
  const changes = edits.map(({ ratePlanId, date, values }) => ({ ratePlanId, date, values }));
  const input = { kind: "cell_edit", edits };
  return { outcomes, undoId: await writeReversibly(ctx, propertyId, changes, source, input) };
}

/** BULK-1..4: dry run or apply; the plan's inverse is the undo. */
export async function runBulk(
  ctx: ActorCtx,
  propertyId: string,
  asked: Omit<BulkInput, "horizonEnd">,
  dryRun: boolean,
  today: string,
) {
  await assertPlansInProperty(ctx, propertyId, asked.ratePlanIds);
  // how far the calendar goes is for the server to know, never for a caller to claim
  const input: BulkInput = { ...asked, horizonEnd: await horizonEnd(ctx, propertyId) };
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
  const id = await writeReversibly(ctx, propertyId, plan.changes, "bulk", input, plan.inverse);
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
  const from = dates[0] ?? args.nowIso.slice(0, 10);
  const to = dates.at(-1) ?? from;
  const current = new Map<string, RestrictionValues>();
  for (const id of ratePlanIds)
    for (const c of await repo.rateCells(id, from, to)) current.set(`${id}|${c.date}`, c.values);
  const plan = planRateImport(
    {
      ...args,
      planLimits: await repo.priceLimits(propertyId),
      horizonEnd: await horizonEnd(ctx, propertyId),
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
  const input = { kind: "rate_import", rows: plan.cellCount, guardRails: args.guardRails ?? {} };
  const id = await writeReversibly(
    ctx,
    propertyId,
    plan.changes,
    "rate_import",
    input,
    plan.inverse,
  );
  return { ...summary, applied: true, id };
}

/** The furthest night the horizon job has seeded for this property. */
async function horizonEnd(ctx: ActorCtx, propertyId: string): Promise<string> {
  const [r] = await rawRows<{ horizon_end: string | null }>(
    ctx.tx,
    sql`select max(date)::text as horizon_end from availability_day where property_id = ${propertyId}`,
  );
  return r?.horizon_end ?? new Date().toISOString().slice(0, 10);
}

/** CAL-4 / BULK-2: take an operation back; the undo is itself a new, reversible operation. */
export async function undoOperation(
  ctx: ActorCtx,
  operationId: string,
  propertyId: string,
): Promise<{ cellCount: number; redoId: string; paused: boolean }> {
  const r = await undoBulkOperation(ctx.tx, ctx.orgId, {
    operationId,
    propertyId,
    ...(ctx.userId ? { userId: ctx.userId } : {}),
    nowMs: Date.now(),
  });
  if (r.ok) return { cellCount: r.cellCount, redoId: r.redoId, paused: r.paused };
  throw r.reason === "not_found"
    ? new HttpProblem(404, "not_found", "Operation not found")
    : new HttpProblem(409, "already_undone", "Operation already undone");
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
