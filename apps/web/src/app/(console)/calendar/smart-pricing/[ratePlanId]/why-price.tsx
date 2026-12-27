"use client";

import { useLocale, useTranslations } from "next-intl";
import type { PricedNight } from "@pms/core";
import { factorText, signedMoney, signedPercent, type Say } from "@/components/smart-pricing-text";
import { cn } from "@/components/ui";
import { money } from "@/lib/format";

/** "Why €142": every step of the sum, the discounts that were not used, and the stay rule. */
export function WhyPrice({
  night,
  currency,
  minStayNow,
}: {
  night: PricedNight;
  currency: string;
  minStayNow: number;
}) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const say = t as unknown as Say;
  const used = night.factors.filter((f) => !f.skipped);
  const skipped = night.factors.filter((f) => f.skipped);
  return (
    <div className="text-sm">
      <dl className="flex flex-col" data-testid="why-price">
        {used.map((f, i) => {
          const { label, hint } = factorText(f, say, currency, locale);
          return (
            <div
              key={f.key}
              className={cn("flex gap-3 py-1.5", i > 0 && "border-t border-default")}
              data-factor={f.key}
            >
              <dt className="min-w-0 flex-1">
                {label}
                {f.bps !== 0 ? (
                  <span className="text-muted"> {signedPercent(f.bps, locale)}</span>
                ) : null}
                {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
              </dt>
              <dd className="shrink-0 tabular-nums">
                {f.key === "base"
                  ? money(f.amountMinor, currency, locale)
                  : signedMoney(f.amountMinor, currency, locale)}
              </dd>
            </div>
          );
        })}
        <div className="flex gap-3 border-t border-foreground pt-2 font-bold">
          <dt className="flex-1">{t("why.total")}</dt>
          <dd className="tabular-nums" data-testid="why-total">
            {money(night.priceMinor, currency, locale)}
          </dd>
        </div>
      </dl>
      {skipped.length > 0 ? (
        <p className="mt-2 text-xs text-muted">
          {t("why.skipped", {
            list: new Intl.ListFormat(locale, { type: "conjunction" }).format(
              skipped.map(
                (f) =>
                  `${factorText(f, say, currency, locale).label} ${signedPercent(f.bps, locale)}`,
              ),
            ),
          })}
        </p>
      ) : null}
      {night.minStay !== null && night.minStayReason !== null ? (
        <p className="mt-2 rounded-control bg-accent-soft px-3 py-2 text-xs text-accent-soft-foreground">
          {t(`stay.${night.minStayReason}`, { from: minStayNow, to: night.minStay })}
        </p>
      ) : null}
    </div>
  );
}
