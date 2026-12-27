/** A run of free nights between two stays that no guest can book (spec 06 CAL-13). */
export interface UnsellableGap {
  /** First free night. */
  from: string;
  /** Last free night. */
  to: string;
  nights: number;
  /** The shortest stay the rules ask for on these nights. */
  minStay: number;
}

export interface GapNight {
  date: string;
  /** Open and not booked. */
  free: boolean;
  minStay: number;
  closedToArrival?: boolean;
}

/**
 * Gaps shorter than the minimum stay. A guest may arrive on any night of the gap, so a gap is
 * lost only when none of its nights can start a stay that ends in time. A run that touches the
 * first or the last night given is not a gap: nobody knows yet how long it is.
 */
export function unsellableGaps(nights: readonly GapNight[]): UnsellableGap[] {
  const out: UnsellableGap[] = [];
  let i = 0;
  while (i < nights.length) {
    if (!nights[i]!.free) {
      i++;
      continue;
    }
    let j = i;
    while (j < nights.length && nights[j]!.free) j++;
    const run = nights.slice(i, j);
    const sells = run.some((n, k) => !n.closedToArrival && n.minStay <= run.length - k);
    if (i > 0 && j < nights.length && !sells)
      out.push({
        from: run[0]!.date,
        to: run.at(-1)!.date,
        nights: run.length,
        minStay: Math.min(...run.map((n) => n.minStay)),
      });
    i = j;
  }
  return out;
}

/** The minimum stay that opens a gap: its own length, or less where the rules already ask less. */
export const gapMinStay = (gapNights: number, minStay: number): number =>
  Math.max(1, Math.min(gapNights, minStay));
