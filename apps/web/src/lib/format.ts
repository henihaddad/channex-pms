/**
 * How numbers, money and dates read on screen (design canvas, November 2026): "€1,640", "82%",
 * "Fri 14 Nov", "3 nights". Money stays integer minor units everywhere else; this is the one
 * place it becomes text. Pure, so server and client components share it.
 */

import { channelTitle, dayIn, firstOfMonth, Money } from "@pms/core";

/** English reads day-first and in pounds-and-pence style, as the design writes it ("Fri 14 Nov"). */
const dateLocale = (locale: string): string => (locale === "en" ? "en-GB" : locale);

/** Made once for each way of writing numbers: a calendar writes a thousand prices in one go. */
const made = new Map<string, Intl.NumberFormat>();
function numbers(locale: string, how: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify([locale, how]);
  const format = made.get(key) ?? new Intl.NumberFormat(dateLocale(locale), how);
  made.set(key, format);
  return format;
}

/** Currencies whose short symbol is unambiguous to hosts; the rest show their ISO code. */
const SYMBOLIC = new Set(["EUR", "USD", "GBP", "JPY", "INR"]);

/**
 * A plus or a minus in front of an amount or a percentage. In Arabic the sign would end up behind
 * the number ("200−"), so it gets the direction marks `Intl` writes around a negative number.
 */
export const signed = (sign: "+" | "−", text: string, locale: string): string =>
  locale.startsWith("ar") ? `\u200F\u200E${sign}${text.replace(/^\u200F/u, "")}` : `${sign}${text}`;

/**
 * "€80" and "€80.50" in English, "80,50 €" in French, "¥12,000" for a zero-decimal currency,
 * "ZAR 450" where no symbol is common: the locale's own currency format, with the currency's
 * minor-unit exponent (ISO 4217) and no decimals when the amount is whole.
 */
export function money(minor: number | null | undefined, currency: string, locale: string): string {
  if (minor === null || minor === undefined) return "—";
  const code = (currency ?? "").toUpperCase();
  // a record without a currency yet (a draft, an empty statement): the number alone, never a crash
  if (!/^[A-Z]{3}$/.test(code))
    return numbers(locale, { maximumFractionDigits: 2 }).format(minor / 100);
  const exp = Money.exponent(code);
  const unit = 10 ** exp;
  const whole = minor % unit === 0;
  const n = numbers(locale, {
    style: "currency",
    currency: code,
    currencyDisplay: SYMBOLIC.has(code) ? "narrowSymbol" : "code",
    minimumFractionDigits: whole ? 0 : exp,
    maximumFractionDigits: whole ? 0 : exp,
  }).format(Math.abs(minor) / unit);
  return minor < 0 ? signed("−", n, locale) : n;
}

/** Whole percent from a ratio (0.82 → "82%") or from a percentage (82.4 → "82%"). */
export function percent(
  value: number | null | undefined,
  { ratio = true, locale = "en" }: { ratio?: boolean; locale?: string } = {},
): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const whole = Math.round(ratio ? value * 100 : value);
  return numbers(locale, { style: "percent" }).format(whole / 100);
}

/** Basis points with the decimals they carry: 1835 is "18.35%", 1000 is "10%". */
export function percentBps(bps: number, locale = "en"): string {
  return numbers(locale, { style: "percent", maximumFractionDigits: 2 }).format(bps / 10_000);
}

/** A month or a language at the start of a line: French writes both small, a line begins large. */
export const capital = (text: string, locale: string): string =>
  text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

/** "Lagos, Portugal": where a place is, with its country by name and not by its two letters. */
export function townAndCountry(
  address: { city?: string | null; country?: string | null },
  locale = "en",
): string {
  const code = address.country?.trim() ?? "";
  const country = /^[A-Z]{2}$/i.test(code)
    ? (new Intl.DisplayNames([dateLocale(locale)], { type: "region" }).of(code.toUpperCase()) ??
      code)
    : code;
  return [address.city?.trim(), country].filter(Boolean).join(locale === "ar" ? "، " : ", ");
}

const parse = (iso: string): Date => new Date(`${iso.slice(0, 10)}T00:00:00Z`);

/** A date the way the reader's language writes it: whatever shows a day of a month goes through here. */
export const written = (at: Date, how: Intl.DateTimeFormatOptions, locale = "en"): string =>
  firstOfMonth(
    new Intl.DateTimeFormat(dateLocale(locale), { timeZone: "UTC", ...how }).format(at),
    locale,
  );

/** "Fri 14 Nov" */
export const day = (iso: string, locale = "en"): string =>
  written(parse(iso), { weekday: "short", day: "numeric", month: "short" }, locale);

