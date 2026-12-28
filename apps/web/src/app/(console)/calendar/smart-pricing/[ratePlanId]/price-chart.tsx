"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { NightStatus, PricingEvent } from "@pms/core";
import { monthName, signedMoney } from "@/components/smart-pricing-text";
import { day, money } from "@/lib/format";

export interface ChartNight {
  date: string;
  status: NightStatus;
  /** What the calendar asks today. */
  now: number | null;
  /** What the rules ask; null on nights nobody can book any more. */
  smart: number | null;
}

const H = 268;
const TOP = 14;
const PLOT_BOTTOM = 216;
const STRIP = 226;
const LEFT = 54;
const RIGHT = 14;
/** Validated against each other and the white card: normal ΔE 16.7, colour-blind ΔE 12.6. */
const SMART = "var(--accent)";
const NOW = "#8a9692";

/** Round steps for the price axis: 1, 2, 2.5 or 5 times a power of ten. */
function ticks(low: number, high: number): number[] {
  const rough = Math.max(1, (high - low) / 4);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? rough;
  const out: number[] = [];
  for (let v = Math.ceil(low / step) * step; v <= high; v += step) out.push(Math.round(v));
  return out;
}

/** Runs of neighbouring nights that have a value: a line per run, a dot for a run of one. */
function runs(nights: readonly ChartNight[], value: (n: ChartNight) => number | null) {
  const out: Array<Array<[number, number]>> = [];
  let run: Array<[number, number]> = [];
  nights.forEach((n, i) => {
    const v = value(n);
    if (v === null) {
      if (run.length > 0) out.push(run);
      run = [];
    } else run.push([i, v]);
  });
  if (run.length > 0) out.push(run);
  return out;
}

/**
 * The next nights, two lines: what the calendar asks and what the rules ask. Pick a night with
 * the pointer or the arrow keys and the sum behind its price shows beside the chart. The same
 * numbers are in the table underneath, for anyone who would rather read than look.
 */
