import type { AlertFacts } from "@pms/core";
import { dayInWords, dayMonth, money, percent } from "../lib/format";

type Say = ((key: string, values?: Record<string, string | number>) => string) & {
  has: (key: string) => boolean;
};

export interface AlertWords {
  title: string;
  detail: string;
}

/**
 * An alert in the reader's language (spec 11 §11.4). The texts kept with it are English, for the API
 * and for an alert from before alerts knew what they are about.
 */
export function alertText(
  a: AlertWords & { type: string; facts: AlertFacts | null },
  t: Say,
  locale: string,
): AlertWords {
  const f = a.facts;
  if (!f || !t.has(`${a.type}.title`)) return { title: a.title, detail: a.detail };
  // a Latin name keeps to itself in an Arabic line, or it pulls the numbers next to it along
  const name = (v: unknown) => (locale.startsWith("ar") ? `\u2068${String(v)}\u2069` : String(v));
  const nights = Array.isArray(f.nights) ? (f.nights as string[]) : [];
  const values: Record<string, string | number> = {};
  for (const [key, v] of Object.entries(f)) if (typeof v === "number") values[key] = v;
  for (const key of ["home", "channel", "site", "provider"]) if (f[key]) values[key] = name(f[key]);
  for (const key of ["from", "to"])
    if (typeof f[key] === "string") values[key] = dayInWords(f[key], locale);
  if (a.type === "low_occupancy") {
    values.share = percent(Number(f.percent), { ratio: false, locale });
    values.n = nights.length;
    values.night = nights[0] ? dayMonth(nights[0], locale) : "";
    values.nights = new Intl.ListFormat(locale).format(nights.map((n) => dayInWords(n, locale)));
  }
  if (a.type === "cancellation_spike")
    for (const key of ["now", "before"])
      values[key] = percent(Number(f[key]), { ratio: false, locale });
  if (a.type === "review_score_drop")
    for (const key of ["now", "before"])
      values[key] = new Intl.NumberFormat(locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(Number(f[key]));
  if (a.type === "statement_mismatch") {
    const currency = String(f.currency);
    values.statement = money(Number(f.statementMinor), currency, locale);
    values.report = money(Number(f.reportMinor), currency, locale);
    values.period = new Intl.DateTimeFormat(locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${String(f.period)}-01T00:00:00Z`));
  }
  // alerts from before December 2026 do not know how often the channel used to bring something
  if (a.type === "zero_booking_channel" && typeof f.usual === "number")
    return { title: t(`${a.type}.title`, values), detail: t(`${a.type}.usualDetail`, values) };
  if (a.type === "statement_mismatch" && typeof f.nextMinor === "number")
    return { title: t(`${a.type}.changed`, values), detail: t(`${a.type}.changedDetail`, values) };
  // in a home with one room a night is free or sold, never "under 40 %"
  if (a.type === "low_occupancy" && f.rooms === 1)
    return { title: t(`${a.type}.free`, values), detail: t(`${a.type}.freeDetail`, values) };
  const one = a.type === "low_occupancy" && nights.length === 1 ? "one" : "title";
  return { title: t(`${a.type}.${one}`, values), detail: t(`${a.type}.detail`, values) };
}
