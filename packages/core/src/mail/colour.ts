/** Colours of a sender's own, kept readable whatever they picked (WCAG 1.4.3). */

/** `#rrggbb` in small letters from what a host typed ("#0AF", "0f766e"), or null. */
export function hexColour(raw: string | null | undefined): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((raw ?? "").trim());
  if (!m) return null;
  const h = m[1]!.toLowerCase();
  return `#${h.length === 3 ? [...h].map((c) => c + c).join("") : h}`;
}

function luminance(hex: string): number {
  const part = (i: number): number => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5);
}

/** The WCAG contrast of two `#rrggbb` colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const DARK = "#141716";

/** What to write in on that colour: white where it reads, else the dark ink, else plain black. */
export const inkOn = (hex: string): string =>
  ["#ffffff", DARK].find((ink) => contrast(ink, hex) >= 4.5) ?? "#000000";

/** Is this colour dark enough for text on white? */
export const readableOnWhite = (hex: string): boolean => contrast("#ffffff", hex) >= 4.5;

/** A colour part of the way to another: 0 keeps it, 1 is the other. */
function mix(from: string, to: string, share: number): string {
  const part = (hex: string, i: number): number => Number.parseInt(hex.slice(i, i + 2), 16);
  const at = (i: number): string =>
    Math.round(part(from, i) + (part(to, i) - part(from, i)) * share)
      .toString(16)
      .padStart(2, "0");
  return `#${at(1)}${at(3)}${at(5)}`;
}

/** The same colour, darkened in small steps until words in it read on that ground. */
function wordsOn(ground: string, hex: string): string {
  for (let step = 0; step < 20; step++) {
    const c = mix(hex, "#000000", step / 20);
    if (contrast(c, ground) >= 4.5) return c;
  }
  return "#000000";
}

/** What the pages guests see are painted with: buttons as the host picked, words that still read. */
export interface HostPalette {
  accent: string;
  /** Words on the accent. */
  ink: string;
  /** Words in the accent's colour on the page. */
  words: string;
  soft: string;
  softWords: string;
}

/** The page's own ground, the darkest thing words in the accent stand on. */
const PAGE = "#f4f5f4";

export function hostPalette(raw: string | null | undefined): HostPalette | null {
  const accent = hexColour(raw);
  if (!accent) return null;
  const soft = mix(accent, "#ffffff", 0.84);
  return {
    accent,
    ink: inkOn(accent),
    words: wordsOn(PAGE, accent),
    soft,
    softWords: wordsOn(soft, accent),
  };
}
