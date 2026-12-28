"use client";

import { useLocale, useTranslations } from "next-intl";
import type { LookBack } from "@pms/core";
import { Card } from "@/components/ui";
import { roughMoney } from "@/components/smart-pricing-text";

/**
 * YR-3 on screen: the last 90 nights, and what these rules would have asked for them. What
 * happened is stated as fact; what would have happened is not claimed, only given as a sum the
 * reader can judge.
 */
export function LookBackCard({ past, currency }: { past: LookBack; currency: string }) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const m = (v: number | null): string => roughMoney(v, currency, locale);
  const column = (title: string, rows: Array<[string, string]>, note?: string): React.ReactNode => (
    <div className="flex-1 basis-64 rounded-control bg-surface-secondary p-4">
      <h3 className="text-sm font-semibold">{title}</h3>
      <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="text-end font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {note ? <p className="mt-2 text-xs text-muted">{note}</p> : null}
    </div>
  );
  return (
    <Card
      title={t("back.title", { n: past.nights.length })}
      description={t("back.lead")}
      id="look-back"
      data-testid="look-back"
    >
      <div className="flex flex-wrap gap-4">
        {column(t("back.sold", { n: past.soldNights }), [
          [t("back.paid"), m(past.soldAverageMinor)],
          [t("back.rules"), m(past.soldRulesAverageMinor)],
        ])}
        {column(
          t("back.empty", { n: past.emptyNights }),
          [
            [t("back.asked"), m(past.emptyAskedAverageMinor)],
            [t("back.rules"), m(past.emptyRulesAverageMinor)],
          ],
          past.loweredNights > 0
            ? t("back.quarter", {
                n: past.loweredNights,
                sum: m(Math.round(past.loweredTotalMinor / 4)),
              })
            : undefined,
        )}
      </div>
    </Card>
  );
}
