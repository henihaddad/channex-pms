import { fold } from "./fold";
import { countryName } from "./format";

/**
 * Whether something typed names a country, given by its two letters: those letters, or how a word of
 * its name begins in the reader's language ("reunion" for La Réunion). Accents and capitals do not
 * count.
 */
export function namesCountry(typed: string, locale: string): (code: string) => boolean {
  const said = fold(typed);
  return (code) =>
    fold(code) === said ||
    (said.length > 2 && ` ${fold(countryName(code, locale))}`.includes(` ${said}`));
}
