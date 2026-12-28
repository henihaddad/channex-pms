import { computeAvailable } from "./ari.js";

/**
 * Combined units (spec 06 §6.2a): one place sold in more than one way. "Whole villa" is made of
 * "Upstairs" and "Garden flat": selling the villa uses both, selling either closes the villa.
 * Nothing here knows whether the parts are rooms of one property or listings of their own.
 */
export interface RoomTypePart {
  /** What is sold as a whole. */
  wholeId: string;
  /** One of the things it is made of. */
  partId: string;
  /** How many of that part one of the whole takes. */
  units: number;
}

export interface SharedType {
  id: string;
  /** How many of it exist. */
  count: number;
  /** How many of it are booked, held or blocked, sold as itself. */
  used: number;
}

export interface SharedNight {
  available: number;
  /** How many more of it would be for sale had nothing it shares rooms with been sold. */
  taken: number;
  /** How many more were sold than exist, counting what was sold through a whole. */
  overbookedBy: number;
}

/** Every type that one sale of `id` can open or close, itself included. */
export function familyOf(parts: readonly RoomTypePart[], id: string): string[] {
  const family = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of parts)
      if (family.has(p.wholeId) !== family.has(p.partId)) {
        family.add(p.wholeId).add(p.partId);
        grew = true;
      }
  }
  return [...family];
}

/** What one sale of `id` takes, itself first: `{villa: 1, upstairs: 1, garden: 1}`. */
export function takenBy(parts: readonly RoomTypePart[], id: string): Map<string, number> {
  const out = new Map<string, number>();
  const add = (type: string, units: number, above: readonly string[]): void => {
    if (above.includes(type)) throw new Error(`${type} is made of itself`);
    out.set(type, (out.get(type) ?? 0) + units);
    for (const p of parts) if (p.wholeId === type) add(p.partId, units * p.units, [...above, type]);
  };
  add(id, 1, []);
  return out;
}

/** The types whose sales stand in the way of a sale of `id`: they take something it takes. */
export function competingWith(parts: readonly RoomTypePart[], id: string): string[] {
  const mine = takenBy(parts, id);
  return familyOf(parts, id).filter(
    (other) => other !== id && [...takenBy(parts, other).keys()].some((t) => mine.has(t)),
  );
}

/**
 * What is left to sell on one night, for every type at once. A type can be sold as long as it and
 * everything it is made of exist often enough, whichever way those were sold. Without parts this
 * is `computeAvailable`, type by type.
 */
export function sharedAvailability(
  types: readonly SharedType[],
  parts: readonly RoomTypePart[],
): Map<string, SharedNight> {
  const known = new Set(types.map((t) => t.id));
  const linked = parts.filter((p) => known.has(p.wholeId) && known.has(p.partId));
  const takes = new Map(types.map((t) => [t.id, takenBy(linked, t.id)]));
  const load = new Map<string, number>();
  for (const t of types)
    for (const [id, units] of takes.get(t.id)!) load.set(id, (load.get(id) ?? 0) + t.used * units);
  const own = new Map(
    types.map((t) => [
      t.id,
      computeAvailable({
        countOfRooms: t.count,
        booked: load.get(t.id) ?? 0,
        outOfOrder: 0,
        blocks: 0,
        keepBack: 0,
      }),
    ]),
  );
  return new Map(
    types.map((t) => {
      const available = Math.min(
        ...[...takes.get(t.id)!].map(([id, units]) => Math.floor(own.get(id)!.available / units)),
      );
      return [
        t.id,
        {
          available,
          taken: Math.max(0, t.count - t.used) - available,
          overbookedBy: own.get(t.id)!.overbookedBy,
        },
      ];
    }),
  );
}

export type PartProblem =
  /** A unit cannot be part of itself. */
  | "itself"
  /** Already part of it, directly. */
  | "already"
  /** The part is made of the whole. */
  | "circle"
  /** The whole would need more of something than there is, so it could never be sold. */
  | "never";

/** Why these parts cannot make up the whole, or null when they can. */
export function partProblem(
  parts: readonly RoomTypePart[],
  candidate: RoomTypePart,
  counts: ReadonlyMap<string, number>,
): PartProblem | null {
  if (candidate.wholeId === candidate.partId) return "itself";
  if (parts.some((p) => p.wholeId === candidate.wholeId && p.partId === candidate.partId))
    return "already";
  if (takenBy(parts, candidate.partId).has(candidate.wholeId)) return "circle";
  const next = [...parts, candidate];
  // the new part is taken by the whole and by everything the whole itself belongs to
  for (const id of familyOf(next, candidate.wholeId)) {
    const takes = takenBy(next, id);
    if (!takes.has(candidate.partId)) continue;
    for (const [type, units] of takes)
      if (type !== id && units > (counts.get(type) ?? 0)) return "never";
  }
  return null;
}
