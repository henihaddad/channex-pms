/**
 * How numbers, money and dates read on screen (design canvas, November 2026): "€1,640", "82%",
 * "Fri 14 Nov", "3 nights". Money stays integer minor units everywhere else; this is the one
 * place it becomes text. Pure, so server and client components share it.
 */

import {
  afterMidnight,
  firstOfMonth,
  localTime,
  Money,
  plainDate,
  plainRange,
  withSign,
} from "@pms/core";
import { channelLook } from "./channel";

/** English reads day-first and in pounds-and-pence style, as the design writes it ("Fri 14 Nov"). */
const dateLocale = (locale: string): string => (locale === "en" ? "en-GB" : locale);

/** Each format once: a calendar writes a thousand prices in one go, and making one is the slow part. */
function kept<How, Format>(
  make: new (locale: string, how: How) => Format,
): (locale: string, how: How) => Format {
  const made = new Map<string, Format>();
  return (locale, how) => {
    const key = JSON.stringify([locale, how]);
    const format = made.get(key) ?? new make(dateLocale(locale), how);
    made.set(key, format);
    return format;
  };
}
const numbers = kept<Intl.NumberFormatOptions, Intl.NumberFormat>(Intl.NumberFormat);
const dates = kept<Intl.DateTimeFormatOptions, Intl.DateTimeFormat>(Intl.DateTimeFormat);
const names = kept<Intl.DisplayNamesOptions, Intl.DisplayNames>(Intl.DisplayNames);

/**
 * "€80" and "€80.50" in English, "80,50 €" in French, "¥12,000" for a zero-decimal currency,
 * "ZAR 450" where no symbol is common: the locale's own currency format, with the currency's
 * minor-unit exponent (ISO 4217) and no decimals when the amount is whole.
 */
/** Currencies whose short symbol is unambiguous to hosts; the rest show their ISO code. */
const SYMBOLIC = new Set(["EUR", "USD", "GBP", "JPY", "INR"]);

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
  return minor < 0 ? withSign("−", n, locale) : n;
}

/**
 * Line items read to the minor unit ("€330.00", "330,00 €", "¥12,000"), as a receipt does: the
 * locale's currency format with every decimal the currency has (ISO 4217 exponent).
 */
