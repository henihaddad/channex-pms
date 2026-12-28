import { TEMPLATE_FIELDS } from "@pms/core";

/**
 * A text with fields as people read it: "Hi [First name]" for `Hi {{guest.first_name}}`, and
 * "[Parking, if any]" for `{{guide.parking?}}`. The host reads and types words; what is kept is
 * the field, so that a text means the same whatever language the console is in.
 */
export interface FieldWords {
  /** "First name" for `guest.first_name`. */
  label: (field: string) => string;
  /** "Parking" → "Parking, if any". */
  ifAny: (label: string) => string;
}

export const ALL_FIELDS: readonly string[] = Object.values(TEMPLATE_FIELDS).flat();
/** The guide has the Wi-Fi too, and either name finds it. */
const SAME: Readonly<Record<string, string>> = {
  "guide.wifi_name": "unit.wifi_name",
  "guide.wifi_password": "unit.wifi_password",
};

/** The name a field goes by here. */
export const plainField = (name: string): string => SAME[name] ?? name;

const STORED = /\{\{\s*([a-z_]+\.[a-z_]+)\s*(\?)?\s*\}\}|\{\s*([a-z_]+\.[a-z_]+)\s*(\?)?\s*\}/g;
const WORDS = /\[([^[\]\n]{1,80})\]/g;

const plain = (s: string): string => s.trim().replace(/\s+/g, " ").toLocaleLowerCase();

/** `{{guest.first_name}}` → `[First name]`; a field nobody knows stays as it stands. */
export function toWords(text: string, w: FieldWords): string {
  return text.replace(
    STORED,
    (all: string, a?: string, qa?: string, b?: string, qb?: string): string => {
      const name = (a ?? b)!;
      const field = plainField(name);
      if (!ALL_FIELDS.includes(field)) return all;
      const label = w.label(field);
      return `[${(qa ?? qb) ? w.ifAny(label) : label}]`;
    },
  );
}

/** What every word in brackets stands for: `parking, if any` → `{{guide.parking?}}`. */
function vocabulary(w: FieldWords): Map<string, string> {
  const all = new Map<string, string>();
  for (const field of ALL_FIELDS) {
    const label = w.label(field);
    all.set(plain(label), `{{${field}}}`);
    all.set(plain(w.ifAny(label)), `{{${field}?}}`);
  }
  return all;
}

/** `[First name]` → `{{guest.first_name}}`; other words in brackets are only words. */
export function fromWords(text: string, w: FieldWords): string {
  const known = vocabulary(w);
  return text.replace(WORDS, (all: string, word: string) => known.get(plain(word)) ?? all);
}

export interface Piece {
  text: string;
  /** `field`: filled in for every guest. `unknown`: in brackets, and nothing we know. */
  kind: "text" | "field" | "unknown";
}

/** The parts of a text in words, to colour the fields in it. */
export function pieces(text: string, w: FieldWords): Piece[] {
  const known = vocabulary(w);
  const out: Piece[] = [];
  let from = 0;
  for (const m of text.matchAll(WORDS)) {
    if (m.index > from) out.push({ text: text.slice(from, m.index), kind: "text" });
    out.push({ text: m[0], kind: known.has(plain(m[1]!)) ? "field" : "unknown" });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from), kind: "text" });
  return out;
}

/** A written text whose empty fields are still in it, in parts: `{{guide.parking}}` → "Parking". */
export function gaps(text: string, w: FieldWords): Array<{ text: string; missing: boolean }> {
  const out: Array<{ text: string; missing: boolean }> = [];
  let from = 0;
  for (const m of text.matchAll(STORED)) {
    if (m.index > from) out.push({ text: text.slice(from, m.index), missing: false });
    const name = (m[1] ?? m[3])!;
    const field = plainField(name);
    out.push({ text: ALL_FIELDS.includes(field) ? w.label(field) : field, missing: true });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from), missing: false });
  return out;
}
