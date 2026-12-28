import { Money, type FactorKey, type PriceFactor } from "@pms/core";
import { capital, money } from "../lib/format";

/** The one thing these helpers need from next-intl, so server and client components share them. */
export type Say = (key: string, values?: Record<string, string | number>) => string;

const tag = (locale: string): string => (locale === "en" ? "en-GB" : locale);

/** "+15%", "−20%": a step's share of the price, signed. */
export function signedPercent(bps: number, locale: string): string {
  return new Intl.NumberFormat(tag(locale), {
    style: "percent",
    signDisplay: "exceptZero",
    maximumFractionDigits: 1,
  })
    .format(bps / 10_000)
    .replace("-", "−");
}

/** An average or an estimate, to the whole unit: "€120", because "€119.63" claims to know more. */
export function roughMoney(
  minor: number | null | undefined,
  currency: string,
  locale: string,
): string {
  if (minor === null || minor === undefined) return money(minor, currency, locale);
  const unit = 10 ** Money.exponent(currency);
  return money(Math.round(minor / unit) * unit, currency, locale);
}

/** "+€18", "−€24" */
export function signedMoney(minor: number, currency: string, locale: string): string {
  return minor > 0 ? `+${money(minor, currency, locale)}` : money(minor, currency, locale);
}

export const monthName = (
  month: number,
  locale: string,
  width: "long" | "short" | "narrow" = "long",
): string =>
  new Intl.DateTimeFormat(tag(locale), { month: width, timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, month - 1, 1)),
  );

/** Monday is 1. */
export const weekdayName = (
  weekday: number,
  locale: string,
  width: "long" | "short" | "narrow" = "long",
): string =>
  new Intl.DateTimeFormat(tag(locale), { weekday: width, timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, 5, weekday)), // 1 June 2026 was a Monday
  );

const whole = (bps: unknown): number => Math.round(Number(bps) / 100);

/** One step of a price, as a name and the numbers behind it, in the reader's language. */
export function factorText(
  f: PriceFactor,
  t: Say,
  currency: string,
  locale: string,
): { label: string; hint: string | null } {
  const d = f.detail;
  const n = (k: string): number => Number(d[k] ?? 0);
  switch (f.key) {
    case "base":
      return { label: t("factor.base"), hint: null };
    case "month":
      return { label: capital(monthName(n("month"), locale), locale), hint: null };
    case "weekday":
      return {
        label: t("factor.weekday", { day: weekdayName(n("weekday"), locale) }),
        hint: null,
      };
    case "event":
      return { label: String(d.name ?? ""), hint: null };
    case "demand":
      return {
        label: f.bps > 0 ? t("factor.demandUp") : t("factor.demandDown"),
        hint: t("factor.demandHint", {
          booked: n("booked"),
          sellable: n("sellable"),
          usual: whole(d.expectedBps),
        }),
      };
    case "far_out":
      return { label: t("factor.farOut"), hint: t("factor.leadHint", { n: n("lead") }) };
    case "last_minute":
      return {
        label: t("factor.lastMinute"),
        hint: n("lead") <= 0 ? t("factor.today") : t("factor.leadHint", { n: n("lead") }),
      };
    case "gap":
      return { label: t("factor.gap", { n: n("nights") }), hint: null };
    case "rounding":
      return { label: t("factor.rounding"), hint: null };
    case "floor":
      return {
        label: t("factor.floor"),
        hint: t("factor.limitHint", { price: money(n("minor"), currency, locale) }),
      };
    case "ceiling":
      return {
        label: t("factor.ceiling"),
        hint: t("factor.limitHint", { price: money(n("minor"), currency, locale) }),
      };
  }
}

/** What is particular to this night comes before what is true of every night in its month. */
const PARTICULAR: ReadonlySet<FactorKey> = new Set([
  "event",
  "demand",
  "last_minute",
  "gap",
  "far_out",
]);

/** The step that says most about a price, for a one-line reason in a list. */
export function mainReason(factors: readonly PriceFactor[]): PriceFactor | undefined {
  const moved = factors.filter(
    (f) => f.key !== "base" && f.key !== "rounding" && f.amountMinor !== 0,
  );
  const own = moved.filter((f) => PARTICULAR.has(f.key));
  return (own.length > 0 ? own : moved).reduce<PriceFactor | undefined>(
    (best, f) => (!best || Math.abs(f.amountMinor) > Math.abs(best.amountMinor) ? f : best),
    undefined,
  );
}
