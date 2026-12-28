import { dayIn, LocalDate, type Authority } from "@pms/core";
import { clock, day } from "../lib/format";
import { listed } from "./check-in-text";

/** The words of the host's side of the online check-in (spec 10 §10.6a). */
export type SayDesk = (key: string, values?: Record<string, string | number>) => string;

/** Where the host uploads the file, or types a stay in by hand. */
export const AUTHORITY_PAGES: Readonly<Partial<Record<Authority, string>>> = {
  siba: "https://siba.ssi.gov.pt/",
  ses: "https://www.interior.gob.es/opencms/es/servicios-al-ciudadano/hospedajes-y-alquiler-de-vehiculos/",
  alloggiati: "https://alloggiatiweb.poliziadistato.it/",
};

/** "today, 14:02", "yesterday, 9:15" or "Fri 26 Dec, 14:02", where the listing is. */
export function whenText(
  at: string,
  now: string,
  timezone: string,
  t: SayDesk,
  locale: string,
): string {
  const on = dayIn(at, timezone);
  const today = dayIn(now, timezone);
  const time = clock(at, timezone, locale);
  if (on === today) return t("when.today", { time });
  if (on === LocalDate.parse(today).minusDays(1).toString()) return t("when.yesterday", { time });
  return t("when.day", { day: day(on, locale), time });
}

/** A day that ends at midnight is called by its name: "Wed 30 Dec", not "Thu 31 Dec, 00:00". */
export function dueText(due: string, timezone: string, t: SayDesk, locale: string): string {
  const on = dayIn(due, timezone);
  const time = clock(due, timezone, locale);
  return time === "00:00"
    ? day(LocalDate.parse(on).minusDays(1).toString(), locale)
    : t("when.day", { day: day(on, locale), time });
}

/** The questions a row has room for; the rest are counted. */
const SHOWN = 3;
export function missingText(fields: readonly string[], t: SayDesk): string {
  const shown = fields.length > SHOWN + 1 ? fields.slice(0, SHOWN) : fields;
  const words = listed(shown, t("comma"));
  return shown.length < fields.length
    ? t("andMore", { fields: words, n: fields.length - shown.length })
    : words;
}