export function exactMoney(minor: number, currency: string, locale = "en"): string {
  const code = currency.toUpperCase();
  const exp = Money.exponent(code);
  const n = numbers(locale, {
    style: "currency",
    currency: code,
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(Math.abs(minor) / 10 ** exp);
  return minor < 0 ? withSign("−", n, locale) : n;
}

/** An amount to read at a glance, without cents from ten units up: "€1,240", "€8.50". */
export function roughMoney(minor: number, currency: string, locale: string): string {
  const unit = 10 ** Money.exponent(currency.toUpperCase());
  const whole = Math.round(minor / unit) * unit;
  return money(Math.abs(minor) >= 10 * unit ? whole : minor, currency, locale);
}

/** The short sign of a currency, for beside a field: "€", "¥", "CHF". */
export function currencySign(currency: string, locale: string): string {
  const code = currency.toUpperCase();
  const parts = new Intl.NumberFormat(dateLocale(locale), {
    style: "currency",
    currency: code,
    currencyDisplay: SYMBOLIC.has(code) ? "narrowSymbol" : "code",
  }).formatToParts(1);
  return parts.find((x) => x.type === "currency")?.value ?? code;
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

/** Basis points to one decimal, whatever they are, so a column lines up: 6250 → "62.5%", 1000 → "10.0%". */
export const tenths = (bps: number, locale = "en"): string =>
  new Intl.NumberFormat(dateLocale(locale), {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(bps / 10_000);

/** A plain figure: "1,204", "1 204"; with `decimals` always as many of them: "4.90", "4,90". */
export const figure = (n: number, locale = "en", decimals?: number): string =>
  new Intl.NumberFormat(dateLocale(locale), {
    maximumFractionDigits: decimals ?? 2,
    ...(decimals === undefined ? {} : { minimumFractionDigits: decimals }),
  }).format(n);

/** How much something moved, with its sign: "+12%", "−€40", "0". `size` is the figure without one. */
export const signed = (moved: number, size: string, locale = "en"): string =>
  moved === 0 ? size : withSign(moved < 0 ? "−" : "+", size, locale);

/** Basis points as the percentage they are, decimals and all: 750 → "7.5%", 1000 → "10%". */
export const share = (bps: number, locale = "en"): string =>
  new Intl.NumberFormat(dateLocale(locale), {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(bps / 10_000);

const parse = (iso: string): Date => new Date(`${iso.slice(0, 10)}T00:00:00Z`);

/** A date as the reader's language writes it: whatever shows the day of a month goes through here. */
export const written = (at: Date, how: Intl.DateTimeFormatOptions, locale = "en"): string =>
  plainDate(dates(locale, { timeZone: "UTC", ...how }), at);

/** "Fri 14 Nov" */
export const day = (iso: string, locale = "en"): string =>
  written(parse(iso), { weekday: "short", day: "numeric", month: "short" }, locale);

/** "14 Nov" */
export const dayMonth = (iso: string, locale = "en"): string =>
  written(parse(iso), { day: "numeric", month: "short" }, locale);

/** "14 Nov 2027", for a day that may lie in another year. */
export const dayMonthYear = (iso: string, locale = "en"): string =>
  written(parse(iso), { day: "numeric", month: "short", year: "numeric" }, locale);

/** "14 Nov", and the year when it is not this one: "6 Mar 2024". */
export const dayMonthNear = (iso: string, today: string, locale = "en"): string =>
  (iso.slice(0, 4) === today.slice(0, 4) ? dayMonth : dayMonthYear)(iso, locale);

/** "Nov", for the first night of a month in a small tile. */
export function monthShort(iso: string, locale = "en"): string {
  return new Intl.DateTimeFormat(dateLocale(locale), { month: "short", timeZone: "UTC" }).format(
    parse(iso),
  );
}

/** "November", "novembre", from an ISO day or from "2027-11". */
export const monthLong = (iso: string, locale = "en"): string =>
  dates(locale, { month: "long", timeZone: "UTC" }).format(parse(`${iso.slice(0, 7)}-01`));

/** Nights as a person says them: "15–23 Mar, 26 Mar". The dates come in order. */
export const nightRuns = (isos: readonly string[], locale = "en"): string =>
  firstNightRuns(isos, Infinity, locale).text;

/** The first few of those runs, and how many nights the rest has: for a sentence of bounded length. */
export function firstNightRuns(
  isos: readonly string[],
  shown: number,
  locale = "en",
): { text: string; left: number } {
  const f = new Intl.DateTimeFormat(dateLocale(locale), {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const runs: Array<{ from: Date; to: Date; nights: number }> = [];
  for (const iso of isos) {
    const d = parse(iso);
    const run = runs.at(-1);
    if (run && d.getTime() - run.to.getTime() === 86_400_000) {
      run.to = d;
      run.nights++;
    } else runs.push({ from: d, to: d, nights: 1 });
  }
  return {
    text: runs
      .slice(0, shown)
      .map(({ from, to }) => (from === to ? plainDate(f, from) : plainRange(f, from, to)))
      .join(", "),
    left: runs.slice(shown).reduce((sum, r) => sum + r.nights, 0),
  };
}

/** The same dates where a column has no room for weekdays: "14–17 Nov". */
export const shortStay = (arrival: string, departure: string, locale = "en"): string =>
  arrival.slice(0, 4) === departure.slice(0, 4)
    ? plainRange(
        new Intl.DateTimeFormat(dateLocale(locale), {
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        }),
        parse(arrival),
        parse(departure),
      )
    : // over New Year the browser would write both years out, in the one column without room
      `${dayMonth(arrival, locale)} – ${dayMonth(departure, locale)}`;

/** A month cut short ends a sentence with its own full stop: "… au plus tard le 30 déc." */
export const oneStop = (text: string): string => text.replace(/\.\.(?=\s|$)/g, ".");

/** The arrow of "from → to", pointing the way the language is read. */
export const onward = (locale = "en"): string => (locale.startsWith("ar") ? "←" : "→");

/** "Fri 14 → Mon 17 Nov", with the month once when both ends share it. */
export function stay(arrival: string, departure: string, locale = "en"): string {
  const a = parse(arrival);
  const d = parse(departure);
  const wd = (x: Date) =>
    new Intl.DateTimeFormat(dateLocale(locale), { weekday: "short", timeZone: "UTC" }).format(x);
  const mon = (x: Date) =>
    new Intl.DateTimeFormat(dateLocale(locale), { month: "short", timeZone: "UTC" }).format(x);
  const sameMonth = a.getUTCMonth() === d.getUTCMonth();
  const to = onward(locale);
  return firstOfMonth(
    sameMonth
      ? `${wd(a)} ${a.getUTCDate()} ${to} ${wd(d)} ${d.getUTCDate()} ${mon(d)}`
      : `${wd(a)} ${a.getUTCDate()} ${mon(a)} ${to} ${wd(d)} ${d.getUTCDate()} ${mon(d)}`,
    locale,
  );
}

/** The same stay in a list that goes back for years: "Sat 2 → Wed 6 Mar 2024". */
export const stayNear = (
  arrival: string,
  departure: string,
  today: string,
  locale = "en",
): string => {
  const dates = stay(arrival, departure, locale);
  const year = departure.slice(0, 4);
  return year === today.slice(0, 4) ? dates : `${dates} ${year}`;
};

/** What stands between a label and its value: French sets a space before the colon as well. */
export const colon = (locale = "en"): string => (locale.startsWith("fr") ? "\u00a0: " : ": ");

/**
 * A row of names. In Arabic each keeps its own direction (U+2068 to U+2069) and the row still reads
 * from the right: the mark in front keeps a Latin first name from turning the whole of it round.
 */
function inRow(
  parts: readonly string[],
  locale: string,
  join: (parts: readonly string[]) => string,
): string {
  if (parts.length === 0 || !locale.startsWith("ar")) return join(parts);
  return `\u200f${join(parts.map((p) => `\u2068${p}\u2069`))}`;
}

/** "Ana, Rui and Inês", in the locale's own way. */
export const listed = (parts: readonly string[], locale = "en"): string =>
  inRow(parts, locale, (p) =>
    new Intl.ListFormat(dateLocale(locale), { type: "conjunction" }).format(p),
  );

/** "Ana 8, Rui 6": a row without an "and", for one that goes on or stands between brackets. */
export const commas = (parts: readonly string[], locale = "en"): string =>
  inRow(parts, locale, (p) => p.join(locale.startsWith("ar") ? "، " : ", "));

/** Any letter of a script that is read from right to left. */
const RTL_LETTER = /[\u0590-\u08ff]/;

/**
 * What a guest typed, inside a sentence of ours: "Asks for: a quiet room · arriving late". It is one
 * piece in its own direction: the full stop of an English wish stays behind it on an Arabic page, and
 * an Arabic wish does not turn an English one round.
 */
export function asWritten(texts: readonly string[], locale = "en"): string {
  const said = texts.join(" · ");
  return locale.startsWith("ar") || RTL_LETTER.test(said) ? `\u2068${said}\u2069` : said;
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
  return duration((now.getTime() - new Date(fromIso).getTime()) / 60_000, locale);
}

/** A stretch of time in the same words, from its minutes. */
export function duration(minutes: number, locale = "en"): string {
  const min = Math.max(1, Math.round(minutes));
  const f = (n: number, unit: "minute" | "hour" | "day") =>
    new Intl.NumberFormat(dateLocale(locale), { style: "unit", unit, unitDisplay: "short" }).format(
      n,
    );
  if (min < 60) return f(min, "minute");
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${f(h, "hour")} ${f(min % 60, "minute")}` : f(h, "hour");
  return f(Math.floor(h / 24), "day");
}

/** What is left until a deadline, never more than there is: whole hours until the last three. */
export const timeLeft = (minutes: number, locale = "en"): string =>
  duration(minutes >= 180 ? Math.floor(minutes / 60) * 60 : minutes, locale);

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

/** An instant as the database or a channel writes it; without a zone it is UTC. */
export const instantOf = (text: string): number =>
  Date.parse(/(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(text) ? text : `${text}Z`);

/** The day a moment falls on where the place is: the 28th in New York while a server has the 29th. */
export const dateThere = (text: string, timeZone: string): string =>
  localTime(instantOf(text), timeZone).date;

/** "27 Dec, 14:05" in the time zone given, or in the reader's own (browser only). */
export const moment = (iso: string, locale = "en", timeZone?: string): string =>
  written(
    new Date(iso),
    {
      timeZone, // none given: the reader's own, and not the UTC a plain date is read in
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    },
    locale,
  );

/**
 * A channel's name as it writes it itself, whatever spelling its bookings carry ("AirBNB" from
 * Channex is Airbnb); our own sources (staff, phone, walk-in, the booking site) read as "Direct".
 */
export function channelLabel(ota: string | null | undefined, direct = "Direct"): string {
  const look = channelLook(ota || null);
  return look.direct ? direct : look.label;
}

/** What a code stands for, in the reader's own words; what is no code stays as it is. */
function named(type: "language" | "region", code: string, locale: string): string {
  try {
    return names(locale, { type }).of(code) ?? code;
  } catch {
    return code;
  }
}
/** A language in the reader's own words: "French", "français", "الفرنسية". */
export const languageName = (code: string, locale: string): string =>
  named("language", code, locale);
/** A language named in itself, first letter up: "Français". */
export const languageItself = (code: string): string => {
  const name = named("language", code, code);
  return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
};
/** A country by its two letters, likewise: "Portugal", "البرتغال". */
export const countryName = (code: string, locale: string): string =>
  /^[a-z]{2}$/i.test(code) ? named("region", code.toUpperCase(), locale) : code;

/**
 * When somebody comes, for a sentence that tells the two midnights of a day apart: "about 18:30",
 * "about 00:30, after midnight".
 */
export const comesAt = (hour: string): { time: string; late: "yes" | "no" } => ({
  time: hour,
  late: afterMidnight(hour) ? "yes" : "no",
});
