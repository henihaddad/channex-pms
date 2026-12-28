import type { CleanerJob } from "@pms/jobs";
import type { SayClean } from "@/components/clean-words";
import { day } from "@/lib/format";

/** "11:00 to 14:30", or "from 11:00" when nobody arrives after it that day. */
export const hoursText = (j: Pick<CleanerJob, "windowFrom" | "windowTo">, t: SayClean): string =>
  j.windowTo
    ? t("hours", { from: j.windowFrom, to: j.windowTo })
    : t("hoursFrom", { from: j.windowFrom });

/** Who comes next: when, and how many beds that makes. No names, a cleaner needs none. */
export function arrivalText(
  j: Pick<CleanerJob, "arrival" | "today">,
  t: SayClean,
  locale: string,
): string | null {
  const a = j.arrival;
  if (!a) return null;
  const when =
    a.date === j.today
      ? t("arriveToday", { time: a.time })
      : t("arriveOn", { date: day(a.date, locale), time: a.time });
  // the number stays with its word at the end of a line
  return a.guests > 0 ? `${when} · ${t("people", { n: a.guests }).replace(" ", "\u00a0")}` : when;
}
