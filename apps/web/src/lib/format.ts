/**
 * How numbers, money and dates read on screen (design canvas, November 2026): "€1,640", "82%",
 * "Fri 14 Nov", "3 nights". Money stays integer minor units everywhere else; this is the one
 * place it becomes text. Pure, so server and client components share it.
 */

import { Money } from "@pms/core";
import { isRtl } from "@/i18n/direction";

/** English reads day-first and in pounds-and-pence style, as the design writes it ("Fri 14 Nov"). */
const dateLocale = (locale: string): string => (locale === "en" ? "en-GB" : locale);

/**
 * "€80" and "€80.50" in English, "80,50 €" in French, "¥12,000" for a zero-decimal currency,
 * "ZAR 450" where no symbol is common: the locale's own currency format, with the currency's
 * minor-unit exponent (ISO 4217) and no decimals when the amount is whole.
 */
/** Currencies whose short symbol is unambiguous to hosts; the rest show their ISO code. */
const SYMBOLIC = new Set(["EUR", "USD", "GBP", "JPY", "INR"]);

/** The locale's currency format with a real minus, the sign where that language writes it. */
function currencyText(value: number, locale: string, options: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(dateLocale(locale), { style: "currency", ...options })
    .format(value)
    .replace("-", "−");
}

export function money(minor: number | null | undefined, currency: string, locale: string): string {
  if (minor === null || minor === undefined) return "—";
  const code = (currency ?? "").toUpperCase();
  // a record without a currency yet (a draft, an empty statement): the number alone, never a crash
  if (!/^[A-Z]{3}$/.test(code))
    return new Intl.NumberFormat(dateLocale(locale), { maximumFractionDigits: 2 }).format(
      minor / 100,
    );
  const exp = Money.exponent(code);
  const unit = 10 ** exp;
  const whole = minor % unit === 0;
  return currencyText(minor / unit, locale, {
    currency: code,
    currencyDisplay: SYMBOLIC.has(code) ? "narrowSymbol" : "code",
    minimumFractionDigits: whole ? 0 : exp,
    maximumFractionDigits: whole ? 0 : exp,
  });
}

/**
 * Line items read to the minor unit ("€330.00", "330,00 €", "¥12,000"), as a receipt does: the
 * locale's currency format with every decimal the currency has (ISO 4217 exponent).
 */
export function exactMoney(
  minor: number,
  currency: string,
  locale: string,
  signDisplay: "auto" | "exceptZero" = "auto",
): string {
  const code = currency.toUpperCase();
  const exp = Money.exponent(code);
  return currencyText(minor / 10 ** exp, locale, {
    currency: code,
    signDisplay,
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  });
}

/** Money in and money out, both with their sign: "+€8.00", "−€32.60". */
export const signedMoney = (minor: number, currency: string, locale: string): string =>
  exactMoney(minor, currency, locale, "exceptZero");

/** An amount to read at a glance, without cents from ten units up: "€1,240", "€8.50". */
export function roughMoney(minor: number, currency: string, locale: string): string {
  const unit = 10 ** Money.exponent(currency.toUpperCase());
  const whole = Math.round(minor / unit) * unit;
  return money(Math.abs(minor) >= 10 * unit ? whole : minor, currency, locale);
}

/** Whole percent from a ratio (0.82 → "82%") or from a percentage (82.4 → "82%"). */
export function percent(
  value: number | null | undefined,
  { ratio = true, locale = "en" }: { ratio?: boolean; locale?: string } = {},
): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const whole = Math.round(ratio ? value * 100 : value);
  return new Intl.NumberFormat(dateLocale(locale), { style: "percent" }).format(whole / 100);
}

/** "12%", "30.4%": basis points with the decimals they have, where a rounded figure would mislead. */
export const exactPercent = (bps: number, locale: string): string =>
  new Intl.NumberFormat(dateLocale(locale), { style: "percent", maximumFractionDigits: 2 }).format(
    bps / 10_000,
  );

/** "+12%", "−7.5%": a signed percentage from basis points, with a real minus as amounts have. */
export function signedPercent(bps: number, locale: string): string {
  return new Intl.NumberFormat(dateLocale(locale), {
    style: "percent",
    signDisplay: "exceptZero",
    maximumFractionDigits: 1,
  })
    .format(bps / 10_000)
    .replace("-", "−");
}

/**
 * Facts on one line with dots between them: "Direct · 20 Oct · OB-30FF3A". Read from right to left,
 * each keeps its own direction, or the day would join the Latin name before it.
 */
export function dotted(
  locale: string,
  ...parts: ReadonlyArray<string | null | undefined | false>
): string {
  const said = parts.filter((p): p is string => Boolean(p));
  return (isRtl(locale) ? said.map((p) => `\u2068${p}\u2069`) : said).join(" · ");
}

/** The arrow from one day to the next, pointing the way the language is read. */
export const arrow = (locale: string): string => (isRtl(locale) ? "←" : "→");

/** What stands between a label and its value: French puts a no-break space before the colon. */
export function colon(locale: string): string {
  return locale.startsWith("fr") ? "\u00a0: " : ": ";
}

