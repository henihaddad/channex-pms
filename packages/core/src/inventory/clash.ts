import { byText } from "../shared/sort.js";
import { takenBy, type RoomTypePart } from "./shared.js";

/**
 * Double bookings (spec 06 §6.2b): which stays want the same rooms on the same nights, and which of
 * them has to go elsewhere. Rooms held for a guest at the checkout do not count: nobody has booked.
 */
export interface PlacedStay {
  id: string;
  roomTypeId: string;
  /** The nights slept, as dates. */
  nights: readonly string[];
}

/** Units out of use on a night: blocked, or out of order. */
export interface ClosedUnits {
  roomTypeId: string;
  date: string;
  units: number;
}

export interface DoubleBooking {
  /** `stays`: sold more often than there are rooms. `closed`: sold, and the room is out of use. */
  kind: "stays" | "closed";
  /** Everyone who wants the rooms there are not enough of, in the order they were given. */
  stayIds: string[];
  /** The nights that are short, first to last. */
  nights: string[];
  /** How many too many on the worst night. */
  by: number;
  /** Move any one of these elsewhere and it is solved. Empty when it takes more than one. */
  solvedBy: string[];
}

export interface PlaceState {
  types: ReadonlyArray<{ id: string; count: number }>;
  parts: readonly RoomTypePart[];
  stays: readonly PlacedStay[];
  closed: readonly ClosedUnits[];
}

interface Shortage {
  kind: DoubleBooking["kind"];
  date: string;
  by: number;
  stays: PlacedStay[];
}

type Takes = ReadonlyMap<string, ReadonlyMap<string, number>>;

export function doubleBookings({ types, parts, stays, closed }: PlaceState): DoubleBooking[] {
  const known = new Set(types.map((t) => t.id));
  const linked = parts.filter((p) => known.has(p.wholeId) && known.has(p.partId));
  const takes: Takes = new Map(types.map((t) => [t.id, takenBy(linked, t.id)]));
  const short = shortages(types, takes, stays, closed);
  const out: DoubleBooking[] = [];
  for (const kind of ["stays", "closed"] as const)
    for (const group of together(short.filter((s) => s.kind === kind))) {
      const wanting = new Set(group.flatMap((s) => s.stays.map((x) => x.id)));
      const those = stays.filter((s) => wanting.has(s.id));
      const nights = [...new Set(group.map((s) => s.date))].sort(byText);
      // everybody around on these nights, for whatever these guests need
      const around = stays.filter((s) => s.nights.some((n) => nights.includes(n)));
      const needed = types.filter((t) => those.some((s) => takes.get(s.roomTypeId)?.has(t.id)));
      out.push({
        kind,
        stayIds: those.map((s) => s.id),
        nights,
        by: Math.max(...group.map((s) => s.by)),
        solvedBy: those
          .map((s) => s.id)
          .filter((id) => {
            const without = around.filter((s) => s.id !== id);
            return !shortages(needed, takes, without, closed).some(
              (s) =>
                s.kind === kind &&
                nights.includes(s.date) &&
                s.stays.some((x) => wanting.has(x.id)),
            );
          }),
      });
    }
  return out.sort((a, b) => a.nights[0]!.localeCompare(b.nights[0]!));
}

/** Every night on which one of `types` is wanted more often than it is there, and by whom. */
function shortages(
  types: PlaceState["types"],
  takes: Takes,
  stays: readonly PlacedStay[],
  closed: readonly ClosedUnits[],
): Shortage[] {
  const byNight = new Map<string, PlacedStay[]>();
  for (const s of stays)
    for (const date of s.nights) byNight.set(date, [...(byNight.get(date) ?? []), s]);
  const out: Shortage[] = [];
  for (const [date, there] of byNight) {
    const shut = closed.filter((c) => c.date === date);
    for (const { id, count } of types) {
      const of = (type: string): number => takes.get(type)?.get(id) ?? 0;
      const wanting = there.filter((s) => of(s.roomTypeId) > 0);
      if (wanting.length === 0) continue;
      const over = wanting.reduce((n, s) => n + of(s.roomTypeId), 0) - count;
      const overClosed = over + shut.reduce((n, c) => n + c.units * of(c.roomTypeId), 0);
      if (over > 0) out.push({ kind: "stays", date, by: over, stays: wanting });
      else if (overClosed > 0) out.push({ kind: "closed", date, by: overClosed, stays: wanting });
    }
  }
  return out;
}

/** Shortages that have a stay in common are one problem to solve. */
function together(short: readonly Shortage[]): Shortage[][] {
  let groups: Shortage[][] = [];
  for (const s of short) {
    const ids = new Set(s.stays.map((x) => x.id));
    const touches = (g: Shortage[]): boolean => g.some((o) => o.stays.some((x) => ids.has(x.id)));
    const joined = groups.filter(touches).flat();
    groups = [...groups.filter((g) => !touches(g)), [...joined, s]];
  }
  return groups;
}
