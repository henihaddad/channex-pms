import { LocalDate } from "../shared/local-date.js";
import type { PlacedStay } from "./clash.js";
import { competingWith, takenBy, type RoomTypePart } from "./shared.js";

/** What the calendar says about one type on one night (`availability_day`). */
export interface NightLeft {
  roomTypeId: string;
  date: string;
  /** How many more of it would be for sale had nothing it shares rooms with been sold. */
  taken: number;
  /** How many more were sold than exist. */
  overbooked: number;
}

/** Nights in a row that others took, and whose stays or blocks took them. */
export interface TakenRun {
  from: string;
  /** Exclusive. */
  to: string;
  /** Everybody in it, first come first. */
  by: string[];
}

/**
 * When a place could not be sold because others sold its rooms, or was sold although they had
 * (spec 06 §6.2a, §6.2b), as the bars its calendar shows: one for as long as the same people are
 * there, a new one when they have all changed. Somebody in a linked place who takes nothing away,
 * because there is another room like it, is not on it.
 */
export function takenRuns(i: {
  id: string;
  parts: readonly RoomTypePart[];
  nights: readonly NightLeft[];
  /** Everybody in the family of `id`, its own guests included; a block is a stay as well. */
  stays: readonly PlacedStay[];
}): TakenRun[] {
  const takes = takenBy(i.parts, i.id);
  const rivals = new Set(competingWith(i.parts, i.id));
  const sold = new Set(i.stays.filter((s) => s.roomTypeId === i.id).flatMap((s) => s.nights));
  const short = new Set(
    i.nights.filter((n) => n.overbooked > 0 && takes.has(n.roomTypeId)).map((n) => n.date),
  );
  const there = new Map<string, string[]>();
  for (const s of i.stays)
    if (rivals.has(s.roomTypeId))
      for (const d of s.nights) there.set(d, [...(there.get(d) ?? []), s.id]);

  const out: TakenRun[] = [];
  const own = i.nights.filter((n) => n.roomTypeId === i.id);
  for (const n of [...own].sort((a, b) => a.date.localeCompare(b.date))) {
    const by = there.get(n.date) ?? [];
    const away = n.taken > 0 || (sold.has(n.date) && short.has(n.date));
    if (!away || by.length === 0) continue;
    const to = LocalDate.parse(n.date).plusDays(1).toString();
    const last = out.at(-1);
    if (last && last.to === n.date && by.some((id) => last.by.includes(id))) {
      last.to = to;
      last.by.push(...by.filter((id) => !last.by.includes(id)));
    } else out.push({ from: n.date, to, by: [...by] });
  }
  return out;
}
