import { LocalDate } from "../shared/local-date.js";
import type { RestrictionValues } from "../inventory/ari.js";
import type {
  PricingGuardRails,
  RailBreach,
  RateImportInput,
  RateImportPlan,
  RateImportProvider,
  RateImportRow,
  RefusedRow,
} from "./types.js";

const HOLD_HOURS = 48;

const cellKey = (ratePlanId: string, date: string): string => `${ratePlanId}|${date}`;

/** Only the fields that changed, so the push carries exactly the delta. */
function diff(before: RestrictionValues, after: RestrictionValues): RestrictionValues {
  const out: RestrictionValues = {};
  for (const k of Object.keys(after) as (keyof RestrictionValues)[])
    if (JSON.stringify(after[k]) !== JSON.stringify(before[k]))
      (out as Record<string, unknown>)[k] = after[k];
  return out;
}

/** The previous value of every changed field; applying it is the undo. */
function inverse(before: RestrictionValues, after: RestrictionValues): RestrictionValues {
  const out: RestrictionValues = {};
  for (const k of new Set([...Object.keys(after), ...Object.keys(before)]) as Set<
    keyof RestrictionValues
  >)
    if (JSON.stringify(after[k]) !== JSON.stringify(before[k]) && before[k] !== undefined)
      (out as Record<string, unknown>)[k] = before[k];
  return out;
}

/**
 * Dry run an import (spec 06 §6.5b): what each recommendation would do, what the guard
 * rails refuse and why, and the inverse that undoes the lot.
 *
 * Nothing is clamped. A price outside the floor or ceiling, or a move larger than the
 * configured maximum, is refused with a reason (YR-2) — a manager reads the list and
 * decides, rather than discovering later that an engine's bad day was quietly flattened
 * into something plausible.
 */
export function planRateImport(
  input: RateImportInput,
  current: ReadonlyMap<string, RestrictionValues>,
): RateImportPlan {
  const plan: RateImportPlan = {
    changes: [],
    inverse: [],
    cellCount: 0,
    refused: [],
    overridden: [],
    unmapped: [],
    held: [],
    replaced: [],
    outsideHorizon: [],
    samples: [],
  };
  const refused: RefusedRow[] = [];
  const overridden: RefusedRow[] = [];
  const unmapped: RateImportRow[] = [];
  const held: RateImportRow[] = [];
  const replaced: RateImportRow[] = [];
  const outside: RateImportRow[] = [];
  const railsFor = (ratePlanId: string): PricingGuardRails => {
    const own = input.planLimits?.get(ratePlanId);
    return {
      ...input.guardRails,
      floorMinor: own?.floorMinor ?? input.guardRails?.floorMinor ?? null,
      ceilingMinor: own?.ceilingMinor ?? input.guardRails?.ceilingMinor ?? null,
    };
  };
  const holdMs = (input.holdHours ?? HOLD_HOURS) * 3_600_000;
  const now = Date.parse(input.nowIso);
  const today = input.nowIso.slice(0, 10);

  for (const row of input.rows) {
    const ratePlanId = input.mapping.get(row.listingRef);
    if (!ratePlanId) {
      unmapped.push(row);
      continue;
    }
    if (row.date > input.horizonEnd || row.date < today) {
      outside.push(row);
      continue;
    }
    const before = current.get(cellKey(ratePlanId, row.date)) ?? {};
    const after: RestrictionValues = { ...before, rate: row.priceMinor };
    if (row.minStay !== undefined && row.minStay !== null) after.minStay = row.minStay;
    const delta = diff(before, after);
    // the night is so already: there is nothing to refuse, to hold back or to write
    if (Object.keys(delta).length === 0) continue;

    // YR-5: a human edited this cell recently, so automation does not fight them. A
    // timestamp in the future (clock skew) holds the cell too: erring toward the human is
    // the only safe direction here.
    const editedAt = input.manualEditedAt?.get(cellKey(ratePlanId, row.date));
    const byHand = editedAt !== undefined && now - Date.parse(editedAt) < holdMs;
    if (byHand && !input.replaceHeld) {
      held.push(row);
      continue;
    }

    // YR-2: absolute guard rails, refused with a reason rather than clamped
    const reason = railBreach(row.priceMinor, before.rate, railsFor(ratePlanId));
    if (reason && !input.override) {
      refused.push({ row, reason });
      continue;
    }
    if (reason) overridden.push({ row, reason });
    if (byHand) replaced.push(row);

    plan.changes.push({ ratePlanId, date: row.date, values: delta });
    plan.inverse.push({ ratePlanId, date: row.date, values: inverse(before, after) });
    plan.cellCount += 1;
    if (plan.samples.length < 5) plan.samples.push({ ratePlanId, date: row.date, before, after });
  }

  plan.refused = refused;
  plan.overridden = overridden;
  plan.unmapped = unmapped;
  plan.held = held;
  plan.replaced = replaced;
  plan.outsideHorizon = outside;
  return plan;
}

/** Which rail a price breaks, or `null` when it is inside all of them. */
export function railBreach(
  priceMinor: number,
  currentMinor: number | undefined,
  rails: RateImportInput["guardRails"] = {},
): RailBreach | null {
  if (priceMinor < 0) return { kind: "negative" };
  if (rails.floorMinor != null && priceMinor < rails.floorMinor)
    return { kind: "floor", limitMinor: rails.floorMinor };
  if (rails.ceilingMinor != null && priceMinor > rails.ceilingMinor)
    return { kind: "ceiling", limitMinor: rails.ceilingMinor };
  if (rails.maxChangeBps != null && currentMinor !== undefined && currentMinor > 0) {
    const moveBps = Math.round((Math.abs(priceMinor - currentMinor) * 10_000) / currentMinor);
    if (moveBps > rails.maxChangeBps)
      return { kind: "move", moveBps, limitBps: rails.maxChangeBps };
  }
  return null;
}

/**
 * Pull a window from a configured engine and plan it. The window is clamped to the seeded
 * horizon so an engine that offers three years of prices does not ask us to write cells
 * that do not exist.
 */
export async function importRates(
  provider: RateImportProvider,
  args: {
    propertyRef: string;
    from: string;
    to: string;
  } & Omit<RateImportInput, "rows">,
  current: ReadonlyMap<string, RestrictionValues>,
): Promise<RateImportPlan & { provider: string; fetched: number }> {
  const to = args.to > args.horizonEnd ? args.horizonEnd : args.to;
  const rows = LocalDate.parse(args.from).isAfter(LocalDate.parse(to))
    ? []
    : await provider.fetchRates({ propertyRef: args.propertyRef, from: args.from, to });
  const plan = planRateImport({ ...args, rows }, current);
  return { ...plan, provider: provider.name, fetched: rows.length };
}
