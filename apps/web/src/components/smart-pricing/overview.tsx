"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import {
  applyTipsAction,
  suggestForAction,
} from "@/app/(console)/calendar/pricing/pricing.actions";
import { ListingThumb } from "@/components/calendar-shared";
import { Button, Card, Chip, Input, Stat, useToast } from "@/components/ui";
import { money, percent } from "@/lib/format";
import type { PlaceView } from "./types";
import { undoPrices } from "./undo";

const MODE_COLOUR = { off: "default", suggest: "accent", autopilot: "success" } as const;

/** Every place, what waits for a yes, and what smart pricing has earned, on one page. */
export function PricingOverview({
  places,
  highlight,
}: {
  places: PlaceView[];
  /** The property an alert or the calendar sent the host here for. */
  highlight?: string;
}) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const router = useRouter();
  const [toast, show] = useToast();
  const [pending, start] = useTransition();
  const [q, setQ] = useState("");

  const off = places.filter((p) => p.settings.mode === "off");
  const on = places.length - off.length;
  const suggesting = places.filter((p) => p.settings.mode === "suggest" && p.totals?.open);
  const waiting = suggesting.reduce((a, p) => a + p.totals!.open, 0);
  const earnedNights = places.reduce((a, p) => a + (p.earned?.nights ?? 0), 0);
  /** One figure per currency, never added together. */
  const perCurrency = (value: (p: PlaceView) => number): string => {
    const by = new Map<string, number>();
    for (const p of places) {
      const v = value(p);
      if (v !== 0) by.set(p.currency, (by.get(p.currency) ?? 0) + v);
    }
    return [...by].map(([c, v]) => money(v, c, locale)).join(" · ");
  };
  const value = perCurrency((p) => Math.max(0, p.totals?.openValueMinor ?? 0));

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return places
      .filter((p) => !needle || `${p.name} ${p.city ?? ""}`.toLowerCase().includes(needle))
      .sort(
        (a, b) =>
          Number(b.propertyId === highlight) - Number(a.propertyId === highlight) ||
          (b.totals?.open ?? 0) - (a.totals?.open ?? 0) ||
          a.name.localeCompare(b.name, locale),
      );
  }, [places, q, highlight, locale]);

  const apply = (ratePlanIds: string[]) =>
    start(async () => {
      try {
        const r = await applyTipsAction({ ratePlanIds });
        show(
          r.nights === 0
            ? { text: t("appliedNone"), error: true }
            : {
                text: t("applied", { n: r.nights }),
                action: {
                  label: t("undo"),
                  run: async () => {
                    const ok = await undoPrices(r.undo);
                    show({ text: ok ? t("undone") : t("failed"), error: !ok });
                    router.refresh();
                  },
                },
              },
        );
        router.refresh();
      } catch {
        show({ text: t("failed"), error: true });
      }
    });
  const turnOn = () =>
    start(async () => {
      try {
        const r = await suggestForAction(off.map((p) => p.ratePlanId));
        show({ text: t("started", { n: r.suggested }) });
        router.refresh();
      } catch {
        show({ text: t("failed"), error: true });
      }
    });

  if (on === 0)
    return (
      <>
        {toast}
        <Card className="overflow-hidden">
          <div className="grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
            <div>
              <Chip color="success" size="sm">
                {t("free")}
              </Chip>
              <h2 className="mt-3 font-display text-2xl font-bold tracking-tight">
                {t("startTitle")}
              </h2>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">{t("startBody")}</p>
              <Button
                size="lg"
                className="mt-5"
                onClick={turnOn}
                disabled={pending}
                data-testid="pricing-start"
              >
                {t("startAll", { n: off.length })}
              </Button>
            </div>
            <Sketch />
          </div>
        </Card>
        <PlaceList places={shown} pending={pending} onApply={apply} />
      </>
    );

  return (
    <>
      {toast}
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          testId="pricing-waiting"
          label={t("waiting")}
          value={t("waitingNights", { n: waiting })}
          hint={
            waiting === 0
              ? t("nothingWaiting")
              : value
                ? t("waitingValue", { amount: value })
                : t("waitingLess")
          }
        />
        <Stat
          testId="pricing-earned"
          label={t("earned")}
          value={earnedNights > 0 ? perCurrency((p) => p.earned?.netMinor ?? 0) || "0" : "—"}
          hint={earnedNights > 0 ? t("earnedHint", { n: earnedNights }) : t("earnedNone")}
        />
        <Stat
          label={t("places")}
          value={`${String(on)} / ${String(places.length)}`}
          hint={t("placesHint", {
            auto: places.filter((p) => p.settings.mode === "autopilot").length,
            suggest: places.filter((p) => p.settings.mode === "suggest").length,
            off: off.length,
          })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        {places.length > 6 ? (
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("search")}
            aria-label={t("search")}
            className="max-w-64"
          />
        ) : null}
        <span className="flex-1" />
        {off.length > 0 ? (
          <Button variant="secondary" onClick={turnOn} disabled={pending}>
            {t("startRest", { n: off.length })}
          </Button>
        ) : null}
        {waiting > 0 ? (
          <Button
            onClick={() => apply(suggesting.map((p) => p.ratePlanId))}
            disabled={pending}
            data-testid="apply-everything"
          >
            {t("applyAll", { n: waiting })}
          </Button>
        ) : null}
      </div>
      <PlaceList places={shown} pending={pending} onApply={apply} />
    </>
  );
}

