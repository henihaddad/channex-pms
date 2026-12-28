import { addDays, mondayIndex } from "./calendar-shared";

/** A stay, or closed nights, on one week of a month. */
export interface MonthBar<T> {
  item: T;
  /** The week it lies in, its first column (0 is Monday) and how many nights it covers there. */
  week: number;
  column: number;
  nights: number;
  /** 0, unless something else lies on the same night: two guests, or a guest in a closed night. */
  lane: number;
  /** Whether it begins or ends here, or goes on in the week or the month next to it. */
  starts: boolean;
  ends: boolean;
}

const daysFrom = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Half-open stays as bars on the weeks of a month, a piece per week (spec 06 CAL-9). */
export function monthBars<T extends { from: string; to: string }>(
  items: readonly T[],
  first: string,
  last: string,
): MonthBar<T>[] {
  const lead = mondayIndex(first);
  /** Per lane, the first night that is free again. */
  const lanes: string[] = [];
  const out: MonthBar<T>[] = [];
  const inOrder = [...items].sort((a, b) =>
    a.from !== b.from ? (a.from < b.from ? -1 : 1) : a.to < b.to ? 1 : -1,
  );
  for (const item of inOrder) {
    const lastNight = addDays(item.to, -1);
    if (lastNight < first || item.from > last || lastNight < item.from) continue;
    const at = lanes.findIndex((free) => free <= item.from);
    const lane = at < 0 ? lanes.length : at;
    lanes[lane] = item.to;
    const a = lead + daysFrom(first, item.from < first ? first : item.from);
    const b = lead + daysFrom(first, lastNight > last ? last : lastNight);
    for (let week = Math.floor(a / 7); week <= Math.floor(b / 7); week++) {
      const from = Math.max(a, week * 7);
      const to = Math.min(b, week * 7 + 6);
      out.push({
        item,
        week,
        column: from % 7,
        nights: to - from + 1,
        lane,
        starts: from === a && item.from >= first,
        ends: to === b && lastNight <= last,
      });
    }
  }
  return out;
}