/** "14 Nov" */
export const dayMonth = (iso: string, locale = "en"): string =>
  written(parse(iso), { day: "numeric", month: "short" }, locale);

/**
 * "14 November", with `weekday` "Friday 14 November": a day inside a sentence. The short forms end in
 * a full stop in French ("28 déc."), and a sentence that ends there would get two.
 */
export const dayInWords = (iso: string, locale = "en", weekday = false): string =>
  written(
    parse(iso),
    { ...(weekday ? { weekday: "long" } : {}), day: "numeric", month: "long" },
    locale,
  );

/** "14 November 2026": on paper, where the year has to stand next to the day. */
export const longDate = (iso: string, locale = "en"): string =>
  written(parse(iso), { dateStyle: "long" }, locale);

/** "14 November 2026 at 17:24:13 GMT": when something was signed, where it was signed for. */
export const moment = (iso: string, timeZone: string, locale = "en"): string =>
  written(new Date(iso), { dateStyle: "long", timeStyle: "long", timeZone }, locale);

/** "Sunday 4 October at 23:59": a deadline as somebody would say it, on the clock of the place. */
export const longMoment = (iso: string, timeZone: string, locale = "en"): string =>
  written(
    new Date(iso),
    {
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone,
    },
    locale,
  );

/** From one thing to the next. An arrow does not turn around with the text around it. */
export const arrow = (locale = "en"): string => (locale.startsWith("ar") ? "←" : "→");

/** "4 Dec → 9 Dec", in the direction the reader's lines run. */
export const fromTo = (from: string, to: string, locale = "en"): string =>
  `${from} ${arrow(locale)} ${to}`;

/** "Fri 14 → Mon 17 Nov", with the month once when both ends share it. */
export function stay(arrival: string, departure: string, locale = "en"): string {
  const a = parse(arrival);
  const d = parse(departure);
  const wd = (x: Date) =>
    new Intl.DateTimeFormat(dateLocale(locale), { weekday: "short", timeZone: "UTC" }).format(x);
  const mon = (x: Date) =>
    new Intl.DateTimeFormat(dateLocale(locale), { month: "short", timeZone: "UTC" }).format(x);
  const sameMonth = a.getUTCMonth() === d.getUTCMonth();
  const date = (x: Date) => firstOfMonth(`${String(x.getUTCDate())} ${mon(x)}`, locale);
  return fromTo(
    `${wd(a)} ${sameMonth ? date(a).split(/\s/u)[0]! : date(a)}`,
    `${wd(d)} ${date(d)}`,
    locale,
  );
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
  return min < 24 * 60 ? duration(min, locale) : unit(Math.floor(min / 60 / 24), "day", locale);
}

const unit = (n: number, of: "minute" | "hour" | "day", locale: string): string =>
  numbers(locale, { style: "unit", unit: of, unitDisplay: "short" }).format(n);

/** "45 min", "2 hr", "2 hr 30 min" from minutes, in the reader's language. */
export function duration(minutes: number, locale = "en"): string {
  if (minutes < 60) return unit(minutes, "minute", locale);
  const hours = unit(Math.floor(minutes / 60), "hour", locale);
  return minutes % 60 ? `${hours} ${unit(minutes % 60, "minute", locale)}` : hours;
}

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

/**
 * An instant every engine reads. A channel leaves the zone out and means UTC
 * ("2026-09-08T21:37:06.705728"), Postgres writes "2026-09-08 21:37:06+00".
 */
export function instant(iso: string): string {
  const at = iso.replace(" ", "T");
  const [, clock = ""] = at.split("T");
  const zone = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/.exec(clock)?.[0];
  if (!zone) return `${at}Z`;
  return zone.length === 3 ? `${at}:00` : at;
}

/**
 * The day on which something happened, at the place it is about: an instant cut off after ten
 * letters is the day in London (spec 11 §11.5).
 */
export const dateThere = (iso: string, timeZone: string): string => dayIn(instant(iso), timeZone);

/** "4 Oct 15:00": an instant on the clock of the place it is about. */
export const dayClock = (iso: string, timeZone: string, locale = "en"): string =>
  `${written(new Date(instant(iso)), { day: "numeric", month: "short", timeZone }, locale)} ${clock(instant(iso), timeZone, locale)}`;

/** Our own sources (staff, phone, walk-in, the booking site) read as "Direct", a channel by its own name. */
export function channelLabel(ota: string | null | undefined, direct = "Direct"): string {
  if (!ota) return direct;
  return ["direct", "staff", "phone", "walk_in", "walk-in", "booking_engine", "website"].includes(
    ota.toLowerCase(),
  )
    ? direct
    : channelTitle(ota);
}
