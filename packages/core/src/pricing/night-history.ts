import type { RestrictionValues } from "../inventory/ari.js";

/** How a value came to change: by a person on the calendar, in bulk, from a file, or by smart pricing. */
export type NightChangeHow =
  "manual" | "bulk" | "import" | "accepted" | "autopilot" | "released" | "undo";

/** A recorded calendar operation, as far as one night of one rate plan is concerned. */
export interface NightOperation {
  at: string;
  /** Who did it; null for the system. */
  by: string | null;
  input: unknown;
  /** The values the operation replaced on this night. */
  before: Readonly<Partial<Record<keyof RestrictionValues, unknown>>>;
}

export interface NightChange {
  at: string;
  by: string | null;
  how: NightChangeHow;
  changes: Array<{ key: keyof RestrictionValues; from: unknown; to: unknown }>;
}

export function changeHow(input: unknown): NightChangeHow {
  const i = (input ?? {}) as { kind?: string; how?: string };
  switch (i.kind) {
    case "cell_edit":
      return "manual";
    case "rate_import":
      return "import";
    case "smart_pricing":
      return i.how === "accepted" ? "accepted" : "autopilot";
    case "smart_pricing_off":
      return "released";
    case "undo":
      return "undo";
    default:
      return "bulk";
  }
}

/**
 * What happened to a night, newest first (spec 06 CAL-8). An operation keeps only the values it
 * replaced, so what it wrote is read from the operation after it, and for the newest from the
 * night as it is now. An operation that left a value as it was says nothing about it.
 */
export function nightHistory(
  now: Readonly<RestrictionValues>,
  operations: readonly NightOperation[],
): NightChange[] {
  const value: Partial<Record<keyof RestrictionValues, unknown>> = { ...now };
  const out: NightChange[] = [];
  for (const op of [...operations].sort((a, b) => b.at.localeCompare(a.at))) {
    const changes: NightChange["changes"] = [];
    for (const key of Object.keys(op.before) as (keyof RestrictionValues)[]) {
      const from = op.before[key] ?? null;
      const to = value[key] ?? null;
      if (from !== to) changes.push({ key, from, to });
      value[key] = from;
    }
    if (changes.length > 0) out.push({ at: op.at, by: op.by, how: changeHow(op.input), changes });
  }
  return out;
}