const parse = (iso: string): Date => new Date(`${iso.slice(0, 10)}T00:00:00Z`);

/** "Fri 14 Nov" */
export function day(iso: string, locale = "en"): string {
  return new Intl.DateTimeFormat(dateLocale(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(parse(iso));
}

/**
 * The day as the last word of a sentence: "Fri 14 Nov", but "ven. 14 novembre", because a short
 * month ends in a full stop in French and the sentence brings its own.
 */
export function dayInText(iso: string, locale = "en"): string {
  const short = day(iso, locale);
  if (!short.endsWith(".")) return short;
  return new Intl.DateTimeFormat(dateLocale(locale), {
    weekday: "short",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(parse(iso));
}

/** The first letter up, for words that stand by themselves: a name, a heading, a day. */
export function capital(text: string, locale = "en"): string {
  return text.charAt(0).toLocaleUpperCase(dateLocale(locale)) + text.slice(1);
}

/** "Sunday 27 December", "Dimanche 27 décembre": a day that stands by itself. */
export function longDay(iso: string, locale = "en"): string {
  const text = new Intl.DateTimeFormat(dateLocale(locale), {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(parse(iso));
  return capital(text, locale);
}

/** "14 Nov" */
export function dayMonth(iso: string, locale = "en"): string {
  return new Intl.DateTimeFormat(dateLocale(locale), {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(parse(iso));
}

/** "Fri 14 → Mon 17 Nov", with the month once when both ends share it. */
export function stay(arrival: string, departure: string, locale = "en"): string {
  const a = parse(arrival);
  const d = parse(departure);
  const wd = (x: Date) =>
    new Intl.DateTimeFormat(dateLocale(locale), { weekday: "short", timeZone: "UTC" }).format(x);
  const mon = (x: Date) =>
    new Intl.DateTimeFormat(dateLocale(locale), { month: "short", timeZone: "UTC" }).format(x);
  const sameMonth = a.getUTCMonth() === d.getUTCMonth();
  const to = arrow(locale);
  return sameMonth
    ? `${wd(a)} ${a.getUTCDate()} ${to} ${wd(d)} ${d.getUTCDate()} ${mon(d)}`
    : `${wd(a)} ${a.getUTCDate()} ${mon(a)} ${to} ${wd(d)} ${d.getUTCDate()} ${mon(d)}`;
}

/** Whole nights between two dates. */
export function nightsBetween(arrival: string, departure: string): number {
  return Math.round((parse(departure).getTime() - parse(arrival).getTime()) / 86_400_000);
}

/** Whole days from today to a date (negative in the past). */
export function daysFrom(today: string, iso: string): number {
  return Math.round((parse(iso).getTime() - parse(today).getTime()) / 86_400_000);
}

/** "12 min", "1 hr, 12 min", "3 days" (or the locale's words): how long ago, as the inbox writes it. */
export function elapsed(fromIso: string, now: Date = new Date(), locale = "en"): string {
  const min = Math.max(1, Math.round((now.getTime() - new Date(fromIso).getTime()) / 60_000));
  const f = (n: number, unit: "minute" | "hour" | "day") =>
    new Intl.NumberFormat(dateLocale(locale), { style: "unit", unit, unitDisplay: "short" }).format(
      n,
    );
  if (min < 60) return f(min, "minute");
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${f(h, "hour")} ${f(min % 60, "minute")}` : f(h, "hour");
  return f(Math.floor(h / 24), "day");
}

/**
 * An instant as text, whoever wrote it: JSON ("…T15:00:00Z"), Postgres ("2026-12-27 15:00:00+00"),
 * or the provider, who does not say that it means UTC ("…T15:00:00.000000").
 */
export function instant(value: string): Date {
  const [date = "", time = ""] = value.trim().split(/[T ]/);
  const [, clockTime = "", hours, minutes] =
    /^([\d:.]*?)(?:Z|([+-]\d{2}):?(\d{2})?)?$/.exec(time) ?? [];
  return new Date(
    `${date}T${clockTime || "00:00:00"}${hours ? `${hours}:${minutes ?? "00"}` : "Z"}`,
  );
}

/** The calendar day an instant falls on where the property is: "2026-12-27". */
export const dayThere = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).format(at);

/**
 * "15:00" from an "HH:MM[:SS]" time as written, or from an ISO instant in the given time zone (the
 * property's, spec 08): a deadline reads in the place it applies to, not in UTC.
 */
export function clock(value: string, timeZone = "UTC", locale = "en"): string {
  if (/^\d{2}:\d{2}/.test(value)) return value.slice(0, 5);
  return new Intl.DateTimeFormat(dateLocale(locale), {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(new Date(value));
}

/** "14 Nov 15:00": a moment, on the clock of the place it is about. */
export const moment = (value: string, timeZone: string, locale = "en"): string => {
  const at = instant(value);
  return `${dayMonth(dayThere(at, timeZone), locale)} ${clock(at.toISOString(), timeZone, locale)}`;
};
