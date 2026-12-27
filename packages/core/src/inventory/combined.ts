import { computeAvailable } from "./ari.js";

/**
 * Combined listings (spec 06 §6.7b): a villa that is also sold as two apartments, or a family
 * suite made of two rooms next to each other. A stay in the whole takes its parts, and a stay
 * in any part takes the whole.
 */
export interface Part {
  wholeId: string;
  partId: string;
  /** How many rooms of the part one stay in the whole takes. */
  needs: number;
}

/** Why listings cannot be combined like this; null when they can. */
export type CombineProblem =
  /** A listing cannot be a part of itself. */
  | "itself"
  /** One level only: the whole is already a part of something, or a part already has parts. */
  | "nested"
  /** Asks for more rooms than the part has. */
  | "too_many"
  | "twice"
  | "nothing";

export function combineProblem(
  whole: string,
  parts: ReadonlyArray<{ partId: string; needs: number }>,
  /** What is combined already, this whole's own parts left out. */
  others: readonly Part[],
  rooms: ReadonlyMap<string, number>,
): CombineProblem | null {
  if (parts.length === 0) return "nothing";
  if (parts.some((p) => p.partId === whole)) return "itself";
  if (new Set(parts.map((p) => p.partId)).size !== parts.length) return "twice";
  if (others.some((o) => o.partId === whole)) return "nested";
  if (parts.some((p) => others.some((o) => o.wholeId === p.partId))) return "nested";
  if (parts.some((p) => p.needs < 1 || p.needs > (rooms.get(p.partId) ?? 0))) return "too_many";
  return null;
}

/**
 * Every listing whose availability can change when `id` changes: its parts, the wholes it
 * belongs to, and the other wholes that share a part with it.
 */
export function connectedListings(id: string, parts: readonly Part[]): string[] {
  const out = new Set([id]);
  const mine = parts.filter((p) => p.wholeId === id).map((p) => p.partId);
  // the other parts of a whole we belong to do not depend on us, only the whole does
  for (const p of parts)
    if (p.partId === id || mine.includes(p.partId)) out.add(p.wholeId).add(p.partId);
  return [...out];
}

/** Where to look up what a listing itself has taken on one night: bookings, closed nights, holds. */
export type OwnTaken = (listingId: string) => number;

/**
 * What is left of a listing on one night, counting what is taken in its parts and in the
 * wholes it belongs to. With no combination this is spec 03's INV-2, unchanged.
 */
export function availableOn(
  id: string,
  rooms: ReadonlyMap<string, number>,
  parts: readonly Part[],
  own: OwnTaken,
): { available: number; overbookedBy: number } {
  const alone = (listing: string) =>
    computeAvailable({
      countOfRooms: rooms.get(listing) ?? 0,
      booked:
        own(listing) +
        parts.reduce((n, p) => (p.partId === listing ? n + own(p.wholeId) * p.needs : n), 0),
      outOfOrder: 0,
      blocks: 0,
      keepBack: 0,
    });
  const mine = alone(id);
  let available = mine.available;
  for (const p of parts)
    if (p.wholeId === id)
      available = Math.min(available, Math.floor(alone(p.partId).available / p.needs));
  return { available, overbookedBy: mine.overbookedBy };
}