function PlaceList({
  places,
  pending,
  onApply,
}: {
  places: PlaceView[];
  pending: boolean;
  onApply: (ratePlanIds: string[]) => void;
}) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  if (places.length === 0) return <p className="text-sm text-muted">{t("noMatch")}</p>;
  return (
    <ul className="overflow-hidden rounded-card border border-border bg-surface">
      {places.map((p) => {
        const cur = p.currency;
        const amount = (v: number | null) => money(v, cur, locale);
        const x = p.totals;
        const mode = p.settings.mode;
        const { minMinor: lo, maxMinor: hi } = p.settings;
        const shift =
          x && x.nowMinor && x.suggestedMinor ? x.suggestedMinor / x.nowMinor - 1 : null;
        return (
          <li
            key={p.ratePlanId}
            className="relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-2 border-b border-border px-4 py-3.5 last:border-b-0 hover:bg-surface-secondary lg:grid-cols-[auto_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.7fr)_9rem]"
            data-testid="pricing-place"
          >
            <ListingThumb property={{ title: p.name, photoUrl: p.photoUrl }} />
            <div className="min-w-0">
              <Link
                href={`/calendar/pricing/${p.ratePlanId}`}
                className="block truncate text-sm font-semibold text-foreground no-underline after:absolute after:inset-0"
                aria-label={t("openPlace", { place: p.name })}
              >
                {p.name}
              </Link>
              <span className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                <Chip size="sm" color={MODE_COLOUR[mode]}>
                  {t(`mode.${mode}`)}
                </Chip>
                <span className="truncate">{p.city}</span>
              </span>
            </div>
            {mode === "off" ? (
              <span className="col-start-2 text-sm font-semibold text-accent lg:col-span-3 lg:col-start-auto">
                {t("seeSuggestions")}
              </span>
            ) : (
              <>
                <div className="col-start-2 text-sm lg:col-start-auto">
                  <span className="block text-xs text-muted">{t("col.month")}</span>
                  {x && x.nowMinor !== null ? (
                    <span className="tabular-nums">
                      {amount(whole(x.nowMinor))}{" "}
                      {shift !== null && Math.abs(shift) >= 0.005 ? (
                        <>
                          <span
                            aria-hidden="true"
                            className="text-muted rtl:inline-block rtl:-scale-x-100"
                          >
                            →
                          </span>{" "}
                          <span className="font-semibold">{amount(whole(x.suggestedMinor!))}</span>{" "}
                          <bdi
                            dir="ltr"
                            className={
                              shift > 0
                                ? "text-xs font-semibold text-success"
                                : "text-xs font-semibold text-warning"
                            }
                          >
                            {shift > 0 ? "+" : "−"}
                            {percent(Math.abs(shift), { locale })}
                          </bdi>
                        </>
                      ) : null}
                    </span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
                <div className="col-start-2 text-sm lg:col-start-auto">
                  <span className="block text-xs text-muted">{t("col.limits")}</span>
                  <span className={lo === null && hi === null ? "text-muted" : "tabular-nums"}>
                    {lo !== null && hi !== null
                      ? t("fromTo", { min: amount(lo), max: amount(hi) })
                      : lo !== null
                        ? t("fromOnly", { min: amount(lo) })
                        : hi !== null
                          ? t("toOnly", { max: amount(hi) })
                          : t("noLimits")}
                  </span>
                  {x && x.atFloor + x.atCeiling > 0 ? (
                    <span className="block text-xs text-warning-soft-foreground">
                      {x.atFloor >= x.atCeiling
                        ? t("atFloor", { n: x.atFloor })
                        : t("atCeiling", { n: x.atCeiling })}
                    </span>
                  ) : null}
                </div>
                <div className="col-start-2 text-sm lg:col-start-auto">
                  <span className="block text-xs text-muted">{t("col.earned")}</span>
                  <span className="tabular-nums">{p.earned ? amount(p.earned.netMinor) : "—"}</span>
                </div>
              </>
            )}
            <div className="relative col-start-3 row-start-1 flex justify-end lg:col-start-auto lg:row-start-auto">
              {mode === "suggest" && x && x.open > 0 ? (
                <Button
                  size="sm"
                  variant="soft"
                  onClick={() => onApply([p.ratePlanId])}
                  disabled={pending}
                  title={t("upDown", { up: x.up, down: x.down })}
                  aria-label={`${t("applyN", { n: x.open })}: ${p.name}`}
                >
                  {t("applyN", { n: x.open })}
                </Button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** An average is not a price: show it in whole units of the currency. */
const whole = (minor: number): number => Math.round(minor / 100) * 100;

/** What the months ahead look like, as a drawing: an illustration, so it carries no numbers. */
const Sketch = () => (
  <svg viewBox="0 0 400 170" aria-hidden="true" className="hidden w-full lg:block rtl:-scale-x-100">
    {[34, 78, 122].map((y) => (
      <line key={y} x1="0" x2="400" y1={y} y2={y} stroke="var(--border)" />
    ))}
    <path
      d="M0 96H56V88H98V96H168V88H210V96H280V88H322V96H400"
      fill="none"
      stroke="var(--border-control)"
      strokeWidth="2"
    />
    <path
      d="M0 104H28V98H56V62H84V70H98V108H140V100H168V46H196V38H210V84H252V92H280V54H308V30H336V66H364V88H400"
      fill="none"
      stroke="var(--accent)"
      strokeWidth="2.5"
      strokeLinejoin="round"
    />
    <rect
      x="316"
      y="6"
      width="9"
      height="9"
      rx="1.5"
      transform="rotate(45 320 10)"
      fill="var(--badge)"
    />
    {[14, 28, 98, 112, 126, 210, 224, 336].map((x) => (
      <rect
        key={x}
        x={x}
        y="150"
        width="12"
        height="7"
        rx="2"
        fill="var(--foreground)"
        opacity="0.22"
      />
    ))}
  </svg>
);
