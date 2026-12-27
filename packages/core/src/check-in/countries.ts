import { ALLOGGIATI_STATES, ISO_COUNTRIES, SIBA_COUNTRIES } from "./codes.generated.js";
import type { Authority } from "./types.js";

const pairs = (text: string): ReadonlyMap<string, string> =>
  new Map(
    text
      .trim()
      .split(/\s+/)
      .map((x) => x.split(":") as [string, string]),
  );
const ISO = pairs(ISO_COUNTRIES);
const SIBA: ReadonlySet<string> = new Set(SIBA_COUNTRIES.trim().split(/\s+/));
const STATES = pairs(ALLOGGIATI_STATES);

/** ISO 3166-1 alpha-2, and Kosovo's `XK`. */
export const COUNTRIES: readonly string[] = [...ISO.keys()];
export const isCountry = (v: unknown): v is string => typeof v === "string" && ISO.has(v);
export const alpha3 = (country: string): string | null => ISO.get(country) ?? null;

/** SIBA's own table is ISO's three letters, but for Germany (`D`) and Kosovo (`RKS`). */
const SIBA_OWN: Readonly<Record<string, string>> = { DE: "D", XK: "RKS" };
export function sibaCountry(country: string): string | null {
  const code = SIBA_OWN[country] ?? ISO.get(country);
  return code !== undefined && SIBA.has(code) ? code : null;
}

export const alloggiatiState = (country: string): string | null => STATES.get(country) ?? null;

const BY_COUNTRY: Readonly<Record<string, Authority>> = {
  PT: "siba",
  ES: "ses",
  IT: "alloggiati",
  FR: "police_form",
};
/** Who hears of the guests of a listing, or `null` where nobody does or we do not know the rule. */
export const authorityOf = (country: string | null | undefined): Authority | null =>
  BY_COUNTRY[(country ?? "").toUpperCase()] ?? null;

const HOME: Readonly<Record<Authority, string>> = {
  siba: "PT",
  ses: "ES",
  alloggiati: "IT",
  police_form: "FR",
};
export const countryOf = (authority: Authority): string => HOME[authority];

/** Whether a country can be written down for an authority at all. */
export function knownTo(authority: Authority | null, country: string): boolean {
  if (authority === "siba") return sibaCountry(country) !== null;
  if (authority === "alloggiati") return alloggiatiState(country) !== null;
  return alpha3(country) !== null;
}
