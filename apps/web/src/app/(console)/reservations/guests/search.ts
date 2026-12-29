import { countryName } from "@/lib/format";

const fold = (x: string) =>
  x
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();

/**
 * "Name or country": part of a name, or a country, by its two letters or by how its name begins
 * in the reader's language. Accents and capitals do not count.
 */
export function matchesGuest(
  g: { name: string; country: string | null },
  asked: string,
  locale: string,
): boolean {
  const q = fold(asked);
  if (fold(g.name).includes(q)) return true;
  if (!g.country) return false;
  return fold(g.country) === q || fold(countryName(g.country, locale)).startsWith(q);
}
