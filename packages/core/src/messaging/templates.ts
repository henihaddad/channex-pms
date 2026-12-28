import { GUIDE_VARIABLES, sectionSensitive, type PropertyGuide } from "../guides/index.js";
import { trimEndOf, trimStartOf } from "../shared/text.js";
import type { MessageTemplate, TemplateContext } from "./types.js";

/** `{{section.key}}`, or the single-brace `{section.key}` the guide editor shows (spec 09 §9.3). */
const VAR = /\{\{\s*([a-z_]+)\.([a-z_]+)\s*\}\}|\{\s*([a-z_]+)\.([a-z_]+)\s*\}/g;

/** Stands where a part was left out, until the gap around it is closed. */
const GONE = "\uE000";
/** What such a gap is made of. A space that must not break belongs to the words. */
const GAP = " \t\n";

/** A piece of a message: the host's words, or a value that took the place of a variable. */
export interface FilledPiece {
  text: string;
  /** `section.key` of the variable that stood here. */
  variable?: string;
  /** Nothing is known for it, and the variable is still in the text as it was written. */
  open?: true;
}

export interface FilledText {
  pieces: readonly FilledPiece[];
  /** Variables without a value, but for the ones whose part of the text was left out. */
  missing: string[];
  leftOut: string[];
}

function filledIn(ctx: TemplateContext, section: string, key: string): string | null {
  const s = (ctx as unknown as Record<string, Record<string, unknown> | undefined>)[section];
  const v = s?.[key];
  if (v === undefined || v === null || v === "") return null;
  return typeof v === "string"
    ? v
    : typeof v === "number" || typeof v === "boolean"
      ? String(v)
      : JSON.stringify(v);
}

function fillWords(words: string, ctx: TemplateContext): FilledPiece[] {
  const out: FilledPiece[] = [];
  let from = 0;
  for (const m of words.matchAll(VAR)) {
    if (m.index > from) out.push({ text: words.slice(from, m.index) });
    from = m.index + m[0].length;
    const section = m[1] ?? m[3]!;
    const key = m[2] ?? m[4]!;
    const variable = `${section}.${key}`;
    const value = filledIn(ctx, section, key);
    out.push(value === null ? { text: m[0], variable, open: true } : { text: value, variable });
  }
  if (from < words.length) out.push({ text: words.slice(from) });
  return out;
}

const openIn = (pieces: readonly FilledPiece[]): string[] => [
  ...new Set(pieces.flatMap((p) => (p.open && p.variable ? [p.variable] : []))),
];

const lines = (gap: string): number => gap.split("\n").length - 1;

/** What stays of the white space around a part that was left out: a line of its own goes with it. */
function closeGap(before: string, after: string, next: string): string {
  if (lines(before) > 0 && lines(after) > 0) return lines(before) < lines(after) ? after : before;
  if (lines(before) > 0) return before;
  if (lines(after) > 0) return after;
  return /[.,;:!?…)]/.test(next) ? "" : before || after;
}

/** Takes the marks away, and closes the gap around each of them. */
function closeGaps(text: string): string {
  const [first = "", ...rest] = text.split(GONE);
  let out = first;
  rest.forEach((part, i) => {
    const words = trimStartOf(part, GAP);
    // nothing but white space up to the next one that was left out: it is one gap
    if (words === "" && i < rest.length - 1) return;
    const before = trimEndOf(out, GAP);
    const gap =
      before === "" || words === ""
        ? ""
        : closeGap(out.slice(before.length), part.slice(0, part.length - words.length), words[0]!);
    out = before + gap + words;
  });
  return out;
}

/** `[[ … ]]` around words that only make sense when what they mention is known. */
function eachPart(body: string, put: (part: string) => string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = body.indexOf("[[", at);
    const close = open < 0 ? -1 : body.indexOf("]]", open + 2);
    if (close < 0) return out + body.slice(at);
    out += body.slice(at, open) + put(body.slice(open + 2, close));
    at = close + 2;
  }
}

