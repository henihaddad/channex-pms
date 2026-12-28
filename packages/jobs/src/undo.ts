import { Id, restoredBasis, type BasedRateCell, type RestrictionValues } from "@pms/core";
import { DrizzlePropertyRepository, DrizzleYieldRepository, type Tx } from "@pms/db";
import { queueAriPush } from "./ari-events.js";

export type UndoResult =
  | {
      ok: true;
      cellCount: number;
      redoId: string;
      /** The operation was a run of the pricing rules, which now only suggest on this listing. */
      paused: boolean;
    }
  | { ok: false; reason: "not_found" | "already_undone" };

/**
 * CAL-4 / BULK-2: write back the recorded inverse of an operation; the undo is itself a new,
 * reversible operation. A night an edit took from the pricing rules goes back under them. Undoing
 * a run of the rules also pauses them on that listing: they would only do it again (spec 06 §6.5).
 */
export async function undoBulkOperation(
  tx: Tx,
  orgId: string,
  input: { operationId: string; propertyId: string; userId?: string; nowMs: number },
): Promise<UndoResult> {
  const { operationId, propertyId, userId } = input;
  const repo = new DrizzlePropertyRepository(tx, orgId);
  const op = await repo.getBulkOperation(operationId);
  if (!op || op.propertyId !== propertyId) return { ok: false, reason: "not_found" };
  if (op.state === "undone") return { ok: false, reason: "already_undone" };
  const now = await repo.snapshot(op.inverse);
  const back = op.inverse.map((c, i): BasedRateCell => ({
    ...c,
    basis: restoredBasis(
      c.basis,
      now[i]!.basis,
      Object.keys(c.values) as (keyof RestrictionValues)[],
    ),
  }));
  await repo.applyRateCells(propertyId, back, "undo", userId);
  await repo.markBulkUndone(operationId);
  const redoId = Id.next();
  await repo.insertBulkOperation({
    id: redoId,
    propertyId,
    input: { kind: "undo", of: operationId },
    cellCount: op.inverse.length,
    inverse: now,
    ...(userId ? { createdBy: userId } : {}),
  });
  const paused = (op.input as { kind?: string } | null)?.kind === "yield_rule";
  if (paused) await new DrizzleYieldRepository(tx, orgId).setMode([propertyId], "suggest");
  await queueAriPush(tx, orgId, propertyId, input.nowMs, "undo");
  return { ok: true, cellCount: op.inverse.length, redoId, paused };
}
