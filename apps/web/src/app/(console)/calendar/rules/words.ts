import {
  Money,
  WEEKDAYS,
  type DateSpan,
  type RuleAction,
  type RuleCondition,
  type RuleKind,
  type Weekday,
} from "@pms/core";
import { money, signedPercent } from "@/lib/format";
import type { NightGroup } from "@/lib/smart-pricing";

/**
 * A price rule in words (spec 06 §6.5): "Friday and Saturday nights" and "+12%". Whole phrases per
 * language, never glued fragments, and the same words in the list, the editor and the review.
 */

/** What both `getTranslations("priceRules")` and `useTranslations("priceRules")` can do. */
export type Say = (key: string, values?: Record<string, string | number>) => string;

const tag = (locale: string): string => (locale === "en" ? "en-GB" : locale);

const dayMonth = (iso: string, locale: string, year: boolean): string =>
  new Intl.DateTimeFormat(tag(locale), {
    day: "numeric",
    month: "short",
    ...(year ? { year: "numeric" as const } : {}),
    timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));

/** 1 January 2024 was a Monday, the first of `WEEKDAYS`. */
export const weekdayName = (day: Weekday, locale: string, style: "long" | "short"): string =>
  new Intl.DateTimeFormat(tag(locale), { weekday: style, timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 1 + WEEKDAYS.indexOf(day))),
  );

export const listWords = (items: readonly string[], locale: string): string =>
  new Intl.ListFormat(tag(locale), { type: "conjunction" }).format(items);

/** "2,064": a count as it reads on screen. */
export const countWords = (n: number, locale: string): string =>
  new Intl.NumberFormat(tag(locale)).format(n);

export function spanWords(span: DateSpan, say: Say, locale: string): string {
  if (span.yearly)
    return say("when.datesYearly", {
      from: dayMonth(span.from, locale, false),
      to: dayMonth(span.to, locale, false),
    });
  const oneYear = span.from.slice(0, 4) === span.to.slice(0, 4);
  return say("when.dates", {
    from: dayMonth(span.from, locale, !oneYear),
    to: dayMonth(span.to, locale, true),
  });
}

const lowerFirst = (s: string, locale: string) =>
  s.charAt(0).toLocaleLowerCase(locale) + s.slice(1);

/** When a rule counts, as one phrase. */
export function conditionWords(c: RuleCondition, say: Say, locale: string): string {
  const base = ((): string => {
    switch (c.kind) {
      case "dates":
        return spanWords(c, say, locale);
      case "weekday": {
        const days = WEEKDAYS.filter((d) => c.days.includes(d));
        if (days.length === 7) return say("when.everyDay");
        return say("when.weekday", {
          days: listWords(
            days.map((d) => weekdayName(d, locale, "long")),
            locale,
          ),
        });
      }
      case "lead_time":
        if (c.minDays === null) return say("when.leadMax", { n: c.maxDays ?? 0 });
        if (c.maxDays === null) return say("when.leadMin", { n: c.minDays });
        return say("when.leadBetween", { min: c.minDays, max: c.maxDays });
      case "occupancy": {
        const range =
          c.minPct === null
            ? say("when.rangeMax", { max: c.maxPct ?? 100 })
            : c.maxPct === null
              ? say("when.rangeMin", { min: c.minPct })
              : say("when.rangeBetween", { min: c.minPct, max: c.maxPct });
        const when = say(`when.measure.${c.measure}`, { range });
        return c.withinDays === null ? when : say("when.within", { when, n: c.withinDays });
      }
      case "gap":
        return say("when.gap", { n: c.maxNights });
    }
  })();
  return c.kind !== "dates" && c.during
    ? say("when.during", { when: base, span: lowerFirst(spanWords(c.during, say, locale), locale) })
    : base;
}

/** What a rule does: its price change and, when it has one, its minimum stay. */
export function actionWords(
  a: RuleAction,
  kind: RuleKind,
  say: Say,
  locale: string,
): { price: string; stay: string | null } {
  return {
    price: a.adjustBps === 0 ? say("then.samePrice") : signedPercent(a.adjustBps, locale),
    stay: a.minStay
      ? say(a.minStay.op === "atLeast" ? "then.stayAtLeast" : "then.stayDownTo", {
          n: a.minStay.nights,
        })
      : kind === "gap"
        ? say("then.stayFits")
        : null,
  };
}

/** "Fri 2 Jan", "Fri 2 to Sat 3 Jan": the nights of one line. */
export function nightsWords(g: Pick<NightGroup, "from" | "to">, locale: string): string {
  const f = new Intl.DateTimeFormat(tag(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const from = new Date(`${g.from}T00:00:00Z`);
  const to = new Date(`${g.to}T00:00:00Z`);
  // browsers and the server put different spaces around the dash of a range
  return (g.from === g.to ? f.format(from) : f.formatRange(from, to)).replace(/\s/g, " ");
}

/** "5 min ago", "yesterday": when something happened. */
export function agoWords(iso: string, now: Date, locale: string): string {
  const f = new Intl.RelativeTimeFormat(tag(locale), { numeric: "auto", style: "short" });
  const minutes = Math.min(0, Math.round((new Date(iso).getTime() - now.getTime()) / 60_000));
  if (minutes > -60) return f.format(minutes, "minute");
  if (minutes > -60 * 24) return f.format(Math.round(minutes / 60), "hour");
  return f.format(Math.round(minutes / (60 * 24)), "day");
}

/** What prices would add or cost, signed and in whole units: "+€1,240", "−€80", "€0". */
export function estimate(minor: number, currency: string, locale: string): string {
  const unit = 10 ** Money.exponent(currency);
  const whole = Math.round(minor / unit) * unit;
  return whole > 0 ? `+${money(whole, currency, locale)}` : money(whole, currency, locale);
}
