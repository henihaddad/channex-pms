import { writtenLocale } from "./amount-text.js";

/** A place's address as it is stored: named parts, in no order (Postgres sorts the keys itself). */
export type PostalAddress = Readonly<Record<string, string | null | undefined>>;

/** Where people write the town before the postcode ("London SW1A 1AA"); elsewhere it follows it. */
const TOWN_FIRST = new Set(
  "AE AU BR CA CO GB HK ID IE IN JO JP KE LB LK MU MX NZ OM PE PH QA SA SG TH TR US VN ZA".split(
    " ",
  ),
);

const ARABIC = /\p{Script=Arabic}/u;

/** The country's name in the letters the address is written in, so that the line reads one way. */
function countryName(code: string, address: string, locale: string): string {
  const reader = writtenLocale(locale);
  const latin = /^Latn$/.test(new Intl.Locale(reader).maximize().script ?? "Latn");
  const language = ARABIC.test(address) ? "ar" : latin ? reader : "en";
  try {
    return new Intl.DisplayNames([language], { type: "region" }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/**
 * An address in one line, as it is written on an envelope: "Rua dos Remédios 41, 1100-442 Lisbon,
 * Portugal". For a guest to read, to show to a driver, and to paste into a map.
 */
export function addressLine(address: PostalAddress | null | undefined, locale: string): string {
  const { street, postcode, city, country, ...more } = Object.fromEntries(
    Object.entries(address ?? {}).map(([k, v]) => [k, (v ?? "").trim()]),
  ) as Record<string, string | undefined>;
  const code = country && /^[a-z]{2}$/i.test(country) ? country.toUpperCase() : null;
  const town = (code && TOWN_FIRST.has(code) ? [city, postcode] : [postcode, city])
    .filter(Boolean)
    .join(" ");
  const local = [street, ...Object.values(more), town].filter(Boolean);
  const land = code ? countryName(code, local.join(" "), locale) : country;
  return [...local, land].filter(Boolean).join(ARABIC.test(local.join(" ")) ? "، " : ", ");
}
