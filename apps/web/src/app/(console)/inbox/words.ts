import { getLocale, getTranslations } from "next-intl/server";
import { LocalDate, localTime } from "@pms/core";
import { clock, dateThere, dayMonth, elapsed, written } from "@/lib/format";

/** The small phrases the list and the conversation share: how long ago, where in the stay. */
export interface ThreadWords {
  when: (iso: string | null, timeZone: string) => string;
  stay: (arrival: string | null, departure: string | null, timeZone: string) => string;
  sla: (s: { breached: boolean; remainingMinutes: number | null }) => string;
  /** What a message says; Airbnb's own notes ("inquiry") are codes and are told in words. */
  said: (body: string) => string;
  /** "Tue 24 Nov, 09:00" in the property's time zone. */
  zoned: (iso: string, timeZone: string) => string;
}

/** What Airbnb writes into a conversation when a guest asks without words (docs: messages-collection). */
const NOTES = new Set(["inquiry", "reservation_request", "alteration_request"]);

export async function threadWords(now: Date): Promise<ThreadWords> {
  const [t, locale] = [await getTranslations("inbox"), await getLocale()];
  const lang = locale === "en" ? "en-GB" : locale;
  const todayIn = (timeZone: string) => LocalDate.parse(localTime(now.getTime(), timeZone).date);
  const weekday = (iso: string): string =>
    new Intl.DateTimeFormat(lang, { weekday: "short", timeZone: "UTC" }).format(
      new Date(`${iso}T12:00:00Z`),
    );
  return {
    when: (iso, timeZone) => {
      if (!iso) return "";
      const today = todayIn(timeZone);
      const on = dateThere(iso, timeZone);
      if (on === today.toString()) return elapsed(iso, now, locale);
      return on === today.minusDays(1).toString() ? t("row.yesterday") : dayMonth(on, locale);
    },
    stay: (arrival, departure, timeZone) => {
      if (!arrival || !departure) return t("inquiry");
      const there = todayIn(timeZone);
      const today = there.toString();
      // a weekday alone names a day only within the coming week
      const week = there.plusDays(6).toString();
      if (arrival === today) return t("row.arrivesToday");
      if (arrival > today)
        return t("row.arrives", {
          day: arrival <= week ? weekday(arrival) : dayMonth(arrival, locale),
        });
      if (departure > today) return t("row.inHouse");
      return t("row.leftOn", { day: dayMonth(departure, locale) });
    },
    sla: (s) => {
      if (s.breached) return t("slaBreached");
      const m = s.remainingMinutes ?? 0;
      return m >= 60
        ? t("slaLeftHours", { hours: Math.floor(m / 60) })
        : t("slaLeft", { minutes: m });
    },
    said: (body) => (NOTES.has(body) ? t(`inquiryKinds.${body}`) : body),
    zoned: (iso, timeZone) =>
      `${written(
        new Date(iso),
        { weekday: "short", day: "numeric", month: "short", timeZone },
        locale,
      )}, ${clock(iso, timeZone, locale)}`,
  };
}
