/**
 * The addresses somebody typed, whatever stands between them: commas, semicolons, spaces or lines,
 * because lists are pasted from everywhere. `refused` are the ones that cannot be written to.
 */
export function addressesIn(text: string): { good: string[]; refused: string[] } {
  const typed = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
  const good = typed.filter(isAddress);
  return { good, refused: typed.filter((x) => !good.includes(x)) };
}

/** Somebody, one "@", and a domain with a dot in it; whether it exists only a letter can tell. */
function isAddress(text: string): boolean {
  const [name, domain, ...more] = text.split("@");
  if (!name || !domain || more.length > 0 || /[<>"()]/.test(text)) return false;
  const parts = domain.split(".");
  return parts.length > 1 && parts.every(Boolean);
}
