"use client";

import { useRef, type PointerEvent, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  addDays,
  cellOn,
  covers,
  HATCH,
  keptWhy,
  mondayIndex,
  onSale,
  plural,
  type Block,
  type GridRatePlan,
  type GridRoomType,
  type Stay,
} from "@/components/calendar-shared";
import { priceFigure } from "@/components/calendar-price";
import { channelColour, channelInk } from "@/lib/channels";
import { channelLabel, day, money, stay as stayRange } from "@/lib/format";
import { hasRooms, tipOn } from "./model";

/** A stay or block inside one week row, in whole nights. */
interface Piece {
  col: number;
  nights: number;
  cutStart: boolean;
  cutEnd: boolean;
}

/** The part of a range that falls in a week of a month; days of another month are null. */
export function weekPiece(
  x: { from: string; to: string },
  week: ReadonlyArray<string | null>,
): Piece | null {
  const first = week.findIndex((d) => d !== null);
  const last = week.findLastIndex((d) => d !== null);
  if (first < 0) return null;
  const [a, z] = [week[first]!, week[last]!];
  if (x.to <= a || x.from > z) return null;
  const cutStart = x.from < a;
  const cutEnd = x.to > addDays(z, 1);
  const col = cutStart ? first : week.indexOf(x.from);
  const end = cutEnd ? last : week.indexOf(addDays(x.to, -1));
  return { col, nights: end - col + 1, cutStart, cutEnd };
}

