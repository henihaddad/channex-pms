import type { GuestCopy } from "@pms/db";

interface UnderName {
  name: string;
  emails: string[];
  phones: string[];
  countries: string[];
  languages: string[];
}

/**
 * Each name a guest booked under once, with everything known under it. A channel lends an address
 * for every stay, and a list that repeats the name each time reads like a list of people.
 */
export function underNames(known: GuestCopy["known"]): UnderName[] {
  const names = new Map<string, UnderName>();
  for (const { name, email, phone, country, language } of known) {
    const one = names.get(name) ?? { name, emails: [], phones: [], countries: [], languages: [] };
    names.set(name, one);
    note(one.emails, email);
    note(one.phones, phone);
    note(one.countries, country);
    note(one.languages, language);
  }
  return [...names.values()];
}

const note = (to: string[], said: string | null): void => {
  if (said && !to.includes(said)) to.push(said);
};
