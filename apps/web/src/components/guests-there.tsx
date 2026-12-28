"use client";

import { useLocale, useTranslations } from "next-intl";
import { localTime, whoIsThere, type GuestsThere as Stay } from "@pms/core";
import { cn } from "@/components/ui";
import { day } from "@/lib/format";

const at = (p: { date: string; time: string }, locale: string) => ({
  day: day(p.date, locale),
  time: p.time,
});

/** Whether somebody is in there now and until when, on the clock of the place itself. */
export function GuestsThere({
  stays,
  zone,
  nowMs,
}: {
  stays: readonly Stay[];
  zone: string;
  nowMs: number;
}) {
  const t = useTranslations("repairs.there");
  const locale = useLocale();
  const { guestsUntil, nextGuests } = whoIsThere(stays, localTime(nowMs, zone));
  return (
    <p
      className={cn(
        "rounded-control px-3 py-2 text-sm font-medium",
        guestsUntil
          ? "bg-warning-soft text-warning-soft-foreground"
          : "bg-success-soft text-success-soft-foreground",
      )}
      data-testid="repair-guests"
      data-inside={guestsUntil ? "1" : "0"}
    >
      {guestsUntil
        ? t("until", at(guestsUntil, locale))
        : nextGuests
          ? t("empty", at(nextGuests, locale))
          : t("emptyLong")}
      {guestsUntil && nextGuests ? (
        <span className="block text-xs font-normal">{t("after", at(nextGuests, locale))}</span>
      ) : null}
    </p>
  );
}

/** The same in a few words, for a line in a list. */
export function useGuestsThere(): (stays: readonly Stay[], zone: string, nowMs: number) => string {
  const t = useTranslations("repairs.there");
  const locale = useLocale();
  return (stays, zone, nowMs) => {
    const { guestsUntil, nextGuests } = whoIsThere(stays, localTime(nowMs, zone));
    if (guestsUntil) return t("shortUntil", at(guestsUntil, locale));
    return nextGuests ? t("shortEmpty", at(nextGuests, locale)) : t("shortFree");
  };
}
