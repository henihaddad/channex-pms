"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { NightChange } from "@pms/core";
import type { NightView } from "@/server/night";
import { Button } from "@/components/ui";
import { WhySteps } from "@/components/smart-pricing/why";
import { moment, money } from "@/lib/format";

/** Everything about one night that the grid does not carry; re-read when the night changes. */
export function useNight(ratePlanId: string | null, date: string | null, version: number) {
  const [night, setNight] = useState<{ key: string; value: NightView | null } | null>(null);
  const key = ratePlanId && date ? `${ratePlanId}|${date}|${String(version)}` : "";
  useEffect(() => {
    if (!ratePlanId || !date) return;
    const stop = new AbortController();
    const q = new URLSearchParams({ ratePlanId, date });
    fetch(`/api/v1/ari/night?${q.toString()}`, { cache: "no-store", signal: stop.signal })
      .then((r) => (r.ok ? (r.json() as Promise<NightView>) : null))
      .then((value) => setNight({ key, value }))
      .catch(() => undefined);
    return () => stop.abort();
  }, [key, ratePlanId, date]);
  return night?.key === key ? night.value : null;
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
  night: NightView | null;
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

/** One change of a night, in words: "€120 → €148 · minimum stay 3 → 2 nights". */
function changeWords(
  c: NightChange["changes"][number],
  t: (k: string, v?: Record<string, string | number>) => string,
  nights: (n: number) => string,
  amount: (minor: number) => string,
): string {
  // a longest stay of 0 is none
  const n = (v: unknown) => (typeof v === "number" && v > 0 ? nights(v) : "—");
  switch (c.key) {
    case "rate":
      return t("change.rate", {
        from: typeof c.from === "number" ? amount(c.from) : "—",
        to: typeof c.to === "number" ? amount(c.to) : "—",
      });
    case "minStay":
    case "maxStay":
      return t(`change.${c.key}`, { from: n(c.from), to: n(c.to) });
    case "stopSell":
      return t(c.to === true ? "change.blocked" : "change.opened");
    case "closedToArrival":
      return t(c.to === true ? "change.noArrival" : "change.arrival");
    case "closedToDeparture":
      return t(c.to === true ? "change.noDeparture" : "change.departure");
    default:
      return t("change.other");
  }
}

/** Who changed this night, when and how: a price nobody remembers setting is the usual question. */
export function NightHistory({ night, currency }: { night: NightView | null; currency: string }) {
  const t = useTranslations("nightCard");
  const ts = useTranslations("stays");
  const locale = useLocale();
  if (!night) return null;
  return (
    <details className="rounded-xl border border-border" data-testid="night-history">
      <summary className="cursor-pointer px-3 py-2 font-semibold text-muted select-none">
        {t("history")}
        {night.history.length > 0 ? ` · ${String(night.history.length)}` : ""}
      </summary>
      <ul className="flex flex-col gap-2.5 border-t border-border p-3">
        {night.history.length === 0 ? (
          <li className="text-muted">{t("noHistory")}</li>
        ) : (
          night.history.slice(0, 8).map((h, i) => (
            <li key={i}>
              <p className="font-semibold">
                {h.changes
                  .map((c) =>
                    changeWords(
                      c,
                      t as never,
                      (n) => ts("nights", { n }),
                      (minor) => money(minor, currency, locale),
                    ),
                  )
                  .join(" · ")}
              </p>
              <p className="text-muted">
                {moment(h.at, locale)} ·{" "}
                {h.how === "autopilot" ? t("system") : h.by || t("someone")}
                {h.how === "autopilot" ? "" : ` · ${t(`how.${h.how}`)}`}
              </p>
            </li>
          ))
        )}
      </ul>
    </details>
  );
}