/**
 * Puts the values of a stay into a text (spec 09 §9.3). A variable without a value is reported
 * and stays in the text as it was written, never silently blank. Words between `[[` and `]]` are
 * left out as a whole then, and so is the gap they would leave.
 */
export function fillIn(body: string, ctx: TemplateContext): FilledText {
  const leftOut: string[] = [];
  const words = eachPart(body, (part) => {
    const open = openIn(fillWords(part, ctx));
    leftOut.push(...open);
    return open.length > 0 ? GONE : part;
  });
  const pieces = fillWords(closeGaps(words), ctx);
  return { pieces, missing: openIn(pieces), leftOut: [...new Set(leftOut)] };
}

/** `fillIn` as one text. */
export function interpolate(
  body: string,
  ctx: TemplateContext,
): { text: string; missing: string[] } {
  const { pieces, missing } = fillIn(body, ctx);
  return { text: pieces.map((p) => p.text).join(""), missing };
}

/** The variables a text uses, as `section.key`. */
export function variablesIn(body: string): readonly string[] {
  return [...new Set([...body.matchAll(VAR)].map((m) => `${m[1] ?? m[3]!}.${m[2] ?? m[4]!}`))];
}

/**
 * The variables that tell a guest how to get in: the code, the unit's own instructions, and
 * whatever the guide keeps back until shortly before arrival, but for the Wi-Fi. A text that
 * uses one waits with the door code (spec 10 §10.6a).
 */
export function wayInVariables(
  guides: ReadonlyArray<Pick<PropertyGuide, "sections">>,
): readonly string[] {
  const kept = guides.flatMap((g) =>
    g.sections.filter((s) => s.kind !== "wifi" && sectionSensitive(s)).map((s) => s.kind),
  );
  return ["access.code", "unit.access_instructions", ...new Set(kept.map((k) => `guide.${k}`))];
}

/** Locale variant auto-selected from the guest's language, then the org default, then anything. */
export function pickVariant(
  variants: readonly MessageTemplate[],
  guestLanguage: string | null | undefined,
  fallbackLocale = "en",
): MessageTemplate | null {
  const lang = (guestLanguage ?? "").slice(0, 2).toLowerCase();
  return (
    variants.find((v) => v.locale === lang) ??
    variants.find((v) => v.locale === fallbackLocale) ??
    variants[0] ??
    null
  );
}

const PROMO = [
  /\b\d{1,2}\s?%\s?(off|discount)\b/i,
  /\bpromo\s?code\b/i,
  /\bbook direct\b/i,
  /\bspecial offer\b/i,
  /\bnewsletter\b/i,
  /\bunsubscribe\b/i,
  /\bdiscount\b/i,
];

/** AUTO-7: OTA threads are for the reservation; obvious marketing patterns get a warning in the editor and block OTA sends. */
export function promotionalWarnings(body: string): string[] {
  return PROMO.filter((re) => re.test(body)).map(
    (re) => `looks promotional: ${re.source.replace(/\\b/g, "")}`,
  );
}

const STAY_VARIABLES = [
  "guest.first_name",
  "guest.last_name",
  "booking.arrival",
  "booking.departure",
  "booking.nights",
  "booking.total",
  "booking.reference",
  "booking.balance",
  "unit.name",
  "unit.wifi_name",
  "unit.wifi_password",
  "unit.access_instructions",
  "property.name",
  "property.address",
  "property.check_in_time",
  "property.check_out_time",
  "property.contact_phone",
  "access.code",
  "access.valid_from",
  "access.valid_to",
  "stay.offers",
  "stay.page",
  "stay.check_in",
  "stay.pay",
] as const;

/**
 * Variables a template may use, for the editor's help panel. The guide's own variables
 * come from `GUIDE_VARIABLES` rather than being spelled again here, so a section added
 * to the guide is offered in the editor the same day (spec 10 §10.6b).
 */
export const TEMPLATE_VARIABLES: readonly string[] = [...STAY_VARIABLES, ...GUIDE_VARIABLES];
