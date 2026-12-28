import { GUIDE_VARIABLES } from "../guides/index.js";
import { addressLine, type PostalAddress } from "../shared/address.js";
import { amountText, writtenLocale } from "../shared/amount-text.js";
import type { MessageTemplate, TemplateAmount, TemplateContext } from "./types.js";

/** `{{section.key}}`, or the single-brace `{section.key}` the guide editor shows (spec 09 §9.3). */
const VAR = /\{\{\s*([a-z_]+)\.([a-z_]+)\s*\}\}|\{\s*([a-z_]+)\.([a-z_]+)\s*\}/g;

/** What can stand behind a variable: words, a number, an amount, the parts of an address. */
type TemplateValue = string | number | TemplateAmount | PostalAddress;

const isAmount = (v: TemplateValue): v is TemplateAmount => typeof v === "object" && "minor" in v;

/** "Sunday 4 October 2026", and with the hour at the place when the value is a moment. */
function dayText(value: string, locale: string, timezone: string): string | null {
  const night = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (!night && !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)) return null;
  const at = new Date(night ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(at.getTime())) return null;
  return new Intl.DateTimeFormat(writtenLocale(locale), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    ...(night
      ? { timeZone: "UTC" }
      : { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }),
  }).format(at);
}

/** A value as people write it in the language of the template around it. */
function written(section: string, v: TemplateValue, locale: string, timezone: string): string {
  if (typeof v === "number") return String(v);
  if (typeof v === "string")
    return section === "booking" || section === "access" ? (dayText(v, locale, timezone) ?? v) : v;
  return isAmount(v) ? amountText(v.minor, v.currency, locale) : addressLine(v, locale);
}

/**
 * Interpolate `{{section.key}}` (or `{section.key}`); unknown or empty variables are reported,
 * never silently blanked, and left in the text as they were written. Dates and amounts are
 * written out in `locale`, the language the template is in.
 */
export function interpolate(
  body: string,
  ctx: TemplateContext,
  locale = "en",
): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = body.replace(
    VAR,
    (m: string, s2?: string, k2?: string, s1?: string, k1?: string) => {
      const section = (s2 ?? s1)!;
      const key = (k2 ?? k1)!;
      const s = (
        ctx as unknown as Record<string, Record<string, TemplateValue | null> | undefined>
      )[section];
      const v = s?.[key];
      const says =
        v === undefined || v === null ? "" : written(section, v, locale, ctx.timezone ?? "UTC");
      if (says) return says;
      missing.push(`${section}.${key}`);
      return m;
    },
  );
  return { text, missing: [...new Set(missing)] };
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
] as const;

/**
 * Variables a template may use, for the editor's help panel. The guide's own variables
 * come from `GUIDE_VARIABLES` rather than being spelled again here, so a section added
 * to the guide is offered in the editor the same day (spec 10 §10.6b).
 */
export const TEMPLATE_VARIABLES: readonly string[] = [...STAY_VARIABLES, ...GUIDE_VARIABLES];
