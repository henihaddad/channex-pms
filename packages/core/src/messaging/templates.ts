import { GUIDE_VARIABLES, sectionSensitive, type PropertyGuide } from "../guides/index.js";
import type { MessageTemplate, TemplateContext } from "./types.js";

/** `{{section.key}}`, or the single-brace `{section.key}` the guide editor shows (spec 09 §9.3). */
const VAR = /\{\{\s*([a-z_]+)\.([a-z_]+)\s*\}\}|\{\s*([a-z_]+)\.([a-z_]+)\s*\}/g;

/**
 * Interpolate `{{section.key}}` (or `{section.key}`); unknown or empty variables are reported,
 * never silently blanked, and left in the text as they were written.
 */
export function interpolate(
  body: string,
  ctx: TemplateContext,
): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = body.replace(
    VAR,
    (m: string, s2?: string, k2?: string, s1?: string, k1?: string) => {
      const section = (s2 ?? s1)!;
      const key = (k2 ?? k1)!;
      const s = (ctx as unknown as Record<string, Record<string, unknown> | undefined>)[section];
      const v = s?.[key];
      if (v === undefined || v === null || v === "") {
        missing.push(`${section}.${key}`);
        return m;
      }
      return typeof v === "string"
        ? v
        : typeof v === "number" || typeof v === "boolean"
          ? String(v)
          : JSON.stringify(v);
    },
  );
  return { text, missing: [...new Set(missing)] };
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
