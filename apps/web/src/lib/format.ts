/**
 * How numbers, money and dates read on screen (design canvas, November 2026): "€1,640", "82%",
 * "Fri 14 Nov", "3 nights". Money stays integer minor units everywhere else; this is the one
 * place it becomes text. Pure, so server and client components share it.
 */

import { channelTitle, Money } from "@pms/core";

/** English reads day-first and in pounds-and-pence style, as the design writes it ("Fri 14 Nov"). */
const dateLocale = (locale: string): string => (locale === "en" ? "en-GB" : locale);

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
    return new Intl.NumberFormat(dateLocale(locale), { maximumFractionDigits: 2 }).format(
      minor / 100,
    );
  const exp = Money.exponent(code);
  const unit = 10 ** exp;
  const whole = minor % unit === 0;
  const n = new Intl.NumberFormat(dateLocale(locale), {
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
  return new Intl.NumberFormat(dateLocale(locale), { style: "percent" }).format(whole / 100);
}

/** Basis points with the decimals they carry: 1835 is "18.35%", 1000 is "10%". */
export function percentBps(bps: number, locale = "en"): string {
  return new Intl.NumberFormat(dateLocale(locale), {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(bps / 10_000);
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

/** "14 Nov" */
export function dayMonth(iso: string, locale = "en"): string {
  return new Intl.DateTimeFormat(dateLocale(locale), {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(parse(iso));
}

/** "14 November 2026": on paper, where the year has to stand next to the day. */
export function longDate(iso: string, locale = "en"): string {
  return new Intl.DateTimeFormat(dateLocale(locale), { dateStyle: "long", timeZone: "UTC" }).format(
    parse(iso),
  );
}

/** "14 November 2026 at 17:24:13 GMT": when something was signed, where it was signed for. */
export function moment(iso: string, timeZone: string, locale = "en"): string {
  return new Intl.DateTimeFormat(dateLocale(locale), {
    dateStyle: "long",
    timeStyle: "long",
    timeZone,
  }).format(new Date(iso));
}

/** "Sunday 4 October at 23:59": a deadline as somebody would say it, on the clock of the place. */
export function longMoment(iso: string, timeZone: string, locale = "en"): string {
  return new Intl.DateTimeFormat(dateLocale(locale), {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(new Date(iso));
}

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
  return fromTo(
    `${wd(a)} ${a.getUTCDate()}${sameMonth ? "" : ` ${mon(a)}`}`,
    `${wd(d)} ${d.getUTCDate()} ${mon(d)}`,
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
  new Intl.NumberFormat(dateLocale(locale), {
    style: "unit",
    unit: of,
    unitDisplay: "short",
  }).format(n);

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
  const zone = /T.*?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(at)?.[1];
  if (!zone) return `${at}Z`;
  return zone.length === 3 ? `${at}:00` : at;
}

/** "4 Oct 15:00": an instant on the clock of the place it is about. */
export const dayClock = (iso: string, timeZone: string, locale = "en"): string =>
  `${new Intl.DateTimeFormat(dateLocale(locale), {
    day: "numeric",
    month: "short",
    timeZone,
  }).format(new Date(instant(iso)))} ${clock(instant(iso), timeZone, locale)}`;

/** Our own sources (staff, phone, walk-in, the booking site) read as "Direct", a channel by its own name. */
export function channelLabel(ota: string | null | undefined, direct = "Direct"): string {
  if (!ota) return direct;
  return ["direct", "staff", "phone", "walk_in", "walk-in", "booking_engine", "website"].includes(
    ota.toLowerCase(),
  )
    ? direct
    : channelTitle(ota);
}
