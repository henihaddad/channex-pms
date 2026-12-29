import { frenchSpacing, plainDate, plainRange } from "../shared/typography.js";
import { ISOLATE } from "./html.js";
import type { AccountLanguage, GuestLanguage, LinkLanguage } from "./types.js";
import { ACCOUNT_LANGUAGES, GUEST_LANGUAGES, LINK_LANGUAGES } from "./types.js";

/** The language a letter is written in, from whatever a booking or an account says ("pt-BR", "de"). */
export function guestLanguage(locale: string | null | undefined): GuestLanguage {
  const l = (locale ?? "").toLowerCase().split(/[-_]/)[0];
  return GUEST_LANGUAGES.find((x) => x === l) ?? "en";
}

export function accountLanguage(locale: string | null | undefined): AccountLanguage {
  const l = guestLanguage(locale);
  return ACCOUNT_LANGUAGES.find((x) => x === l) ?? "en";
}

/** The language of a notice: whoever reads it signs in, or comes by a link of their own. */
export function linkLanguage(locale: string | null | undefined): LinkLanguage {
  const l = guestLanguage(locale);
  return LINK_LANGUAGES.find((x) => x === l) ?? "en";
}

/**
 * Put the values in a sentence. In Arabic each value is marked, so that a Latin name or a price
 * inside the sentence keeps its own direction. A place without a value is a mistake of ours, not
 * of the reader: it stays empty in the letter and the tests refuse it.
 */
export function filler(language: GuestLanguage) {
  const mark = (v: string): string =>
    language === "ar" && v ? `${ISOLATE.open}${v}${ISOLATE.close}` : v;
  const written = language === "fr" ? frenchSpacing : (sentence: string) => sentence;
  return (sentence: string, values: Record<string, string> = {}): string =>
    written(sentence)
      .replace(/\{(\w+)\}/g, (_, key: string) => mark(values[key] ?? ""))
      .trim();
}

/**
 * A list the sender wrote into one parameter, entry by entry: what does not read is left out, and a
 * letter goes out without it rather than not at all.
 */
export function listParam<T>(
  raw: string | undefined,
  read: (entry: Partial<Record<string, unknown>>) => T | null,
): T[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(list)
      ? list.flatMap((x: unknown) => {
          const entry = read(x ?? {});
          return entry === null ? [] : [entry];
        })
      : [];
  } catch {
    return [];
  }
}

/** English reads day first here, as everywhere in the product. */
const dates = (language: GuestLanguage): string => (language === "en" ? "en-GB" : language);

const instant = (iso: string): Date => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const real = (iso: string | undefined): iso is string =>
  /^\d{4}-\d{2}-\d{2}/.test(iso ?? "") && !Number.isNaN(instant(iso!).getTime());

/** "Monday, 12 April 2027". */
export const longDay = (iso: string | undefined, language: GuestLanguage): string =>
  real(iso)
    ? plainDate(
        new Intl.DateTimeFormat(dates(language), {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }),
        instant(iso),
      )
    : "";

/** "Monday 12 April", where the year goes without saying. */
export const weekDay = (iso: string | undefined, language: GuestLanguage): string =>
  real(iso)
    ? plainDate(
        new Intl.DateTimeFormat(dates(language), {
          weekday: "long",
          day: "numeric",
          month: "long",
          timeZone: "UTC",
        }),
        instant(iso),
      )
    : "";

/** "12 April 2027", for the middle of a sentence. */
export const plainDay = (iso: string | undefined, language: GuestLanguage): string =>
  real(iso)
    ? plainDate(
        new Intl.DateTimeFormat(dates(language), {
          day: "numeric",
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }),
        instant(iso),
      )
    : "";

/** "12–21 April", "28 April – 3 May": the dates of a stay as people say them. */
export function stayDates(
  from: string | undefined,
  to: string | undefined,
  language: GuestLanguage,
): string {
  if (!real(from) || !real(to) || to < from) return plainDay(from, language);
  return plainRange(
    new Intl.DateTimeFormat(dates(language), { day: "numeric", month: "long", timeZone: "UTC" }),
    instant(from),
    instant(to),
  );
}

/** "2027-04" as "April 2027". */
export const monthName = (period: string | undefined, language: GuestLanguage): string =>
  /^\d{4}-\d{2}/.test(period ?? "")
    ? new Intl.DateTimeFormat(dates(language), {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }).format(instant(`${period!.slice(0, 7)}-01`))
    : "";
