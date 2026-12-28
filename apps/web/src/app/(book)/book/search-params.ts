import { isDay } from "../../../lib/from-address";

export interface SearchParams {
  arrival?: string;
  departure?: string;
  adults?: string;
  children?: string;
  promo?: string;
  attributes?: string | string[];
  town?: string;
  embed?: string;
  error?: string;
}

export interface GuestSearch {
  arrival: string | null;
  departure: string | null;
  adults: number;
  children: number;
}

/** Nobody books a longer stay here, and a mistyped year must not count its way there. */
const LONGEST_DAYS = 366;

const whole = (raw: string | undefined, least: number, most: number, otherwise: number): number => {
  const n = /^\d{1,2}$/.test(raw ?? "") ? Number(raw) : Number.NaN;
  return n >= least && n <= most ? n : otherwise;
};

/**
 * What a guest looks for, read from the address: a date or a number that was cut off or mistyped
 * counts as not given, and so does a day of departure that is not behind the day of arrival.
 */
export function searchOf(sp: SearchParams): GuestSearch {
  const arrival = isDay(sp.arrival) ? sp.arrival : null;
  const nights =
    arrival !== null && isDay(sp.departure)
      ? (Date.parse(sp.departure) - Date.parse(arrival)) / 86_400_000
      : 0;
  return {
    arrival,
    departure: nights > 0 && nights <= LONGEST_DAYS ? sp.departure! : null,
    adults: whole(sp.adults, 1, 16, 2),
    children: whole(sp.children, 0, 12, 0),
  };
}

/** The address with something changed in it; `null` takes a part out. */
export function addressWith(
  sp: Record<string, string | string[] | undefined>,
  changes: Record<string, string | null>,
): string {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...sp, ...changes }))
    for (const one of Array.isArray(value) ? value : [value]) if (one) out.append(key, one);
  return `?${out.toString()}`;
}
