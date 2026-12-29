"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { NightView } from "@/server/night";
import { Button } from "@/components/ui";
import { WhySteps } from "@/components/smart-pricing/why";
import { money } from "@/lib/format";

/**
 * Everything about one night that the grid does not carry, and a way to ask for it again. It is
 * read once more whenever the night changes, with the last answer on screen until the next is
 * there. Undefined while the first is on its way, null when it could not be read.
 */
export function useNight(
  ratePlanId: string | null,
  date: string | null,
  version: number,
): [night: NightView | null | undefined, again: () => void] {
  const [night, setNight] = useState<{ of: string; value: NightView | null } | null>(null);
  const [asked, setAsked] = useState(0);
  const of = `${ratePlanId ?? ""}|${date ?? ""}`;
  useEffect(() => {
    if (!ratePlanId || !date) return;
    const stop = new AbortController();
    const q = new URLSearchParams({ ratePlanId, date });
    fetch(`/api/v1/ari/night?${q.toString()}`, { cache: "no-store", signal: stop.signal })
      .then((r) => (r.ok ? (r.json() as Promise<NightView>) : null))
      .then((value) => setNight({ of, value }))
      .catch(() => {
        if (!stop.signal.aborted) setNight({ of, value: null });
      });
    return () => stop.abort();
  }, [of, ratePlanId, date, version, asked]);
  const again = () => {
    setNight(null);
    setAsked((n) => n + 1);
  };
  return [night?.of === of ? night.value : undefined, again];
}

/**
 * The better price for the selected night, why it is better, and the two answers to it. The
 * figure comes from the grid, so it is there at once; the reasons arrive a moment later.
 */
export function SmartNight({
  priceMinor,
  nowMinor,
  minStay,
  currency,
  night,
  busy,
  onUse,
  onDismiss,
}: {
  priceMinor: number;
  nowMinor: number | undefined;
  minStay: number | null;
  currency: string;
  night: NightView | null | undefined;
  busy: boolean;
  onUse: () => void;
  onDismiss: () => void;
}) {
  const t = useTranslations("nightCard");
  const ts = useTranslations("stays");
  const locale = useLocale();
  const cur = (minor: number) => money(minor, currency, locale);
  return (
    <section
      className="flex flex-col gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:bg-warning-soft"
      data-testid="smart-night"
    >
      <p className="flex items-baseline justify-between gap-2">
        <span className="font-semibold text-warning-soft-foreground">
          <span aria-hidden="true">✦ </span>
          {t("smart")}
        </span>
        <span className="text-[15px] font-bold tabular-nums">
          {nowMinor === undefined
            ? cur(priceMinor)
            : t("smartNow", { price: cur(priceMinor), now: cur(nowMinor) })}
        </span>
      </p>
      {minStay !== null ? (
        <p className="text-muted">{t("minStay", { nights: ts("nights", { n: minStay }) })}</p>
      ) : null}
      {night?.smart ? (
        <WhySteps
          baseMinor={night.smart.baselineMinor ?? night.smart.priceMinor}
          priceMinor={night.smart.priceMinor}
          steps={night.smart.steps}
          currency={currency}
          compact
        />
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy} onClick={onUse} data-testid="use-smart-price">
          {t("use", { price: cur(priceMinor) })}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={onDismiss}
          data-testid="dismiss-smart-price"
        >
          {t("notThis")}
        </Button>
      </div>
    </section>
  );
}
