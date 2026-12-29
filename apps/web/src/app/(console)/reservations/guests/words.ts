import { getTranslations } from "next-intl/server";
import type { GuestFigures } from "@pms/core";
import type { GuestListRow } from "@pms/db";
import { countryName, dayMonthNear, languageName, money, roughMoney } from "@/lib/format";
import type { GuestLine } from "@/server/guests";
import type { Side } from "./same";

/** The words a guest is shown in, wherever one is listed. `t` reads the `guests` texts. */
export type T = (key: string, values?: Record<string, string | number>) => string;

const dotted = (parts: ReadonlyArray<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" · ");

/** Somebody whose data was erased has no name any more. */
export const nameOf = (g: { name: string }, t: T): string => g.name || t("nameless");

/** "Here now", "Arrives 14 Nov", "Last here 6 Mar 2024", "Cancelled before coming". */
export function whenWords(f: GuestFigures, today: string, t: T, locale: string): string {
  if (f.here) return t("when.here");
  if (f.next) return t("when.arrives", { date: dayMonthNear(f.next, today, locale) });
  if (f.left) return t("when.last", { date: dayMonthNear(f.left, today, locale) });
  if (f.cancelled > 0) return t("when.cancelled");
  return t(f.noShows > 0 ? "when.missed" : "when.never");
}

/** "14 nights · 1 cancelled": what the stays of a guest came to, and what came to nothing. */
export const cameOf = (f: GuestFigures, t: T): string =>
  dotted([
    f.stays > 0 && t("nights", { n: f.nights }),
    f.toCome > 0 && f.toCome < f.stays && t("one.toCome", { n: f.toCome }),
    f.cancelled > 0 && t("one.cancelled", { n: f.cancelled }),
    f.noShows > 0 && t("one.noShows", { n: f.noShows }),
  ]);

/** "Portugal · speaks Portuguese". */
export const fromWords = (g: GuestListRow, t: T, locale: string): string =>
  dotted([
    g.country && countryName(g.country, locale),
    g.language && t("speaks", { language: languageName(g.language, locale) }),
  ]);

/** What their stays are worth, in each currency they were sold in. */
export const worthWords = (f: GuestFigures, locale: string, exact = false): string =>
  f.value.map((v) => (exact ? money : roughMoney)(v.amountMinor, v.currency, locale)).join(" + ") ||
  "—";

/** "3 stays · Last here 6 Mar 2024 · Portugal": enough to tell two guests of one name apart. */
export const guestLine = (g: GuestListRow, today: string, t: T, locale: string): string =>
  dotted([
    t("stays", { n: g.figures.stays }),
    whenWords(g.figures, today, t, locale),
    g.country && countryName(g.country, locale),
  ]);

/** The same line, for whatever finds the guests itself. */
export async function guestLines(locale: string): Promise<GuestLine> {
  const t = await getTranslations({ locale, namespace: "guests" });
  return (g, today) => guestLine(g, today, t, locale);
}

export const asSide = (g: GuestListRow, today: string, t: T, locale: string): Side => ({
  id: g.id,
  name: nameOf(g, t),
  line: guestLine(g, today, t, locale),
});