/** A month in weeks, Monday first; null where the row belongs to another month. */
export function weeksOf(first: string, dates: readonly string[]): Array<Array<string | null>> {
  const cells: Array<string | null> = [
    ...Array.from({ length: mondayIndex(first) }, () => null),
    ...dates,
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

/**
 * One listing's month: a tile per night with its price and the better one waiting on it, and a
 * bar with the guest's name over the nights that are sold. A tap picks a night, a second tap or a
 * sideways swipe picks the nights between; up and down still scroll the page.
 */
export function MonthWeeks({
  L,
  first,
  dates,
  today,
  rt,
  plan,
  stays,
  blocks,
  holidays,
  currency,
  label,
  picked,
  onPick,
  onRange,
  onOpenStay,
  onOpenBlock,
}: {
  L: CalendarLabels;
  first: string;
  dates: readonly string[];
  today: string;
  rt: GridRoomType;
  plan: GridRatePlan;
  stays: readonly Stay[];
  blocks: readonly Block[];
  holidays: ReadonlyMap<string, string>;
  currency: string;
  label: string;
  /** First and last night picked. */
  picked: { from: string; to: string } | null;
  onPick: (d: string) => void;
  onRange: (from: string, to: string) => void;
  onOpenStay: (s: Stay) => void;
  onOpenBlock: (b: Block) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("stays");
  const tn = useTranslations("nightCard");
  const press = useRef<{ from: string; moved: boolean } | null>(null);
  const several = hasRooms(rt);
  const mine = stays.filter((s) => s.roomTypeId === rt.id);
  const kept = blocks.filter((b) => b.roomTypeId === rt.id);

  const move = (e: PointerEvent) => {
    if (!press.current || e.buttons === 0) return;
    const tile = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-day]");
    const d = (tile as HTMLElement | null)?.dataset.day;
    if (!d || (d === press.current.from && !press.current.moved)) return;
    press.current.moved = true;
    onRange(press.current.from, d);
  };

  const bar = (
    key: string,
    p: Piece,
    words: string,
    open: () => void,
    style: React.CSSProperties,
    inside: ReactNode,
    testId: string,
  ) => (
    <button
      key={key}
      type="button"
      title={words}
      aria-label={words}
      onClick={open}
      data-testid={testId}
      className={`absolute bottom-1.5 z-[2] flex h-[26px] items-center gap-1 px-2 text-start text-[11px] font-semibold shadow-sm focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:outline-none lg:h-[30px] lg:text-xs ${p.cutStart ? "rounded-s-[3px]" : "rounded-s-full"} ${p.cutEnd ? "rounded-e-[3px]" : "rounded-e-full"}`}
      style={{
        insetInlineStart: `calc(${String((p.col / 7) * 100)}% + ${p.cutStart ? "0px" : "3px"})`,
        width: `calc(${String((p.nights / 7) * 100)}% - ${String((p.cutStart ? 0 : 3) + (p.cutEnd ? 0 : 3))}px)`,
        ...style,
      }}
    >
      {inside}
    </button>
  );

  return (
    <div
      className="touch-pan-y overflow-hidden rounded-card border border-border bg-surface select-none"
      role="group"
      aria-label={label}
      onPointerMove={move}
      onPointerCancel={() => {
        press.current = null;
      }}
    >
      <div
        className="grid grid-cols-7 border-b border-border bg-surface-secondary text-center text-[11px] font-semibold text-muted"
        aria-hidden="true"
      >
        {L.weekdayShort.split(",").map((d) => (
          <span key={d} className="py-1.5">
            {d}
          </span>
        ))}
      </div>
      {weeksOf(first, dates).map((week, w) => (
        <div
          key={week.find((d) => d !== null) ?? w}
          className="relative grid grid-cols-7 border-default [&:not(:last-child)]:border-b"
        >
          {week.map((d, i) => {
            if (!d)
              return (
                <span
                  key={`x${String(i)}`}
                  className="bg-surface-secondary/60 [&:not(:last-child)]:border-e [&:not(:last-child)]:border-default"
                />
              );
            const v = cellOn(plan.cells, d)?.[1];
            const cell = cellOn(rt.cells, d);
            const left = cell?.[1];
            const past = d < today;
            const why = past ? null : keptWhy(cell);
            const stay = several ? undefined : mine.find((s) => covers(s, d));
            const blocked = v?.stopSell === true || (!several && kept.some((b) => covers(b, d)));
            const full = left !== undefined && left <= 0;
            const tip = past ? undefined : tipOn(plan, d);
            const on = picked !== null && picked.from <= d && d <= picked.to;
            const holiday = holidays.get(d);
            const price = v?.rate === undefined ? "–" : priceFigure(v.rate, currency, locale);
            // the whole night in words: the figures alone do not say which night or why
            const words = [
              day(d, locale),
              holiday,
              stay
                ? `${stay.guest || L.guest} · ${channelLabel(stay.otaName, t("direct"))}`
                : blocked
                  ? L.blocked
                  : money(v?.rate, currency, locale),
              several && left !== undefined ? plural(L.left, { n: left }, locale) : null,
              why && !stay && !blocked ? tn(`kept.short.${why}`) : null,
              tip && !stay ? `${tn("smart")} ${money(tip[1], currency, locale)}` : null,
            ]
              .filter(Boolean)
              .join(" · ");
            const quiet = past || stay !== undefined || full || why !== null;
            return (
              <button
                key={d}
                type="button"
                data-day={d}
                aria-pressed={on}
                aria-label={words}
                className={`relative flex h-[62px] flex-col items-center gap-px px-0.5 pt-1.5 outline-none focus-visible:z-[3] focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset lg:h-24 lg:pt-2 [&:not(:last-child)]:border-e [&:not(:last-child)]:border-default ${on ? "bg-accent-soft" : past ? "bg-surface-secondary/60" : i >= 4 && i <= 5 ? "bg-default/40" : ""}`}
                style={blocked && !stay ? { backgroundImage: HATCH } : undefined}
                onPointerDown={(e) => {
                  if (e.button === 0) press.current = { from: d, moved: false };
                }}
                onClick={() => {
                  const swiped = press.current?.moved === true;
                  press.current = null;
                  if (!swiped) onPick(d);
                }}
              >
                <span
                  className={`grid h-[18px] min-w-[18px] place-items-center rounded-full px-1 text-[11px] leading-none tabular-nums lg:text-xs ${d === today ? "bg-accent font-bold text-accent-foreground" : past ? "text-muted" : "font-semibold"}`}
                >
                  {Number(d.slice(8))}
                </span>
                {holiday ? (
                  <span
                    aria-hidden="true"
                    className="absolute end-1 top-1 size-1.5 rounded-full bg-amber-500"
                  />
                ) : null}
                {stay || past ? null : (
                  <>
                    <span
                      className={`text-xs leading-tight font-semibold tabular-nums lg:text-sm ${quiet || blocked ? "text-muted" : ""}`}
                    >
                      {blocked && !several ? "" : price}
                    </span>
                    {tip && !blocked && !full && !why ? (
                      <span
                        aria-hidden="true"
                        className="text-[10px] leading-none font-bold text-warning-soft-foreground tabular-nums lg:text-[11px]"
                      >
                        ✦{priceFigure(tip[1], currency, locale)}
                      </span>
                    ) : why && !blocked ? (
                      <span
                        aria-hidden="true"
                        className="max-w-full truncate text-[10px] leading-none text-muted"
                        data-testid="kept-mark"
                        data-why={why}
                      >
                        {tn(`kept.short.${why}`)}
                      </span>
                    ) : several && left !== undefined ? (
                      <span
                        aria-hidden="true"
                        className={`text-[10px] leading-none ${full ? "font-semibold text-danger" : "text-muted"}`}
                      >
                        {t("freeOf", { n: onSale(cell) })}
                      </span>
                    ) : null}
                  </>
                )}
              </button>
            );
          })}
          {several
            ? null
            : [
                ...kept.flatMap((b) => {
                  const p = weekPiece(b, week);
                  const why = L[`block_${b.reason}` as keyof CalendarLabels] ?? L.blocked;
                  return p
                    ? [
                        bar(
                          b.id,
                          p,
                          [why, stayRange(b.from, b.to, locale), b.note]
                            .filter(Boolean)
                            .join(" · "),
                          () => onOpenBlock(b),
                          { backgroundColor: "var(--default)", backgroundImage: HATCH },
                          <span className="truncate text-muted">{why}</span>,
                          "month-block",
                        ),
                      ]
                    : [];
                }),
                ...mine.flatMap((s) => {
                  const p = weekPiece(s, week);
                  const guest = s.guest || t("guest");
                  const over = s.state === "checked_out" || s.state === "no_show";
                  return p
                    ? [
                        bar(
                          s.bookingRoomId,
                          p,
                          [
                            guest,
                            channelLabel(s.otaName, t("direct")),
                            stayRange(s.from, s.to, locale),
                            s.state === "expected" ? null : t(`state.${s.state}`),
                          ]
                            .filter(Boolean)
                            .join(" · "),
                          () => onOpenStay(s),
                          over
                            ? {
                                // behind us: the channel's colour thinned out, the name still read
                                background: `color-mix(in srgb, ${channelColour(s.otaName)} 26%, var(--surface))`,
                                color: "var(--foreground)",
                              }
                            : {
                                background: channelColour(s.otaName),
                                color: channelInk(s.otaName),
                              },
                          <span dir="auto" className="truncate">
                            {p.nights > 2
                              ? `${guest} · ${channelLabel(s.otaName, t("direct"))}`
                              : guest}
                          </span>,
                          "month-stay",
                        ),
                      ]
                    : [];
                }),
              ]}
        </div>
      ))}
    </div>
  );
}
