"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import { Button, Checkbox, Segmented } from "@/components/ui";
import { day, money } from "@/lib/format";
import { reason, type Say } from "@/components/smart-pricing/reasons";
import type { EmptyPlace } from "@/server/today";
import { changesOf, newPrice, type How } from "./lower";

/** The empty nights of the week, place by place: what each asks now, and what it would ask. */
export function PricesPanel({
  places,
  how,
  onHow,
  skip,
  onSkip,
  onApply,
  busy,
}: {
  places: readonly EmptyPlace[];
  how: How;
  onHow: (how: How) => void;
  skip: ReadonlySet<string>;
  onSkip: (ratePlanId: string, skipped: boolean) => void;
  /** Absent for somebody who may look but not change prices. */
  onApply: (() => void) | null;
  busy: boolean;
}) {
  const t = useTranslations("today");
  const tp = useTranslations("smartPricing");
  const th = useTranslations("holidays");
  const locale = useLocale();
  const n = changesOf(places, how, skip).length;
  const anything = places.some((p) => p.nights.some((x) => newPrice(p, x, how)));
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        label={t("prices.how")}
        value={how}
        onChange={onHow}
        size="sm"
        className="self-start"
        testId="how-much"
        options={[
          { value: "tips", label: t("prices.tips") },
          { value: "ten", label: t("prices.ten") },
          { value: "twenty", label: t("prices.twenty") },
        ]}
      />
      {anything ? null : <p className="text-sm text-muted">{t("prices.none")}</p>}
      <ul className="flex flex-col gap-4">
        {places.map((p) => {
          const moves = p.nights.some((x) => newPrice(p, x, how));
          const why =
            how === "tips" ? p.nights.find((x) => x.toMinor !== null && x.why)?.why : null;
          return (
            <li key={p.ratePlanId} data-testid="empty-place">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <Checkbox
                  checked={moves && !skip.has(p.ratePlanId)}
                  disabled={!moves || !onApply}
                  onChange={(on) => onSkip(p.ratePlanId, !on)}
                  className="font-semibold"
                >
                  <span dir="auto">{p.place}</span>
                </Checkbox>
                <span className="text-xs text-muted">
                  {why
                    ? reason(why, tp as unknown as Say, th as unknown as Say, locale)
                    : how !== "tips" && p.floorMinor !== null
                      ? t("prices.floor", { price: money(p.floorMinor, p.currency, locale) })
                      : null}
                </span>
              </div>
              <ul className="mt-2 flex flex-wrap gap-2 ps-7">
                {p.nights.map((x) => {
                  const next = newPrice(p, x, how);
                  const now = money(x.nowMinor, p.currency, locale);
                  return (
                    <li
                      key={x.date}
                      className="min-w-24 rounded-xl border border-border bg-surface px-3 py-2"
                      data-testid="empty-night"
                    >
                      <span className="block text-[11px] text-muted">{day(x.date, locale)}</span>
                      {next && next.toMinor !== x.nowMinor ? (
                        <span className="text-sm">
                          <ins className="font-bold no-underline tabular-nums">
                            {money(next.toMinor, p.currency, locale)}
                          </ins>{" "}
                          <del className="text-xs text-muted tabular-nums">{now}</del>
                        </span>
                      ) : (
                        <span className="text-sm text-muted tabular-nums">{now}</span>
                      )}
                      {next?.minStay ? (
                        <span className="block text-[11px] text-muted">
                          {t("prices.minStay", { next: next.minStay, now: x.minStay })}
                        </span>
                      ) : null}
                      {x.units > 1 ? (
                        <span className="block text-[11px] text-muted">
                          {t("prices.free", { free: x.free, units: x.units })}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-[1_1_14rem] text-[12.5px] text-muted">
          {places.some((p) => !p.on) ? (
            <>
              {t("prices.off")}{" "}
              <Link href="/calendar/pricing" className="font-semibold underline">
                {t("prices.setup")}
              </Link>
            </>
          ) : null}
        </p>
        {onApply ? (
          <Button size="sm" onClick={onApply} disabled={busy || n === 0} data-testid="lower-prices">
            {busy ? t("working") : t("prices.apply", { n })}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
