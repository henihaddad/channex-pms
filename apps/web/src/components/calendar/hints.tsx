"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import { Button } from "@/components/ui";
import { money, signed } from "@/lib/format";

const row = "flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2";

/**
 * What the calendar would do next, in one strip above the nights: better prices, gaps nobody can
 * book, and proposals waiting in Pricing import. Each line names the gain and has its answer
 * beside it, and every answer can be undone.
 */
export function CalendarHints({
  tips,
  gaps,
  imports,
  smartOff,
  pricingHref,
  busy,
  onUseTips,
  onOpenGaps,
  onClose,
  closeLabel,
  reviewLabel,
}: {
  tips: { n: number; gains: ReadonlyArray<{ currency: string; minor: number }> };
  gaps: number;
  imports: ReadonlyArray<{ title: string; link: string }>;
  /** Smart pricing is off everywhere on screen. */
  smartOff: boolean;
  pricingHref: string;
  busy: boolean;
  onUseTips: () => void;
  onOpenGaps: () => void;
  onClose: () => void;
  closeLabel: string;
  reviewLabel: string;
}) {
  const t = useTranslations("nightCard");
  const locale = useLocale();
  const gain = tips.gains
    .filter((g) => g.minor > 0)
    .map((g) => signed(g.minor, money(g.minor, g.currency, locale), locale))
    .join(" · ");
  const nothing = tips.n === 0 && gaps === 0 && imports.length === 0;
  return (
    <div
      className="flex items-start gap-3 rounded-card border border-amber-300 bg-amber-50 px-4 py-2.5 text-[13px] dark:bg-warning-soft"
      data-testid="price-tips-banner"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-x-8 gap-y-2.5 xl:flex-row">
        {tips.n > 0 ? (
          <div className={row}>
            <p className="min-w-0 flex-1 basis-56">
              <span aria-hidden="true" className="me-1.5 text-warning-soft-foreground">
                ✦
              </span>
              <strong>{t("tips.lead", { n: tips.n })}</strong>
              {gain ? (
                <>
                  {" "}
                  <bdi dir="ltr" className="font-bold text-success-soft-foreground tabular-nums">
                    {gain}
                  </bdi>
                </>
              ) : null}{" "}
              <Link href={pricingHref} className="text-muted underline underline-offset-2">
                {t("tips.how")}
              </Link>
            </p>
            <Button size="sm" disabled={busy} onClick={onUseTips} data-testid="use-all-tips">
              {t("tips.applyAll", { n: tips.n })}
            </Button>
          </div>
        ) : null}
        {gaps > 0 ? (
          <div className={row}>
            <p className="min-w-0 flex-1 basis-56">{t("gaps.lead", { n: gaps })}</p>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={onOpenGaps}
              data-testid="open-gaps"
            >
              {t("gaps.fix", { n: gaps })}
            </Button>
          </div>
        ) : null}
        {imports.length > 0 ? (
          <div className={row}>
            <p className="min-w-0 flex-1 basis-56 text-muted">
              {imports.map((i) => i.title).join(" · ")}
            </p>
            <Link
              href={imports[0]!.link}
              className="inline-flex h-8 items-center rounded-full border border-border bg-surface px-3 font-semibold"
            >
              {reviewLabel}
            </Link>
          </div>
        ) : null}
        {nothing ? (
          <div className={row}>
            <p className="min-w-0 flex-1 basis-56 text-muted">
              {t(smartOff ? "tips.off" : "tips.none")}
            </p>
            <Link
              href={pricingHref}
              className="inline-flex h-8 items-center rounded-full border border-border bg-surface px-3 font-semibold"
            >
              {t(smartOff ? "tips.setUp" : "tips.how")}
            </Link>
          </div>
        ) : null}
      </div>
      <button
        type="button"
        aria-label={closeLabel}
        className="inline-grid size-8 shrink-0 place-items-center rounded-full text-muted hover:bg-black/5 hover:text-foreground pointer-coarse:size-11"
        onClick={onClose}
      >
        <span aria-hidden="true">✕</span>
      </button>
    </div>
  );
}
