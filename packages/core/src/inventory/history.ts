import {
  NO_RULE,
  RESTRICTION_FIELDS,
  settled,
  type RestrictionField,
  type RestrictionValues,
} from "./ari.js";

/**
 * What one write changed on one night (CAL-8): what each value was and what it became, for the
 * values that really moved. `null` stands for "nothing set": no price, or an arrival rule that
 * leaves the word to the plain minimum stay.
 */
export type NightChange = {
  [F in RestrictionField]?: [
    before: NonNullable<RestrictionValues[F]> | null,
    after: NonNullable<RestrictionValues[F]> | null,
  ];
};

/** A rule nobody ever set and a rule that says nothing are the same to a guest: neither changed. */
const meaning = (values: RestrictionValues, field: RestrictionField): unknown =>
  values[field] ?? (NO_RULE as RestrictionValues)[field] ?? null;

export function nightChange(
  before: RestrictionValues,
  after: RestrictionValues,
): NightChange | null {
  const out: Record<string, [unknown, unknown]> = {};
  for (const f of RESTRICTION_FIELDS) {
    const was = meaning(before, f);
    const is = meaning(after, f);
    if (JSON.stringify(was) !== JSON.stringify(is)) out[f] = [was, is];
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** The values that put a night back to what it was before this change. */
export function beforeChange(change: NightChange): RestrictionValues {
  return settled(Object.fromEntries(Object.entries(change).map(([f, [was]]) => [f, was])));
}

/** Whether a night already says what it said before the change, so there is nothing to put back. */
export const alreadyBack = (change: NightChange, now: RestrictionValues): boolean =>
  nightChange(now, { ...now, ...beforeChange(change) }) === null;
