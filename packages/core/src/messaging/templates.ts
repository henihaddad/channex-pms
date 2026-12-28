import { GUIDE_VARIABLES } from "../guides/index.js";
import { addressLine, type PostalAddress } from "../shared/address.js";
import { amountText, writtenLocale } from "../shared/amount-text.js";
import { readLanguages, type Reads } from "../shared/reads.js";
import { withoutEnding } from "../shared/trim.js";
import { plainDate } from "../shared/typography.js";
import { doorCodesText } from "../operations/way-in.js";
import type { AutomationRule, TemplateAmount, TemplateContext } from "./types.js";

/**
 * `{{section.key}}`, or the single-brace `{section.key}` the guide editor shows (spec 09 §9.3).
 * With a question mark, `{{guide.parking?}}`, the line around it is left out when there is nothing
 * to say.
 */
const FIELD =
  /\{\{\s*([a-z_]+)\.([a-z_]+)\s*(?:(\?)\s*)?\}\}|\{\s*([a-z_]+)\.([a-z_]+)\s*(?:(\?)\s*)?\}/g;

export interface TextField {
  /** `guide.parking` */
  name: string;
  optional: boolean;
}

const fieldOf = (m: readonly (string | undefined)[]): TextField => ({
  name: `${(m[1] ?? m[4])!}.${(m[2] ?? m[5])!}`,
  optional: (m[3] ?? m[6]) === "?",
});

/** The fields of a text, each once; one that is needed anywhere is needed. */
export function fieldsOf(body: string): TextField[] {
  const found = new Map<string, boolean>();
  for (const m of body.matchAll(FIELD)) {
    const f = fieldOf(m);
    found.set(f.name, (found.get(f.name) ?? true) && f.optional);
  }
  return [...found].map(([name, optional]) => ({ name, optional }));
}

/** What can stand behind a field: words, a number, an amount, the parts of an address. */
type TemplateValue = string | number | TemplateAmount | PostalAddress;

const isAmount = (v: TemplateValue): v is TemplateAmount => typeof v === "object" && "minor" in v;

/** "Sunday 4 October 2026", and with the hour at the place when the value is a moment. */
function dayText(value: string, locale: string, timezone: string): string | null {
  const night = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (!night && !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)) return null;
  const at = new Date(night ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(at.getTime())) return null;
  return plainDate(
    new Intl.DateTimeFormat(writtenLocale(locale), {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      ...(night
        ? { timeZone: "UTC" }
        : { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }),
    }),
    at,
  );
}

/** A value as people write it in the language of the text around it; empty when there is none. */
function written(name: string, ctx: TemplateContext, locale: string): string {
  if (name === "access.code") return doorCodesText(ctx.access?.codes ?? [], locale);
  const [section, key] = name.split(".") as [string, string];
  const v = (ctx as unknown as Record<string, Record<string, TemplateValue | null> | undefined>)[
    section
  ]?.[key];
  if (v === undefined || v === null) return "";
  if (typeof v === "number") return String(v);
  if (typeof v === "string")
    return section === "booking" || section === "access"
      ? (dayText(v, locale, ctx.timezone ?? "UTC") ?? v)
      : v;
  return isAmount(v) ? amountText(v.minor, v.currency, locale) : addressLine(v, locale);
}

const NAMES: ReadonlySet<string> = new Set(["guest.first_name", "guest.last_name"]);

/**
 * Write a text for one guest. A field without a value is reported and left as it was written, never
 * silently blanked (MSG-19); a line whose field is marked "if any", or means nothing for this guest,
 * is left out instead. A guest a channel gives no name for is greeted without one: "Hi," and not
 * "Hi ,". Dates and amounts are written out in `locale`, the language the text is in.
 */
export function interpolate(
  body: string,
  ctx: TemplateContext,
  locale = "en",
): { text: string; missing: string[] } {
  const missing = new Set<string>();
  const lines: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    let said = "";
    let from = 0;
    let leaveOut = false;
    const lacks: string[] = [];
    for (const m of line.matchAll(FIELD)) {
      said += line.slice(from, m.index);
      from = m.index + m[0].length;
      const f = fieldOf(m);
      const value = written(f.name, ctx, locale);
      if (value) said += value;
      else if (NAMES.has(f.name)) said = withoutEnding(said, " ,،");
      else if (f.optional || ctx.unneeded?.includes(f.name)) leaveOut = true;
      else {
        lacks.push(f.name);
        said += m[0];
      }
    }
    if (leaveOut) continue;
    for (const f of lacks) missing.add(f);
    lines.push(said + line.slice(from));
  }
  return {
    text: lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    missing: [...missing],
  };
}

