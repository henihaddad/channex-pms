import {
  nightsOnOffer,
  openDirect,
  type BookingRules,
  type NightOnOffer,
  type OpenNights,
  type RoomUse,
} from "./booking-rules.js";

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

/** A night of one way to sell a place, with what the other ways took of it. */
export interface SharedNight extends NightOnOffer {
  /** How many more of it would be free had nothing it shares rooms with been sold or closed. */
  taken: number;
}

/**
 * The nights of one type, counted with everything it shares rooms with (INV-2, spec 06 §6.2a). It
 * can be sold as long as it and everything it is made of are there often enough, whichever way
 * those were sold, held or closed; the nights it stays free between two guests count the guests of
 * the other ways too. `use` has every type of the family. A type that shares nothing is
 * `nightsOnOffer` and no more.
 */
export function sharedNights(q: {
  id: string;
  use: ReadonlyMap<string, RoomUse>;
  parts: readonly RoomTypePart[];
  rules: BookingRules;
  open: OpenNights;
  from: string;
  to: string;
}): SharedNight[] {
  const nights = (use: RoomUse) => nightsOnOffer(use, q.rules, q.open, q.from, q.to);
  const alone = nights(q.use.get(q.id)!);
  const linked = q.parts.filter((p) => q.use.has(p.wholeId) && q.use.has(p.partId));
  const family = familyOf(linked, q.id);
  if (family.length === 1) return alone.map((n) => ({ ...n, taken: 0 }));
  const takes = new Map(family.map((id) => [id, takenBy(linked, id)]));
  // itself first, then what it is made of: each with everybody who sleeps in it
  const needs = [...takes.get(q.id)!].map(([id, units]) => ({
    units,
    nights: nights(
      together(
        q.use.get(id)!,
        family.flatMap((by) => {
          const n = takes.get(by)!.get(id) ?? 0;
          return by === id || n === 0 ? [] : [{ by, use: q.use.get(by)!, units: n }];
        }),
      ),
    ),
  }));
  return alone.map((own, i) => {
    const most = (left: (n: NightOnOffer) => number): number =>
      Math.min(...needs.map((x) => Math.floor(left(x.nights[i]!) / x.units)));
    const available = most((n) => n.available);
    const shut = own.why === "notice" || own.why === "window";
    const kept = shut ? own.kept : available - most(openDirect);
    return {
      ...own,
      available,
      overbookedBy: needs[0]!.nights[i]!.overbookedBy,
      taken: own.available - available,
      kept,
      why: shut ? own.why : kept > 0 ? "preparation" : null,
    };
  });
}

/**
 * What uses the rooms of a type when others sell them too. Which unit a guest of another listing
 * takes, nobody knows; a unit of theirs that is closed for two reasons is still closed once.
 */
function together(
  own: RoomUse,
  others: ReadonlyArray<{ by: string; use: RoomUse; units: number }>,
): RoomUse {
  return {
    rooms: own.rooms,
    outOfOrder: others.reduce((n, o) => n + o.use.outOfOrder * o.units, own.outOfOrder),
    stays: [
      ...own.stays,
      ...others.flatMap((o) =>
        o.use.stays.map((s) => ({
          nights: s.nights,
          unitId: null,
          rooms: (s.rooms ?? 1) * o.units,
        })),
      ),
    ],
    blocks: [
      ...own.blocks,
      ...others.flatMap((o) =>
        o.use.blocks.flatMap((b) =>
          Array.from({ length: o.units }, (_, i) => ({
            from: b.from,
            to: b.to,
            unitId: b.unitId && `${o.by} ${b.unitId} ${String(i)}`,
          })),
        ),
      ),
    ],
  };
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
