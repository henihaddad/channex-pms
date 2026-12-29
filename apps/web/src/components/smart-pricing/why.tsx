"use client";

import { useLocale, useTranslations } from "next-intl";
import type { PriceStep } from "@pms/core";
import { oneUnit, wholeUnits } from "@/lib/amounts";
import { money } from "@/lib/format";
import { cn } from "@/components/ui";
import { reason, stepPercent, type Say } from "./reasons";

const LIMITS = new Set(["floor", "ceiling", "step", "rounding"]);

/**
 * How one price was made, from the average night to the final figure: a line per reason with
 * what it added or took. The figures are the ones the engine used, so they always add up.
 */
export function WhySteps({
  baseMinor,
  priceMinor,
  steps,
  currency,
  compact,
}: {
  baseMinor: number;
  priceMinor: number;
  steps: readonly PriceStep[];
  currency: string;
  /** In a hover card: the reasons only, without the running total. */
  compact?: boolean;
}) {
  const t = useTranslations("smartPricing");
  const th = useTranslations("holidays");
  const locale = useLocale();
  const amount = (v: number) => money(v, currency, locale);
  // cents on the way there are noise; rounding is worth a line only when it moved a whole unit
  const whole = (v: number) => amount(wholeUnits(v, currency));
  const shown = steps.filter(
    (s) =>
      s.factor !== "rounding" ||
      (!compact && Math.abs(s.toMinor - s.fromMinor) >= oneUnit(currency)),
  );
  return (
    <ol className={cn("text-sm", compact ? "space-y-1 text-xs" : "divide-y divide-border")}>
      {compact ? null : (
        <li className="flex items-baseline justify-between gap-3 py-2">
          <span className="text-muted">{t("whyBase")}</span>
          <span className="tabular-nums">{amount(baseMinor)}</span>
        </li>
      )}
      {shown.map((s, i) => {
        const up = s.toMinor >= s.fromMinor;
        return (
          <li
            key={i}
            className={cn("flex items-baseline justify-between gap-3", !compact && "py-2")}
          >
            <span className="min-w-0">
              {reason(s, t as unknown as Say, th as unknown as Say, locale)}
            </span>
            <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
              {LIMITS.has(s.factor) ? null : (
                <bdi
                  dir="ltr"
                  className={cn("font-semibold", up ? "text-success" : "text-warning")}
                >
                  {stepPercent(s, locale)}
                </bdi>
              )}
              {compact ? null : (
                <span className="w-16 text-end text-muted">{whole(s.toMinor)}</span>
              )}
            </span>
          </li>
        );
      })}
      {compact ? null : (
        <li className="flex items-baseline justify-between gap-3 py-2 font-bold">
          <span>{t("whyFinal")}</span>
          <span className="tabular-nums">{amount(priceMinor)}</span>
        </li>
      )}
    </ol>
  );
}
