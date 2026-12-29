import {
  NO_RESTRICTION,
  RESTRICTION_FIELDS,
  stated,
  type RateCell,
  type RestrictionField,
  type RestrictionValues,
} from "./ari.js";

/**
 * What one write changed on one night (spec 06 CAL-8): what each value was and what it became, for
 * the values that really moved. `null` stands for a night without a price.
 */
export type CellChange = {
  [F in RestrictionField]?: [
    was: NonNullable<RestrictionValues[F]> | null,
    became: NonNullable<RestrictionValues[F]> | null,
  ];
};

/**
 * What a night says in one field, however it was written down. A rule nobody ever set and one that
 * says nothing are the same to a guest; a night without a minimum of its own for arriving has its
 * minimum stay.
 */
function says(values: RestrictionValues, field: RestrictionField): unknown {
  const own = values[field] ?? null;
  if (own !== null || field === "rate" || field === "rates") return own;
  return field === "minStayArrival" || field === "minStayThrough"
    ? (values.minStay ?? NO_RESTRICTION.minStay)
    : NO_RESTRICTION[field];
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What moved between two states of a night; null when a guest would not notice. */
export function cellChange(before: RestrictionValues, after: RestrictionValues): CellChange | null {
  const out: Record<string, [unknown, unknown]> = {};
  for (const f of RESTRICTION_FIELDS) {
    // said by neither: a minimum for arriving that only follows the minimum stay is not told twice
    if ((before[f] ?? null) === null && (after[f] ?? null) === null) continue;
    const [was, became] = [says(before, f), says(after, f)];
    if (!same(was, became)) out[f] = [was, became];
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * The values that put a night back to what it was before a change, whatever has been done to it
 * since. Null when it says so already, and when it had no price before: a night on sale has one.
 */
export function putBack(change: CellChange, now: RestrictionValues): RestrictionValues | null {
  if (change.rate?.[0] === null || change.rates?.[0] === null) return null;
  const values = stated(Object.fromEntries(Object.entries(change).map(([f, [was]]) => [f, was])));
  return cellChange(now, { ...now, ...values }) === null ? null : values;
}

/** Whether a night still says all that a change made of it, so that nobody has decided otherwise. */
export const stillSo = (change: CellChange, now: RestrictionValues): boolean =>
  Object.entries(change).every(([f, [, became]]) => same(says(now, f as RestrictionField), became));

export interface TakenBack {
  /** What to write to have the nights as they were before. */
  nights: Array<{ date: string; values: RestrictionValues }>;
  /** Nights to come that stay as they are: somebody changed them since, or they had no price. */
  kept: number;
  /** Nights that are over. */
  over: number;
}

/**
 * A whole write taken back: every night to come that still says what the write made of it. What
 * somebody decided about a night since is theirs, and stays. With `only`, that one night goes back
 * whatever has been done to it since: whoever asks has it in front of them.
 */
export function takeBack(
  nights: Readonly<Record<string, CellChange>>,
  now: ReadonlyMap<string, RestrictionValues>,
  today: string,
  only?: string,
): TakenBack {
  const out: TakenBack = { nights: [], kept: 0, over: 0 };
  for (const [date, change] of Object.entries(nights)) {
    if (only !== undefined && date !== only) continue;
    const current = now.get(date) ?? {};
    const values = date === only || stillSo(change, current) ? putBack(change, current) : null;
    if (date < today) out.over += 1;
    else if (values === null) out.kept += 1;
    else out.nights.push({ date, values });
  }
  out.nights.sort((a, b) => (a.date < b.date ? -1 : 1));
  return out;
}

/**
 * The same for a write over several rate plans, from the cells it wrote and what they said before.
 * `now` is keyed `plan|date`; `kept` counts nights, not cells.
 */
export function takeBackCells(
  wrote: readonly RateCell[],
  before: readonly RateCell[],
  now: ReadonlyMap<string, RestrictionValues>,
  today: string,
): { cells: RateCell[]; kept: number } {
  const key = (c: Pick<RateCell, "ratePlanId" | "date">) => `${c.ratePlanId}|${c.date}`;
  const was = new Map(before.map((c) => [key(c), c.values]));
  const kept = new Set<string>();
  const cells = wrote.flatMap((c): RateCell[] => {
    const change = cellChange(was.get(key(c)) ?? {}, { ...was.get(key(c)), ...c.values });
    if (!change || c.date < today) return [];
    const at = new Map([[c.date, now.get(key(c)) ?? {}]]);
    const [back] = takeBack({ [c.date]: change }, at, today).nights;
    if (!back) kept.add(c.date);
    return back ? [{ ratePlanId: c.ratePlanId, ...back }] : [];
  });
  return { cells, kept: kept.size };
}
