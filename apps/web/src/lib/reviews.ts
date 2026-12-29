/** Answered here or on the channel itself; one that is on its way counts, one that failed does not. */
const ANSWERED: ReadonlySet<string> = new Set(["responded", "queued"]);

/** How many of the reviews that can have an answer have one (spec 09 §9.7). A rating without words cannot. */
export function repliesOf(reviews: ReadonlyArray<{ responseState: string }>): {
  of: number;
  answered: number;
} {
  const can = reviews.filter((r) => r.responseState !== "not_supported");
  return { of: can.length, answered: can.filter((r) => ANSWERED.has(r.responseState)).length };
}
