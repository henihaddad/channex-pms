import { askedDates, type DatesProblem, type SearchQuery } from "@pms/core";
import type { SearchParams } from "./search-form";

export const MAX_PETS = 4;

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

const count = (text: string | undefined, otherwise: number, most: number): number => {
  const n = Number.parseInt(text ?? "", 10);
  return Number.isNaN(n) ? otherwise : Math.min(most, Math.max(0, n));
};

/**
 * What a guest's form or link asks for, `today` being the day at the place. Links are cut short,
 * typed over and kept for years: nothing in one of them breaks a page.
 */
export function askedStay(
  sp: SearchParams,
  today: string,
): {
  adults: number;
  children: number;
  pets: number;
  /** What to search for, once there are two dates that can be. */
  q: (SearchQuery & { pets: number }) | null;
  problem: DatesProblem | null;
} {
  const { dates, problem } = askedDates(one(sp.arrival), one(sp.departure), today);
  const party = {
    adults: Math.max(1, count(one(sp.adults), 2, 30)),
    children: count(one(sp.children), 0, 20),
    pets: count(one(sp.pets), 0, MAX_PETS),
  };
  return {
    ...party,
    q: dates ? { ...dates, ...party, promoCode: one(sp.promo) ?? null } : null,
    problem,
  };
}
