import type { PriceStep } from "@pms/core";
import { day, signed } from "@/lib/format";

/** The little of a translator these sentences need, so the page and the calendar can share them. */
export type Say = (key: string, values?: Record<string, string | number>) => string;

const longDate = (locale: string): string => (locale === "en" ? "en-GB" : locale);

/** "August", "août", "أغسطس" from "2026-08". */
export function monthName(yearMonth: string, locale: string): string {
  const s = new Intl.DateTimeFormat(longDate(locale), { month: "long", timeZone: "UTC" }).format(
    new Date(`${yearMonth}-01T00:00:00Z`),
  );
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "Saturday" from 6 (Monday is 1). */
export function weekdayName(iso: number, locale: string): string {
  // 5 January 2026 is a Monday
  return new Intl.DateTimeFormat(longDate(locale), { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, 0, 4 + iso)),
  );
}

/** One step of a price as a sentence a host reads: "Saturday nights sell for more". */
export function reason(step: PriceStep, t: Say, holiday: Say, locale: string): string {
  const p = step.params;
  const up = step.toMinor >= step.fromMinor;
  const n = (k: string): number => Number(p[k] ?? 0);
  switch (step.factor) {
    case "season": {
      const kind = p["basis"] === "typical" ? "seasonTypical" : "season";
      return t(`step.${kind}${up ? "Up" : "Down"}`, {
        month: monthName(String(p["month"]), locale),
      });
    }
    case "own_season":
      return t("step.ownSeason", { name: String(p["name"]) });
    case "weekday":
      return t(`step.weekday${up ? "Up" : "Down"}`, { weekday: weekdayName(n("weekday"), locale) });
    case "holiday":
      return t("step.holiday", {
        holiday: holiday(String(p["code"])),
        date: day(String(p["date"]), locale),
      });
    case "pace":
      return t(`step.pace${up ? "Up" : "Down"}`, { booked: n("booked"), usual: n("usual") });
    case "rooms_left":
      return t("step.rooms", { left: n("left"), units: n("units") });
    case "last_minute":
      return t("step.lastMinute", { days: n("days") });
    case "far_out":
      return t("step.farOut", { days: n("days") });
    case "gap":
      return t("step.gap", { nights: n("nights") });
    case "step":
      return t("step.step", { max: n("max") });
    case "rounding":
    case "floor":
    case "ceiling":
      return t(`step.${step.factor}`);
  }
}

/** "+12%", "−4%": how much one step moved the price. */
export function stepPercent(step: PriceStep, locale: string): string {
  const ratio = (step.toMinor - step.fromMinor) / Math.max(1, step.fromMinor);
  const s = new Intl.NumberFormat(longDate(locale), {
    style: "percent",
    maximumFractionDigits: Math.abs(ratio) < 0.0095 ? 1 : 0,
  }).format(Math.abs(ratio));
  return signed(ratio, s, locale);
}
