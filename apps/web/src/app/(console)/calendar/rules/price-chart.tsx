"use client";

import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { CurveNight } from "@pms/core";
import { cn } from "@/components/ui/cn";
import { day, dayMonth, money, signedPercent } from "@/lib/format";
import {
  CHART_NIGHTS,
  chartScale,
  chartStart,
  monthMarks,
  stepPath,
  type ChartScale,
} from "@/lib/price-curve";
import type { Say } from "./words";

/**
 * A listing's coming nights: the host's own price as a grey step, the price under the rules in
 * teal over it, and the difference shaded between the two. Every night can be read with the
 * pointer, a finger or the arrow keys, with the reason for its price (spec 06 §6.5, YR-4). Time
 * runs left to right in every language, as on the calendar.
 */
export function PriceChart({
  nights: all,
  currency,
  highlight,
  highlightLabel,
  height = 200,
  className,
}: {
  nights: readonly CurveNight[];
  currency: string;
  /** Nights to mark on the axis, and to open on: the ones a rule being edited has a part in. */
  highlight?: (n: CurveNight) => boolean;
  highlightLabel?: string;
  height?: number;
  className?: string;
}) {
  const t = useTranslations("priceRules");
  const locale = useLocale();
  const plot = useRef<HTMLDivElement>(null);
  /** The night being read, counted over the whole year. */
  const [active, setActive] = useState<number | null>(null);
  /** Where the window starts once somebody has moved it. */
  const [moved, setMoved] = useState<number | null>(null);
  const last = Math.max(0, all.length - CHART_NIGHTS);
  const from = Math.min(last, moved ?? (highlight ? chartStart(all, highlight) : 0));
  const nights = useMemo(() => all.slice(from, from + CHART_NIGHTS), [all, from]);
  const scale = useMemo(() => chartScale(nights, currency), [nights, currency]);
  const n = nights.length;
  if (n === 0 || !scale) return null;

  const read = (index: number) => {
    const to = Math.min(all.length - 1, Math.max(0, index));
    setActive(to);
    if (to < from) setMoved(Math.max(0, to - CHART_NIGHTS + 1));
    if (to >= from + n) setMoved(to);
  };
  const at = (e: PointerEvent) => {
    const box = plot.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const i = Math.floor(((e.clientX - box.left) / box.width) * n);
    read(from + Math.min(n - 1, Math.max(0, i)));
  };
  const onKey = (e: KeyboardEvent) => {
    const now = active ?? from;
    const to: Record<string, number> = {
      ArrowRight: now + 1,
      ArrowUp: now + 1,
      ArrowLeft: now - 1,
      ArrowDown: now - 1,
      PageUp: now + 7,
      PageDown: now - 7,
      Home: 0,
      End: all.length - 1,
    };
    if (e.key === "Escape") return setActive(null);
    if (!(e.key in to)) return;
    e.preventDefault();
    read(to[e.key]!);
  };
  const page = (by: number) => {
    setActive(null);
    setMoved(Math.min(last, Math.max(0, from + by)));
  };

  const shown = active !== null && active >= from && active < from + n ? active - from : null;
  const night = shown === null ? null : nights[shown]!;
  const has = {
    closed: nights.some((x) => x.kept === "closed"),
    kept: nights.some((x) => x.kept === "manual"),
    marked: highlight ? nights.some(highlight) : false,
  };
  return (
    <figure className={cn("m-0 flex flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          <Key swatch={<span className="h-0.5 w-4 bg-border-control" />}>{t("chart.own")}</Key>
          <Key swatch={<span className="h-0.5 w-4 bg-accent" />}>{t("chart.withRules")}</Key>
          {has.kept ? (
            <Key swatch={<span className="h-1 w-4 bg-foreground" />}>{t("chart.kept")}</Key>
          ) : null}
          {has.marked && highlightLabel ? (
            <Key swatch={<span className="h-1.5 w-4 rounded-sm bg-accent/45" />}>
              {highlightLabel}
            </Key>
          ) : null}
          {has.closed ? (
            <Key swatch={<span className="size-3 rounded-[3px] border border-border bg-default" />}>
              {t("chart.closed")}
            </Key>
          ) : null}
        </figcaption>
        {last > 0 ? (
          <div className="ms-auto flex items-center gap-1 text-xs text-muted">
            <span className="order-2 min-w-30 text-center tabular-nums" data-testid="chart-window">
              {dayMonth(nights[0]!.date, locale)} – {dayMonth(nights[n - 1]!.date, locale)}
            </span>
            {(
              [
                ["earlier", -CHART_NIGHTS, from === 0, "order-1", "‹"],
                ["later", CHART_NIGHTS, from === last, "order-3", "›"],
              ] as const
            ).map(([key, by, atEnd, order, sign]) => (
              <button
                key={key}
                type="button"
                onClick={() => page(by)}
                disabled={atEnd}
                aria-label={t(`chart.${key}`)}
                data-testid={`chart-${key}`}
                className={cn(
                  "grid size-8 place-items-center rounded-full border border-border-control bg-surface text-base leading-none text-foreground hover:bg-default disabled:opacity-40 pointer-coarse:size-11",
                  order,
                )}
              >
                {/* time runs left to right in every language here */}
                <span aria-hidden="true" dir="ltr">
                  {sign}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div dir="ltr" className="relative ps-14">
        <Ticks scale={scale} currency={currency} locale={locale} height={height} />
        <div
          ref={plot}
          role="slider"
          tabIndex={0}
          aria-label={t("chart.explore")}
          aria-valuemin={0}
          aria-valuemax={all.length - 1}
          aria-valuenow={active ?? from}
          aria-valuetext={spoken(all[active ?? from]!, currency, locale, t as unknown as Say)}
          data-testid="price-chart"
          className="relative cursor-crosshair touch-pan-y rounded-sm outline-offset-4"
          style={{ height }}
          onPointerMove={at}
          onPointerDown={at}
          onPointerLeave={(e) => {
            // a finger lifts to read; a mouse that leaves is done
            if (e.pointerType === "mouse") setActive(null);
          }}
          onFocus={() => setActive((i) => i ?? from)}
          onBlur={() => setActive(null)}
          onKeyDown={onKey}
        >
          <Plot nights={nights} scale={scale} {...(highlight ? { highlight } : {})} />
          {shown === null ? null : (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 w-px bg-foreground/50"
              style={{ left: `${((shown + 0.5) / n) * 100}%` }}
            />
          )}
        </div>
        <Months nights={nights} locale={locale} />
        {night ? (
          <Readout
            night={night}
            currency={currency}
            side={shown! < n / 2 ? "left" : "right"}
            offset={((shown! < n / 2 ? shown! + 1 : n - shown!) / n) * 100}
          />
        ) : null}
      </div>
    </figure>
  );
}

function Key({ swatch, children }: { swatch: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="inline-flex">
        {swatch}
      </span>
      {children}
    </span>
  );
}

function Ticks({
  scale,
  currency,
  locale,
  height,
}: {
  scale: ChartScale;
  currency: string;
  locale: string;
  height: number;
}) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-0 text-[11px] text-muted tabular-nums"
      style={{ height }}
    >
      {scale.ticks.map((tick) => (
        <div
          key={tick}
          className="absolute inset-x-0 flex -translate-y-1/2 items-center gap-2"
          style={{ top: `${scale.y(tick)}%` }}
        >
          <span className="w-12 shrink-0 text-end">{money(tick, currency, locale)}</span>
          <span className="h-px flex-1 bg-border" />
        </div>
      ))}
    </div>
  );
}

function Plot({
  nights,
  scale,
  highlight,
}: {
  nights: readonly CurveNight[];
  scale: ChartScale;
  highlight?: (n: CurveNight) => boolean;
}) {
  const { y } = scale;
  const open = (x: CurveNight) => x.kept !== "closed";
  const bands = (pick: (x: CurveNight) => boolean, top: number, bottom: number) =>
    nights.map((x, i) => (pick(x) ? `M${i} ${top}h1V${bottom}h-1Z` : "")).join("");
  const wash = nights
    .map((x, i) =>
      open(x) && x.own !== null && x.rate !== null && x.own !== x.rate
        ? `M${i} ${y(x.own)}h1V${y(x.rate)}h-1Z`
        : "",
    )
    .join("");
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${nights.length} 100`}
      preserveAspectRatio="none"
      className="absolute inset-0 h-full w-full overflow-visible"
    >
      <path
        d={bands((x) => !open(x), 0, 100)}
        shapeRendering="crispEdges"
        className="fill-default"
      />
      {highlight ? (
        <path
          d={bands(highlight, 97, 100)}
          shapeRendering="crispEdges"
          className="fill-accent/45"
        />
      ) : null}
      <path d={wash} shapeRendering="crispEdges" className="fill-accent/15" />
      <path
        d={stepPath(
          nights.map((x) => x.own),
          y,
        )}
        vectorEffect="non-scaling-stroke"
        strokeWidth={1.5}
        className="fill-none stroke-border-control"
      />
      <path
        d={stepPath(
          nights.map((x) => (open(x) ? x.rate : null)),
          y,
        )}
        vectorEffect="non-scaling-stroke"
        strokeWidth={2}
        className="fill-none stroke-accent"
      />
      <path
        d={stepPath(
          nights.map((x) => (x.kept === "manual" ? x.rate : null)),
          y,
        )}
        vectorEffect="non-scaling-stroke"
        strokeWidth={4}
        className="fill-none stroke-foreground"
      />
    </svg>
  );
}

function Months({ nights, locale }: { nights: readonly CurveNight[]; locale: string }) {
  return (
    <div aria-hidden="true" className="relative mt-1 h-4 text-[11px] text-muted">
      {monthMarks(nights.map((x) => x.date)).map((m) => (
        <span
          key={m.index}
          className="absolute border-s border-border-control/50 ps-1 leading-4 whitespace-nowrap"
          style={{ left: `${(m.index / nights.length) * 100}%` }}
        >
          {new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
            month: "short",
            ...(m.month === 1 ? { year: "numeric" as const } : {}),
            timeZone: "UTC",
          }).format(new Date(`${m.date}T00:00:00Z`))}
        </span>
      ))}
    </div>
  );
}

/** What one night costs and why, next to the pointer; under the chart where there is no room. */
function Readout({
  night,
  currency,
  side,
  offset,
}: {
  night: CurveNight;
  currency: string;
  side: "left" | "right";
  offset: number;
}) {
  const t = useTranslations("priceRules");
  const locale = useLocale();
  const price = (minor: number | null) => money(minor, currency, locale);
  const moved = night.rate !== night.own;
  return (
    <div
      dir={locale === "ar" ? "rtl" : "ltr"}
      data-testid="chart-night"
      className="z-10 mt-2 min-h-24 rounded-control border border-border bg-surface p-3 text-xs shadow-surface sm:pointer-events-none sm:absolute sm:top-1 sm:mt-0 sm:min-h-0 sm:w-60 sm:shadow-float"
      // the plot starts after the price labels (3.5rem)
      style={{
        [side]:
          side === "left"
            ? `calc(3.5rem + (100% - 3.5rem) * ${offset / 100} + 8px)`
            : `calc((100% - 3.5rem) * ${offset / 100} + 8px)`,
      }}
    >
      <p className="font-semibold text-foreground">{day(night.date, locale)}</p>
      {night.kept ? (
        <p className="mt-1 text-muted">
          {t(night.kept === "closed" ? "chart.closed" : "chart.kept")}
          {night.kept === "manual" ? ` · ${price(night.rate)}` : null}
        </p>
      ) : (
        <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 tabular-nums">
          <dt className="text-muted">{t("chart.own")}</dt>
          <dd className="m-0 text-end">{price(night.own)}</dd>
          {night.steps
            .filter((s) => s.adjustBps !== 0)
            .map((s) => (
              <div key={s.ruleId} className="contents">
                <dt className="truncate-name text-muted">{s.name}</dt>
                <dd className="m-0 text-end">{signedPercent(s.adjustBps, locale)}</dd>
              </div>
            ))}
          {moved ? (
            <>
              <dt className="border-t border-border pt-1 font-semibold">{t("chart.withRules")}</dt>
              <dd className="m-0 border-t border-border pt-1 text-end font-bold">
                {price(night.rate)}
              </dd>
            </>
          ) : null}
        </dl>
      )}
      {night.stopped ? (
        <p className="mt-1.5 text-muted">{t(`chart.stop.${night.stopped}`)}</p>
      ) : null}
      {night.minStay === night.ownMinStay || night.kept ? null : (
        <p className="mt-1.5 text-muted">
          {t("chart.minStay", { was: night.ownMinStay, now: night.minStay })}
        </p>
      )}
    </div>
  );
}

/** The same, as one sentence for a screen reader. */
function spoken(night: CurveNight, currency: string, locale: string, say: Say): string {
  const price = (minor: number | null) => money(minor, currency, locale);
  const parts = [day(night.date, locale)];
  if (night.kept === "closed") parts.push(say("chart.closed"));
  else if (night.kept === "manual") parts.push(say("chart.kept"), price(night.rate));
  else {
    parts.push(`${say("chart.own")} ${price(night.own)}`);
    for (const s of night.steps)
      if (s.adjustBps !== 0) parts.push(`${s.name} ${signedPercent(s.adjustBps, locale)}`);
    if (night.rate !== night.own) parts.push(`${say("chart.withRules")} ${price(night.rate)}`);
    if (night.stopped) parts.push(say(`chart.stop.${night.stopped}`));
    if (night.minStay !== night.ownMinStay)
      parts.push(say("chart.minStay", { was: night.ownMinStay, now: night.minStay }));
  }
  return parts.join(", ");
}
