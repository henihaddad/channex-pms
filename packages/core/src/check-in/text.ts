/** Letters no accent can be taken off from. */
const LIGATURES: Readonly<Record<string, string>> = {
  Æ: "AE",
  Œ: "OE",
  Ø: "O",
  Ł: "L",
  Đ: "D",
  Ð: "D",
  Þ: "TH",
  Ħ: "H",
  Ŋ: "N",
};

/**
 * Typographic apostrophes and dashes as the keyboard writes them, Arabic, Persian and full-width
 * digits as 0 to 9, runs of spaces as one. What is no character at all goes: half of an emoji, or
 * a control code that would make a file the authority cannot open.
 */
export const tidy = (text: string): string =>
  text
    .replace(/[^\P{C}\s\u200C\u200D]/gu, "")
    .replace(/[\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19]/g, (d) => String(d.charCodeAt(0) & 15))
    .replace(/[\u2018\u2019\u02BB\u02BC\u0060\u00B4]/g, "'")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Capitals without accents, as on the line a passport is read by. `null` when the text has
 * letters of another alphabet: nobody but the guest knows how the passport spells them.
 */
export function plainCapitals(text: string): string | null {
  const out = tidy(text)
    .toUpperCase()
    .replace(/[ÆŒØŁĐÐÞĦŊ]/g, (c) => LIGATURES[c] ?? c)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "");
  return /\p{L}/u.test(out.replace(/[A-Z]/g, "")) ? null : out;
}

/** What is left of `plainCapitals` when only some characters may stay. */
export const only = (text: string, allowed: RegExp): string =>
  (plainCapitals(text) ?? "").replace(allowed, " ").replace(/\s+/g, " ").trim();

/** A document number without the spaces, dots and dashes people write into it. */
export const documentKey = (number: string): string =>
  (plainCapitals(number) ?? "").replace(/[^A-Z0-9]/g, "");

export const isLatin = (text: string): boolean =>
  !/\p{L}/u.test(text.replace(/\p{Script=Latin}/gu, ""));
