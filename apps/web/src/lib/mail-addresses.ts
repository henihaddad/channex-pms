import { isMailAddress } from "@pms/core";

/** More people than this read a mailing list. */
export const MOST_ADDRESSES = 20;

/**
 * The addresses somebody typed, whatever stands between them: commas, semicolons, spaces or lines,
 * because lists are pasted from everywhere. `refused` are the ones that cannot be written to.
 */
export function addressesIn(text: string): { good: string[]; refused: string[] } {
  const typed = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
  const good = typed.filter((x) => isMailAddress(x));
  return { good, refused: typed.filter((x) => !good.includes(x)) };
}
