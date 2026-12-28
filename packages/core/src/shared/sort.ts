/**
 * The order of the characters themselves, for ids, keys and ISO dates: the same on every machine and
 * in every language, which `localeCompare` is not. Names somebody reads are sorted with a locale.
 */
export function byText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
