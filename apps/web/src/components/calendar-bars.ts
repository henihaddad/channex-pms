import { stayFits } from "@pms/core";
import type { Values } from "@/components/calendar-shared";

/** Anything that lies across nights: a stay, a block, nights sold through another listing. */
export interface Span {
  from: string;
  /** Exclusive: the day of departure. */
  to: string;
}

/**
 * Bars that want the same nights lie above each other, so that a double booking shows everybody in
 * it. `of` is how many share the height of the row; one is the usual case.
 */
export function inLanes<T extends Span>(
  bars: readonly T[],
): Array<{ bar: T; lane: number; of: number }> {
  const out: Array<{ bar: T; lane: number; of: number }> = [];
  let group: Array<{ bar: T; lane: number }> = [];
  /** Until when each lane is taken. */
  let until: string[] = [];
  const close = () => {
    for (const g of group) out.push({ ...g, of: until.length });
    group = [];
    until = [];
  };
  for (const bar of [...bars].sort(
    (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  )) {
    if (until.every((d) => d <= bar.from)) close();
    const free = until.findIndex((d) => d <= bar.from);
    const lane = free === -1 ? until.length : free;
    until[lane] = bar.to;
    group.push({ bar, lane });
  }
  close();
  return out;
}

/** Longer runs of free nights always have room for somebody. */
const GAP_MAX = 14;

/**
 * Free nights nobody can book: shut in between two taken ones, under rules no stay inside them
 * meets (the opportunities centre finds the same ones and offers a way out, spec 11 §11.8).
 * `null` is a taken night; the answer is how many nights the gap has, for each position in one.
 * A run at the edge of the screen does not count, because what comes after it is not known here,
 * unless it starts today (`startsShut`): yesterday is over.
 */
export function shutIn(
  nights: ReadonlyArray<Values | null>,
  startsShut = false,
): Map<number, number> {
  const out = new Map<number, number>();
  let from: number | null = null;
  nights.forEach((v, i) => {
    if (v !== null) {
      from ??= i;
      return;
    }
    if (
      from !== null &&
      (from > 0 || startsShut) &&
      i - from <= GAP_MAX &&
      !anyFits(nights, from, i)
    )
      for (let k = from; k < i; k++) out.set(k, i - from);
    from = null;
  });
  return out;
}

function anyFits(nights: ReadonlyArray<Values | null>, from: number, to: number): boolean {
  for (let a = from; a < to; a++)
    for (let length = 1; a + length <= to; length++) if (stayFits(nights, a, length)) return true;
  return false;
}
