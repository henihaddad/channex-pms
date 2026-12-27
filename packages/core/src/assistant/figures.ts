import { readTime } from "../triage/service.js";

/**
 * The numbers in a text, in one spelling: a wrong hour or a wrong price is the mistake a guest acts
 * on, so whatever a model writes is compared with what it was given (spec 09 §9.3a).
 */

const digits = (s: string): string =>
  s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

/** "13:30", "1.30 pm", "13h30", "14 Uhr": an hour, with whatever says that it is one. */
const HOUR =
  /(?<![\d.,/-])\d{1,2}\s?(?:[:h.]\s?[0-5]\d(?:\s?(?:am|pm|a\.m\.?|p\.m\.?))?|\s?(?:am|pm|a\.m\.?|p\.m\.?|h|uhr|uur|heures?|horas?|ore)(?!\p{L}))(?![\d/])/giu;
const NUMBER = /\d{1,3}(?:[.,'\s]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\d+(?:[.,]\d{1,2})?(?!\d)|\d+/gu;

export interface Figure {
  /** As it stands in the text, to show to a person. */
  shown: string;
  /** Comparable: "13:30" for an hour, digits and a decimal point for the rest. */
  key: string;
}

/** 1.234,50 · 1,234.50 · 1 234,5 → 1234.5; 24.12 stays a number like any other. */
function plain(raw: string): string {
  const s = raw.replace(/[\s']/gu, "");
  const decimal = /[.,](\d{1,2})$/u.exec(s);
  const whole = (decimal ? s.slice(0, -decimal[0].length) : s).replace(/[.,]/gu, "");
  const cents = decimal ? decimal[1]!.replace(/0+$/u, "") : "";
  return `${whole.replace(/^0+(?=\d)/u, "")}${cents ? `.${cents}` : ""}`;
}

export function figuresIn(text: string): Figure[] {
  const out: Figure[] = [];
  let rest = digits(text);
  rest = rest.replace(HOUR, (m) => {
    const time = readTime(m);
    if (!time) return m;
    out.push({ shown: m.trim(), key: time });
    return " · ";
  });
  for (const m of rest.matchAll(NUMBER)) out.push({ shown: m[0].trim(), key: plain(m[0]) });
  return out;
}

/** Single digits are words as often as facts ("2 minutes", "1 night"): only the rest is worth a look. */
const matters = (f: Figure): boolean => f.key.includes(":") || Number(f.key) >= 10;

/** Numbers a draft states that nothing it was given says. */
export function strayFigures(draft: string, sources: readonly string[]): string[] {
  const known = new Set(sources.flatMap((s) => figuresIn(s).map((f) => f.key)));
  // "15" in a source covers "15:00" in the draft and the other way round
  const covers = (f: Figure): boolean =>
    known.has(f.key) ||
    (f.key.endsWith(":00") && known.has(String(Number(f.key.slice(0, 2))))) ||
    (/^\d{1,2}$/u.test(f.key) && known.has(`${f.key.padStart(2, "0")}:00`));
  return [
    ...new Set(
      figuresIn(draft)
        .filter((f) => matters(f) && !covers(f))
        .map((f) => f.shown),
    ),
  ];
}

/** Numbers that a translation changed, lost or added. */
export const changedFigures = (from: string, to: string): string[] => [
  ...new Set([...strayFigures(from, [to]), ...strayFigures(to, [from])]),
];
