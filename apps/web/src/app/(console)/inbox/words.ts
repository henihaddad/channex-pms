import { getLocale, getTranslations } from "next-intl/server";
import { clock, dayMonth, elapsed } from "@/lib/format";

/** The small phrases the list and the conversation share: how long ago, where in the stay. */
export interface ThreadWords {
  when: (iso: string | null) => string;
  stay: (arrival: string | null, departure: string | null) => string;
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
  const today = now.toISOString().slice(0, 10);
  const weekday = (iso: string): string =>
    new Intl.DateTimeFormat(lang, { weekday: "short", timeZone: "UTC" }).format(
      new Date(`${iso}T12:00:00Z`),
    );
  // a weekday alone names a day only within the coming week
  const week = new Date(now.getTime() + 6 * 86_400_000).toISOString().slice(0, 10);
  return {
    when: (iso) => {
      if (!iso) return "";
      if (iso.slice(0, 10) === today) return elapsed(iso, now, locale);
      const y = new Date(`${today}T00:00:00Z`);
      y.setUTCDate(y.getUTCDate() - 1);
      return iso.slice(0, 10) === y.toISOString().slice(0, 10)
        ? t("row.yesterday")
        : dayMonth(iso, locale);
    },
    stay: (arrival, departure) => {
      if (!arrival || !departure) return t("inquiry");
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
      `${new Intl.DateTimeFormat(lang, {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone,
      }).format(new Date(iso))}, ${clock(iso, timeZone, locale)}`,
  };
}
