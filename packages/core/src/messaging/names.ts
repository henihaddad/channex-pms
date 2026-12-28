/** Half a name: "Abdul" alone calls nobody, "Abdul Rahman" does. */
const HALF_NAMES: ReadonlySet<string> = new Set([
  ..."abd abdul abdel abdal abou abu ibn umm".split(" "),
  "عبد",
  "أبو",
  "ابو",
  "أم",
  "ابن",
]);
const WORD = /^\p{L}[\p{L}\p{M}'’.-]*$/u;

/**
 * "MARIE-CLAIRE" and "o'brien" are how a form was filled in, not how the name is written. Two
 * capitals are somebody's initials.
 */
function asWritten(word: string): string {
  const capitals = word === word.toUpperCase();
  if (word !== word.toLowerCase() && !(capitals && word.length > 2)) return word;
  return word.toLowerCase().replace(/(^|[-'’.])(\p{L})/gu, (_, before: string, letter: string) => {
    return before + letter.toUpperCase();
  });
}

/**
 * What to call a guest by, from the name their channel gave: the given name as it is written, or
 * its first word where the channel puts the whole name in one box. Null for "Guest", a phone
 * number and whatever else is no name: then a greeting goes without one.
 */
export function givenName(name: string | null | undefined, surname?: string | null): string | null {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || !words.every((w) => WORD.test(w))) return null;
  if (/^(guest|unknown)$/i.test(words[0]!)) return null;
  const own = surname?.trim()
    ? words
    : words.slice(0, HALF_NAMES.has(words[0]!.toLowerCase()) ? 2 : 1);
  return own.map(asWritten).join(" ");
}