export function PriceChart({
  nights,
  events,
  min,
  max,
  currency,
  selected,
  onSelect,
}: {
  nights: ChartNight[];
  events: PricingEvent[];
  min: number | null;
  max: number | null;
  currency: string;
  selected: string;
  onSelect: (date: string) => void;
}) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const clip = useId();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const watch = new ResizeObserver(([e]) => setWidth(Math.max(280, e!.contentRect.width)));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const scale = useMemo(() => {
    const all = nights.flatMap((n) => [n.now, n.smart]).filter((v): v is number => v !== null);
    const lowest = Math.min(...all, min ?? Infinity);
    const highest = Math.max(...all);
    // the maximum is usually far above any real price: it joins the chart only when it is near
    const top = max !== null && max <= highest * 1.15 ? Math.max(max, highest) : highest;
    const pad = Math.max(1, (top - lowest) * 0.08);
    return { low: Math.max(0, lowest - pad), high: top + pad, max: top === max ? max : null };
  }, [nights, min, max]);

  const step = (width - LEFT - RIGHT) / Math.max(1, nights.length);
  const x = (i: number): number => LEFT + (i + 0.5) * step;
  const y = (v: number): number =>
    PLOT_BOTTOM - ((v - scale.low) / Math.max(1, scale.high - scale.low)) * (PLOT_BOTTOM - TOP);
  const line = (run: Array<[number, number]>): string =>
    run.map(([i, v], k) => `${k ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");

  const selectedIndex = Math.max(
    0,
    nights.findIndex((n) => n.date === selected),
  );
  const at = hover ?? selectedIndex;
  const night = nights[at];
  const months = nights
    .map((n, i) => ({ i, m: Number(n.date.slice(5, 7)), first: n.date.endsWith("-01") }))
    .filter((n) => n.first);
  const labelEvery = Math.max(1, Math.ceil(56 / (step * 30)));
  const status = (s: NightStatus): string => t(`status.${s}`);
  const describe = (n: ChartNight): string =>
    [
      day(n.date, locale),
      status(n.status),
      `${t("series.now")} ${money(n.now, currency, locale)}`,
      ...(n.smart === null ? [] : [`${t("series.smart")} ${money(n.smart, currency, locale)}`]),
    ].join(", ");

  const indexAt = (clientX: number): number => {
    const left = box.current?.getBoundingClientRect().left ?? 0;
    return Math.min(nights.length - 1, Math.max(0, Math.floor((clientX - left - LEFT) / step)));
  };
  const move = (by: number): void => {
    const next = nights[Math.min(nights.length - 1, Math.max(0, selectedIndex + by))];
    if (next) onSelect(next.date);
  };
  const KEYS: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowDown: -7,
    ArrowUp: 7,
    PageDown: 30,
    PageUp: -30,
    Home: -nights.length,
    End: nights.length,
  };

  return (
    // time runs left to right in every language the console speaks
    <div dir="ltr" className="relative w-full min-w-0 overflow-hidden" ref={box}>
      <svg
        width={width}
        height={H}
        role="slider"
        tabIndex={0}
        aria-label={t("chart.label")}
        aria-valuemin={1}
        aria-valuemax={nights.length}
        aria-valuenow={selectedIndex + 1}
        aria-valuetext={nights[selectedIndex] ? describe(nights[selectedIndex]) : undefined}
        className="block cursor-pointer touch-pan-y rounded-lg select-none"
        data-testid="price-chart"
        onPointerMove={(e) => setHover(indexAt(e.clientX))}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => {
          const n = nights[indexAt(e.clientX)];
          if (n) onSelect(n.date);
        }}
        onKeyDown={(e) => {
          const by = KEYS[e.key];
          if (by === undefined) return;
          e.preventDefault();
          setHover(null);
          move(by);
        }}
      >
        <defs>
          <pattern
            id={clip}
            width="5"
            height="5"
            patternTransform="rotate(45)"
            patternUnits="userSpaceOnUse"
          >
            <rect width="5" height="5" fill="var(--default)" />
            <rect width="2" height="5" fill="#8a9692" />
          </pattern>
        </defs>
        {events.map((e) => {
          const from = nights.findIndex((n) => n.date >= e.from && n.date <= e.to);
          if (from < 0) return null;
          const last = nights.findLastIndex((n) => n.date >= e.from && n.date <= e.to);
          return (
            <rect
              key={`${e.name}${e.from}`}
              x={LEFT + from * step}
              y={TOP}
              width={Math.max(2, (last - from + 1) * step)}
              height={PLOT_BOTTOM - TOP}
              fill="var(--accent-soft)"
              opacity={0.55}
            />
          );
        })}
        {ticks(scale.low, scale.high).map((v) => (
          <g key={v}>
            <line x1={LEFT} x2={width - RIGHT} y1={y(v)} y2={y(v)} stroke="var(--border)" />
            <text
              x={LEFT - 8}
              y={y(v) + 4}
              textAnchor="end"
              className="fill-muted text-[11px] tabular-nums"
            >
              {money(v, currency, locale)}
            </text>
          </g>
        ))}
        {months.map(({ i, m }, k) => (
          <g key={i}>
            <line
              x1={LEFT + i * step}
              x2={LEFT + i * step}
              y1={TOP}
              y2={STRIP + 6}
              stroke="var(--border)"
            />
            {k % labelEvery === 0 ? (
              <text x={LEFT + i * step + 4} y={H - 8} className="fill-muted text-[11px]">
                {monthName(m, locale, "short")}
              </text>
            ) : null}
          </g>
        ))}
        {(
          [
            [min, t("chart.min")],
            [scale.max, t("chart.max")],
          ] as const
        ).map(([v, name]) =>
          v === null ? null : (
            <g key={name}>
              <line
                x1={LEFT}
                x2={width - RIGHT}
                y1={y(v)}
                y2={y(v)}
                stroke="var(--muted)"
                strokeWidth={1.5}
                strokeDasharray="4 4"
              />
              <text
                x={width - RIGHT - 2}
                y={y(v) - 5}
                textAnchor="end"
                className="fill-muted text-[11px]"
              >
                {`${name} ${money(v, currency, locale)}`}
              </text>
            </g>
          ),
        )}
        {(
          [
            ["now", NOW, (n: ChartNight) => n.now],
            ["smart", SMART, (n: ChartNight) => n.smart],
          ] as const
        ).map(([key, colour, value]) => (
          <g key={key} stroke={colour} fill="none" strokeWidth={2} strokeLinejoin="round">
            {runs(nights, value).map((run) =>
              run.length === 1 ? (
                <circle
                  key={run[0]![0]}
                  cx={x(run[0]![0])}
                  cy={y(run[0]![1])}
                  r={Math.min(2.5, Math.max(1.5, step / 3))}
                  fill={colour}
                  stroke="none"
                />
              ) : (
                <path key={run[0]![0]} d={line(run)} />
              ),
            )}
          </g>
        ))}
        {nights.map((n, i) =>
          n.status === "open" ? null : (
            <rect
              key={n.date}
              x={LEFT + i * step}
              y={STRIP}
              width={Math.max(0.8, step - (step > 4 ? 1 : 0))}
              height={7}
              fill={n.status === "booked" ? "#6b7774" : `url(#${clip})`}
            />
          ),
        )}
        {night ? (
          <g pointerEvents="none">
            <line x1={x(at)} x2={x(at)} y1={TOP} y2={STRIP + 7} stroke="var(--foreground)" />
            {[[night.now, NOW] as const, [night.smart, SMART] as const].map(([v, colour]) =>
              v === null ? null : (
                <circle
                  key={colour}
                  cx={x(at)}
                  cy={y(v)}
                  r={4.5}
                  fill={colour}
                  stroke="var(--surface)"
                  strokeWidth={2}
                />
              ),
            )}
          </g>
        ) : null}
      </svg>
      {hover !== null && night ? (
        <div
          className="pointer-events-none absolute top-2 z-10 w-[176px] rounded-xl border border-border bg-surface px-3 py-2 text-xs shadow-float"
          style={{ left: x(at) > width / 2 ? x(at) - 188 : x(at) + 12 }}
        >
          <p className="flex justify-between gap-2 font-semibold">
            {day(night.date, locale)}
            <span className="font-normal text-muted">{status(night.status)}</span>
          </p>
          <TipRow colour={SMART} label={t("series.smart")} value={night.smart} {...{ currency }} />
          <TipRow colour={NOW} label={t("series.now")} value={night.now} {...{ currency }} />
          {night.smart !== null && night.now !== null && night.smart !== night.now ? (
            <p className="mt-1 border-t border-border pt-1 text-end font-semibold tabular-nums">
              {signedMoney(night.smart - night.now, currency, locale)}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function TipRow({
  colour,
  label,
  value,
  currency,
}: {
  colour: string;
  label: string;
  value: number | null;
  currency: string;
}) {
  const locale = useLocale();
  return (
    <p className="mt-1 flex items-center gap-1.5">
      <span className="h-0.5 w-3 rounded" style={{ background: colour }} aria-hidden="true" />
      <span className="text-muted">{label}</span>
      <span className="ms-auto font-semibold tabular-nums">{money(value, currency, locale)}</span>
    </p>
  );
}

/** What the lines and the strip under them mean. */
export function ChartLegend() {
  const t = useTranslations("smartPricing");
  const line = (colour: string) => (
    <span className="h-0.5 w-4 rounded" style={{ background: colour }} aria-hidden="true" />
  );
  return (
    <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
      <li className="inline-flex items-center gap-1.5">
        {line(SMART)}
        {t("series.smart")}
      </li>
      <li className="inline-flex items-center gap-1.5">
        {line(NOW)}
        {t("series.now")}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span className="h-1.5 w-4 bg-[#6b7774]" aria-hidden="true" />
        {t("status.booked")}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span
          className="h-1.5 w-4 bg-[repeating-linear-gradient(135deg,#8a9692_0_2px,var(--default)_2px_4px)]"
          aria-hidden="true"
        />
        {t("chart.notForSale")}
      </li>
    </ul>
  );
}
