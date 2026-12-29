import type { useTranslations } from "next-intl";
import { comesAt, day } from "./format";

interface CleanSaid {
  type: string;
  date: string;
  windowFrom: string;
  windowTo: string;
  nextArrival: string | null;
  arrivalTime: string | null;
  expectedAt: string | null;
}

/**
 * What a clean is, from when to when, and who sleeps there next, in the words of the phone page:
 * on that page, and in the calendar of a phone, which the server writes.
 */
export const cleanWords = (t: ReturnType<typeof useTranslations<"cleaner">>, locale: string) => ({
  kind: ({ type }: Pick<CleanSaid, "type">): string =>
    t.has(`type.${type}`) ? t(`type.${type}`) : type,
  /** Nobody comes that day: there is an hour to begin at and none to be done by. */
  hours: (c: Pick<CleanSaid, "windowFrom" | "windowTo">): string =>
    c.windowTo === "23:59" ? t("from", { time: c.windowFrom }) : `${c.windowFrom}–${c.windowTo}`,
  /** From when they may come, and about when they said they will. */
  next: (c: Pick<CleanSaid, "date" | "nextArrival" | "arrivalTime" | "expectedAt">): string => {
    const from = c.arrivalTime ?? "";
    const time = c.expectedAt;
    if (!c.nextArrival) return t("nextNobody");
    if (c.nextArrival === c.date)
      return time
        ? t("nextExpected", { ...comesAt(time), from })
        : t("nextArrives", { time: from });
    const on = day(c.nextArrival, locale);
    return time
      ? t("nextExpectedOn", { day: on, ...comesAt(time) })
      : t("nextArrivesOn", { day: on, time: from });
  },
});
