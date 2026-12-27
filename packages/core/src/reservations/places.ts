/** Somewhere a stay could go: free on every night of it (spec 08 §8.4b). */
export interface FreePlace {
  roomTypeId: string;
  roomTypeTitle: string;
  propertyId: string;
  propertyTitle: string;
  city: string | null;
  maxOccupancy: number;
  /** How many of it are free on the tightest night. */
  left: number;
  /** What its own calendar asks for these nights; null when a night has no price. */
  priceMinor: number | null;
  currency: string;
}

export interface StayNeeds {
  propertyId: string;
  city: string | null;
  guests: number;
  /** What the guest pays for the room. */
  amountMinor: number;
  currency: string;
}

const town = (city: string | null): string | null => city?.trim().toLowerCase() || null;

/** How far the place's own price is from what the guest pays, as a share of it; null when unknown. */
function gap(stay: StayNeeds, place: FreePlace): number | null {
  if (place.priceMinor === null || place.currency !== stay.currency || stay.amountMinor <= 0)
    return null;
  return Math.abs(place.priceMinor - stay.amountMinor) / stay.amountMinor;
}

/**
 * The likely choice first: a bed for everyone, then the same property, then the same town, then the
 * price nearest to what the guest booked, so nobody ends up somewhere much smaller or much dearer.
 */
export function rankPlaces<P extends FreePlace>(stay: StayNeeds, places: readonly P[]): P[] {
  const home = town(stay.city);
  const score = (p: P): number[] => [
    p.maxOccupancy >= stay.guests ? 0 : 1,
    p.propertyId === stay.propertyId ? 0 : 1,
    home !== null && town(p.city) === home ? 0 : 1,
    gap(stay, p) ?? Number.POSITIVE_INFINITY,
  ];
  return places
    .map((place) => ({ place, score: score(place) }))
    .sort((a, b) => {
      const i = a.score.findIndex((x, at) => x !== b.score[at]);
      if (i >= 0) return a.score[i]! < b.score[i]! ? -1 : 1;
      return `${a.place.propertyTitle} ${a.place.roomTypeTitle}`.localeCompare(
        `${b.place.propertyTitle} ${b.place.roomTypeTitle}`,
      );
    })
    .map((x) => x.place);
}
