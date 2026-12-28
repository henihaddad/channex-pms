/**
 * A guest in a narrow column: "Emma W.", "Sanne de V.". The small words before a surname stay, so
 * the initial is the one the name is filed under. The only name somebody has is written out: an
 * initial alone says nothing.
 */
export function shortName(first: string, last: string): string {
  const words = last.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return first;
  if (!first.trim()) return words.join(" ");
  const capital = words.findIndex((w) => /^\p{Lu}/u.test(w));
  const at = Math.max(0, capital);
  const [initial = ""] = words[at] ?? "";
  return [first, ...words.slice(0, at), `${initial}.`].filter(Boolean).join(" ");
}
