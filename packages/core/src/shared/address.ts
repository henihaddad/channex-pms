/** Where the postal code is written after the town: "Leeds LS1 4AP", not "LS1 4AP Leeds". */
const CODE_LAST: ReadonlySet<string> = new Set([
  "AU",
  "CA",
  "GB",
  "HK",
  "ID",
  "IE",
  "IN",
  "NZ",
  "SG",
  "TH",
  "US",
  "ZA",
]);

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * An address the way it is written on an envelope: "Rua Garrett 12, 1200-204 Lisboa". The parts
 * come from a JSON column, whose order says nothing about how a person reads them.
 */
export function addressLine(address: Readonly<Record<string, unknown>> | null | undefined): string {
  const { street, postcode, city, country, ...other } = address ?? {};
  const town = CODE_LAST.has(text(country).toUpperCase())
    ? [text(city), text(postcode)]
    : [text(postcode), text(city)];
  return [text(street), ...Object.values(other).map(text), town.filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
}