/** The language a guest reads: their own, else English, else the one it was first written in. */
export function pickLanguage(
  written: readonly string[],
  guestReads: Reads,
  mainLocale: string,
): string {
  const reads = readLanguages(guestReads);
  // nothing known about the guest: the host's first choice, not English
  if (reads.length === 0) return mainLocale;
  for (const language of [...reads, "en"]) {
    const found = written.find((l) => readLanguages(l)[0] === language);
    if (found) return found;
  }
  return mainLocale;
}

/** An automatic message as one guest gets it. */
export interface WrittenMessage {
  /** The language it is in, out of those it was written in. */
  locale: string;
  text: string;
  missing: string[];
}

export function writtenFor(
  message: Pick<AutomationRule, "texts" | "mainLocale">,
  ctx: TemplateContext,
): WrittenMessage {
  const languages = Object.keys(message.texts).filter((l) => message.texts[l]?.trim());
  const locale = pickLanguage(languages, ctx.guest.language, message.mainLocale);
  const { text, missing } = interpolate(message.texts[locale] ?? "", ctx, locale);
  return { locale, text, missing: text === "" ? ["text"] : missing };
}

/**
 * AUTO-7: what a channel hides, or holds against the host: advertising, a way around the channel,
 * an address outside it. Conversations there are for the reservation. A warning, never a lock:
 * the same text may go to guests who booked direct.
 */
const HELD_AGAINST_HOSTS = {
  book_direct: [
    " book direct",
    " booking direct",
    " réservez directement",
    " réserver directement",
    " réservez en direct",
    " réserver en direct",
    " reserva directa",
    " reserva directamente",
    " reserve directamente",
    " reserve diretamente",
    " reserva direta",
    " prenota direttamente",
    " prenoti direttamente",
    " direkt buchen",
    " direkt bei uns",
    " rechtstreeks boeken",
    " rechtstreeks reserveren",
    "احجز مباشرة",
    "احجزوا مباشرة",
  ],
  discount: [
    "% off ",
    " discount",
    " promo code",
    " coupon",
    " special offer",
    " remise",
    " réduction",
    " code promo",
    " offre spéciale",
    " descuento",
    " oferta especial",
    " desconto",
    " sconto",
    " offerta speciale",
    " rabatt",
    " gutschein",
    " korting",
    "خصم",
    "تخفيض",
  ],
  newsletter: [" newsletter", " unsubscribe", " mailing list", " nieuwsbrief", " boletín "],
  contact: [" whatsapp", " telegram", "واتساب"],
  link: ["http://", "https://", " www."],
} as const;
export type TextWarning = keyof typeof HELD_AGAINST_HOSTS;

export function textWarnings(body: string): TextWarning[] {
  const plain = ` ${body
    .toLowerCase()
    .normalize("NFC")
    .replace(/[\s,;!?()“”«»"]+/gu, " ")} `;
  const kinds = Object.entries(HELD_AGAINST_HOSTS) as Array<[TextWarning, readonly string[]]>;
  return kinds
    .filter(
      ([kind, phrases]) =>
        phrases.some((p) => plain.includes(p)) || (kind === "contact" && /\w@\w/.test(plain)),
    )
    .map(([kind]) => kind);
}

/** The fields a text may use, by what they are about; the guide's own come from the guide. */
export const TEMPLATE_FIELDS = {
  guest: ["guest.first_name", "guest.last_name"],
  booking: [
    "booking.arrival",
    "booking.departure",
    "booking.nights",
    "booking.total",
    "booking.balance",
    "booking.reference",
  ],
  place: [
    "property.name",
    "property.address",
    "property.check_in_time",
    "property.check_out_time",
    "unit.name",
  ],
  entry: ["access.code", "access.valid_from", "access.valid_to", "unit.access_instructions"],
  wifi: ["unit.wifi_name", "unit.wifi_password"],
  guide: GUIDE_VARIABLES.filter((v) => !v.startsWith("guide.wifi")),
  host: ["host.name", "property.contact_phone"],
} as const satisfies Record<string, readonly string[]>;

/** What only somebody with a code of their own can be told. */
export const CODE_FIELDS = ["access.code", "access.valid_from", "access.valid_to"] as const;

const KNOWN: ReadonlySet<string> = new Set([
  ...Object.values(TEMPLATE_FIELDS).flat(),
  ...GUIDE_VARIABLES,
]);
export const isTemplateField = (name: string): boolean => KNOWN.has(name);
