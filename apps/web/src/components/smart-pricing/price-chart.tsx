"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { day, money } from "@/lib/format";
import { cn } from "@/components/ui";
import type { PreviewNight } from "./types";

const H = 300;
const PAD = { top: 26, bottom: 44, left: 46, right: 6 };
/** The price axis takes a round number of steps, so its labels are prices a person would say. */
function niceScale(
  lo: number,
  hi: number,
  unit: number,
): { min: number; max: number; step: number } {
  const span = Math.max(hi - lo, unit * 4);
  const raw = span / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(unit, [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw);
  return { min: Math.max(0, Math.floor(lo / step) * step), max: Math.ceil(hi / step) * step, step };
}

/**
 * The months ahead as two step lines, the host's price in grey and the smart price in teal, with
 * the limits, the holidays and the booked nights. Hovering or the arrow keys compare a night;
 * a click or Enter asks why. The same numbers are in the table under it, for whoever prefers one.
 */
export function PriceChart({
  nights,
  currency,
  min,
  max,
  holidays,
  picked,
  onPick,
}: {
  nights: PreviewNight[];
  currency: string;
  min: number | null;
  max: number | null;
  holidays: ReadonlyMap<string, string>;
  picked: string | null;
  onPick: (date: string) => void;
}) {
  const t = useTranslations("smartPricing");
  const th = useTranslations("holidays");
  const locale = useLocale();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const n = nights.length;
  const col = (width - PAD.left - PAD.right) / Math.max(1, n);
  const scale = useMemo(() => {
    const free = nights.filter((x) => x.s !== "sold" && x.s !== "closed");
    const values = (free.length > 0 ? free : nights).flatMap((x) =>
      x.c === null ? [x.p] : [x.p, x.c],
    );
    // a limit far outside the prices would flatten them into a line: show it only when near
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const near = [min, max].filter((v): v is number => v !== null && v > lo * 0.6 && v < hi * 1.5);
    return niceScale(Math.min(lo, ...near), Math.max(hi, ...near), 100);
  }, [nights, min, max]);
  const y = (v: number) =>
    PAD.top +
    (H - PAD.top - PAD.bottom) * (1 - (v - scale.min) / Math.max(1, scale.max - scale.min));
  const x = (i: number) => PAD.left + i * col;

  /** A step line: one flat segment per night, broken where there is no price to show. */
  const line = (value: (k: PreviewNight) => number | null): string => {
    let d = "";
    let open = false;
    nights.forEach((k, i) => {
      const v = value(k);
      if (v === null) {
        open = false;
        return;
      }
      const clamped = Math.min(scale.max, Math.max(scale.min, v));
      d += `${open ? "L" : "M"}${x(i).toFixed(1)} ${y(clamped).toFixed(1)}L${x(i + 1).toFixed(1)} ${y(clamped).toFixed(1)}`;
      open = true;
    });
    return d;
  };
  const yours = line((k) => k.c);
  const smart = line((k) => (k.s === "sold" || k.s === "closed" ? null : k.p));

  const ticks: number[] = [];
  for (let v = scale.min; v <= scale.max + 1; v += scale.step) ticks.push(Math.round(v));
  const months = nights
    .map((k, i) => ({ i, d: k.d }))
    .filter(({ i, d }) => i === 0 || d.endsWith("-01"))
    // the first partial month's name would run into the next one when it is short
    .filter(({ i }, k, all) => k + 1 >= all.length || (all[k + 1]!.i - i) * col > 34);
  const monthLabel = (iso: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${iso}T00:00:00Z`));

  const index = at ?? (picked ? nights.findIndex((k) => k.d === picked) : -1);
  const cur = index >= 0 ? nights[index] : undefined;
  const pointer = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    const rtl = getComputedStyle(box.current!).direction === "rtl";
    const px = rtl ? r.right - clientX : clientX - r.left;
    return Math.min(n - 1, Math.max(0, Math.floor((px - PAD.left) / col)));
  };
  const amount = (v: number | null) => money(v, currency, locale);

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <Key swatch={<span className="h-0.5 w-4 rounded bg-accent" />} label={t("smartPrice")} />
        <Key
          swatch={<span className="h-0.5 w-4 rounded bg-border-control" />}
          label={t("yourPrice")}
        />
        <Key
          swatch={<span className="h-1.5 w-3 rounded-sm bg-foreground/25" />}
          label={t("booked")}
        />
        {holidays.size > 0 ? (
          <Key
            swatch={<span className="size-2 rotate-45 rounded-[1px] bg-badge" />}
            label={t("holidayMark")}
          />
        ) : null}
      </div>
      <div
        ref={box}
        className="relative cursor-pointer touch-pan-y rounded-xl select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        role="slider"
        tabIndex={0}
        aria-label={t("chartLabel", { n })}
        aria-valuemin={0}
        aria-valuemax={n - 1}
        aria-valuenow={Math.max(0, index)}
        aria-valuetext={
          cur
            ? `${day(cur.d, locale)}. ${t(`state.${cur.s}`)}. ${t("yourPrice")} ${amount(cur.c)}. ${t("smartPrice")} ${amount(cur.p)}.${holidays.has(cur.d) ? ` ${th(holidays.get(cur.d)!)}.` : ""}`
            : t("chartHint")
        }
        data-testid="price-chart"
        onPointerMove={(e) => setAt(pointer(e.clientX))}
        onPointerLeave={() => setAt(null)}
        onClick={(e) => onPick(nights[pointer(e.clientX)]!.d)}
        onKeyDown={(e) => {
          const from = index >= 0 ? index : 0;
          const step = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: 7, ArrowDown: -7 }[e.key];
          const to =
            step !== undefined
              ? from + step
              : e.key === "Home"
                ? 0
                : e.key === "End"
                  ? n - 1
                  : null;
          if (to === null) return;
          e.preventDefault();
          setAt(null);
          onPick(nights[Math.min(n - 1, Math.max(0, to))]!.d);
        }}
      >
        <svg
          width={width}
          height={H}
          viewBox={`0 0 ${String(width)} ${String(H)}`}
          aria-hidden="true"
          className="block rtl:-scale-x-100"
        >
          {ticks.map((v) => (
            <line
              key={v}
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y(v)}
              y2={y(v)}
              stroke="var(--border)"
            />
          ))}
          {cur ? (
            <rect
              x={x(index)}
              y={PAD.top - 6}
              width={Math.max(2, col)}
              height={H - PAD.top - PAD.bottom + 6}
              fill="var(--accent-soft)"
              opacity={0.7}
            />
          ) : null}
          {nights.map((k, i) =>
            k.s === "sold" || k.s === "closed" ? (
              <rect
                key={k.d}
                x={x(i) + (col > 5 ? 0.75 : 0)}
                y={H - PAD.bottom + 5}
                width={Math.max(1, col > 5 ? col - 1.5 : col)}
                height={6}
                rx={col > 5 ? 1.5 : 0}
                fill="var(--foreground)"
                opacity={k.s === "sold" ? 0.28 : 0.12}
              />
            ) : null,
          )}
          {[min, max].map((v, i) =>
            v !== null && v >= scale.min && v <= scale.max ? (
              <line
                key={i}
                x1={PAD.left}
                x2={width - PAD.right}
                y1={y(v)}
                y2={y(v)}
                stroke="var(--muted)"
                strokeDasharray="2 4"
              />
            ) : null,
          )}
          <path d={yours} fill="none" stroke="var(--border-control)" strokeWidth={1.75} />
          <path
            d={smart}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={2}
            strokeLinejoin="round"
          />
          {nights.map((k, i) =>
            holidays.has(k.d) ? (
              <rect
                key={k.d}
                x={x(i) + col / 2 - 3.5}
                y={6}
                width={7}
                height={7}
                rx={1}
                transform={`rotate(45 ${String(x(i) + col / 2)} 9.5)`}
                fill="var(--badge)"
              />
            ) : null,
          )}
          {cur && cur.s !== "sold" && cur.s !== "closed" ? (
            <circle
              cx={x(index) + col / 2}
              cy={y(cur.p)}
              r={4.5}
              fill="var(--accent)"
              stroke="var(--surface)"
              strokeWidth={2}
            />
          ) : null}
        </svg>
        {/* labels are HTML so they never mirror with the drawing in a right-to-left page */}
        {ticks.map((v) => (
          <span
            key={v}
            className="pointer-events-none absolute start-0 -translate-y-1/2 text-end text-[11px] text-muted tabular-nums"
            style={{ top: y(v), width: PAD.left - 8 }}
          >
            {amount(v)}
          </span>
        ))}
        {months.map(({ i, d }) => (
          <span
            key={d}
            className="pointer-events-none absolute bottom-1 text-[11px] font-semibold text-muted"
            style={{ insetInlineStart: x(i) + 2 }}
          >
            {monthLabel(d)}
          </span>
        ))}
        {at !== null && cur ? (
          <div
            className="pointer-events-none absolute top-5 z-10 w-52 rounded-xl border border-border bg-surface p-3 text-xs shadow-float"
            style={
              x(index) > width / 2
                ? { insetInlineEnd: width - x(index) + 10 }
                : { insetInlineStart: x(index) + col + 10 }
            }
          >
            <p className="font-semibold text-foreground">{day(cur.d, locale)}</p>
            {holidays.has(cur.d) ? (
              <p className="mt-0.5 text-warning-soft-foreground">{th(holidays.get(cur.d)!)}</p>
            ) : null}
            <Row label={t("yourPrice")} value={amount(cur.c)} />
            {cur.s === "sold" || cur.s === "closed" ? null : (
              <Row label={t("smartPrice")} value={amount(cur.p)} strong />
            )}
            <p className="mt-1.5 text-muted">{t(`state.${cur.s}`)}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

const Key = ({ swatch, label }: { swatch: React.ReactNode; label: string }) => (
  <span className="inline-flex items-center gap-1.5">
    {swatch}
    {label}
  </span>
);
const Row = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
  <p className="mt-1 flex justify-between gap-3">
    <span className="text-muted">{label}</span>
    <span className={cn("tabular-nums", strong ? "font-bold text-accent" : "text-foreground")}>
      {value}
    </span>
  </p>
);
