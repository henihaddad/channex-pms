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
  type Elsewhere,
  type GridRatePlan,
  type GridRoomType,
  type OnTheBooks,
  type Stay,
  type Taken,
} from "@/components/calendar-shared";
import { priceFigure } from "@/components/calendar-price";
import { channelColour, channelInk } from "@/lib/channels";
import { channelLabel, day, money, stay as stayRange } from "@/lib/format";
import { hasRooms, tipOn } from "./model";
import { blockWords, guestWords, rowBars, takenWords, whoHas } from "./row-bars";
import { linkedLook } from "./stay-bar";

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
  books,
  holidays,
  currency,
  label,
  picked,
  onPick,
  onRange,
  onOpenStay,
  onOpenTaken,
  onOpenLinked,
  onOpenBlock,
}: {
  L: CalendarLabels;
  first: string;
  dates: readonly string[];
  today: string;
  rt: GridRoomType;
  plan: GridRatePlan;
  books: OnTheBooks;
  holidays: ReadonlyMap<string, string>;
  currency: string;
  label: string;
  /** First and last night picked. */
  picked: { from: string; to: string } | null;
  onPick: (d: string) => void;
  onRange: (from: string, to: string) => void;
  onOpenStay: (s: Stay) => void;
  /** Nights another listing with the same rooms took: the reservation that did. */
  onOpenTaken: (bookingId: string) => void;
  /** A guest of a linked site. */
  onOpenLinked: (x: Elsewhere) => void;
  onOpenBlock: (b: Block) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("stays");
  const tn = useTranslations("nightCard");
  const press = useRef<{ from: string; moved: boolean } | null>(null);
  const several = hasRooms(rt);
  const own = (x: { roomTypeId: string | null }): boolean => x.roomTypeId === rt.id;
  const bars = several
    ? []
    : rowBars({
        stays: books.stays.filter(own),
        elsewhere: books.elsewhere.filter(own),
        taken: books.taken.filter(own),
      });
  const kept = books.blocks.filter(own);

  const move = (e: PointerEvent) => {
    if (!press.current || e.buttons === 0) return;
    const tile = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-day]");
    const d = (tile as HTMLElement | null)?.dataset.day;
    if (!d || (d === press.current.from && !press.current.moved)) return;
    press.current.moved = true;
    onRange(press.current.from, d);
  };

  const bar = (b: {
    key: string;
    piece: Piece;
    /** Its line, from the bottom: several where several want the same nights. */
    lane?: number;
    double?: boolean;
    words: string;
    /** Absent when there is nothing behind it to open. */
    open?: (() => void) | undefined;
    className?: string;
    style: React.CSSProperties;
    inside: ReactNode;
    testId: string;
  }) => {
    const { piece: p } = b;
    const words = b.double ? `${L.doubleBooking} · ${b.words}` : b.words;
    return (
      <button
        key={b.key}
        type="button"
        title={words}
        aria-label={words}
        disabled={!b.open}
        onClick={b.open}
        data-testid={b.testId}
        data-double={b.double ? true : undefined}
        className={`absolute bottom-[calc(0.375rem+var(--lane)*28px)] z-[2] flex h-[26px] items-center gap-1 px-2 text-start text-[11px] font-semibold shadow-sm focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:outline-none lg:bottom-[calc(0.375rem+var(--lane)*32px)] lg:h-[30px] lg:text-xs ${b.double ? "ring-2 ring-danger" : ""} ${b.className ?? ""} ${p.cutStart ? "rounded-s-[3px]" : "rounded-s-full"} ${p.cutEnd ? "rounded-e-[3px]" : "rounded-e-full"}`}
        style={
          {
            "--lane": b.lane ?? 0,
            insetInlineStart: `calc(${String((p.col / 7) * 100)}% + ${p.cutStart ? "0px" : "3px"})`,
            width: `calc(${String((p.nights / 7) * 100)}% - ${String((p.cutStart ? 0 : 3) + (p.cutEnd ? 0 : 3))}px)`,
            ...b.style,
          } as React.CSSProperties
        }
      >
        {b.inside}
      </button>
    );
  };
  const blockBar = (b: Block, piece: Piece): ReactNode => {
    const why = blockWords(b, L);
    return bar({
      key: b.id,
      piece,
      words: [why, stayRange(b.from, b.to, locale), b.note].filter(Boolean).join(" · "),
      open: () => onOpenBlock(b),
      style: { backgroundColor: "var(--default)", backgroundImage: HATCH },
      inside: <span className="truncate text-muted">{why}</span>,
      testId: "month-block",
    });
  };
  const stayBar = (s: Stay, piece: Piece, at: { lane: number; double: boolean }): ReactNode => {
    const guest = s.guest || t("guest");
    const channel = channelLabel(s.otaName, t("direct"));
    const over = s.gone || s.state === "checked_out" || s.state === "no_show";
    return bar({
      key: `${s.bookingRoomId}|${s.from}`,
      piece,
      ...at,
      words: [
        guest,
        channel,
        stayRange(s.from, s.to, locale),
        s.gone ? t("gone") : s.state === "expected" ? null : t(`state.${s.state}`),
      ]
        .filter(Boolean)
        .join(" · "),
      open: () => onOpenStay(s),
      style: over
        ? {
            // behind us: the channel's colour thinned out, the name still read
            background: `color-mix(in srgb, ${channelColour(s.otaName)} 26%, var(--surface))`,
            color: "var(--foreground)",
          }
        : { background: channelColour(s.otaName), color: channelInk(s.otaName) },
      inside: (
        <span dir="auto" className="truncate">
          {piece.nights > 2 ? `${guest} · ${channel}` : guest}
        </span>
      ),
      testId: "month-stay",
    });
  };
  const linkedBar = (
    x: Elsewhere,
    piece: Piece,
    at: { lane: number; double: boolean },
  ): ReactNode => {
    const who = guestWords(x, L);
    return bar({
      key: x.id,
      piece,
      ...at,
      words: `${who} · ${stayRange(x.from, x.to, locale)}`,
      open: () => onOpenLinked(x),
      className: "border-[1.5px]",
      style: linkedLook(x.link.site),
      inside: (
        <span dir="auto" className="truncate">
          {who}
        </span>
      ),
      testId: "month-linked",
    });
  };
  const takenBar = (x: Taken, piece: Piece, at: { lane: number; double: boolean }): ReactNode => {
    const who = takenWords(x, L, locale);
    const bookingId = x.only?.bookingId;
    return bar({
      key: `taken|${x.from}`,
      piece,
      ...at,
      words: `${who} · ${stayRange(x.from, x.to, locale)}`,
      open: bookingId ? () => onOpenTaken(bookingId) : undefined,
      className: "border border-dashed border-border-control bg-surface text-muted",
      style: { backgroundImage: HATCH },
      inside: <span className="truncate">{who}</span>,
      testId: "month-taken",
    });
  };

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
      {weeksOf(first, dates).map((week, w) => {
        const pieces = bars.flatMap((b) => {
          const piece = weekPiece(b, week);
          return piece ? [{ b, piece }] : [];
        });
        const lanes = pieces.reduce((n, { b }) => Math.max(n, b.of), 1);
        return (
          <div
            key={week.find((d) => d !== null) ?? w}
            className="relative grid grid-cols-7 border-default [&:not(:last-child)]:border-b"
            // two guests on one night: the week grows by a bar
            style={{ "--more": lanes - 1 } as React.CSSProperties}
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
              const here = bars.filter((b) => covers(b, d));
              const who = whoHas(here, L, t("direct"), locale);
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
                who ?? (blocked ? L.blocked : money(v?.rate, currency, locale)),
                several && left !== undefined ? plural(L.left, { n: left }, locale) : null,
                why && !who && !blocked ? tn(`kept.short.${why}`) : null,
                tip && !who ? `${tn("smart")} ${money(tip[1], currency, locale)}` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              const quiet = past || who !== null || full || why !== null;
              return (
                <button
                  key={d}
                  type="button"
                  data-day={d}
                  aria-pressed={on}
                  aria-label={words}
                  className={`relative flex h-[calc(62px+var(--more)*28px)] flex-col items-center gap-px px-0.5 pt-1.5 outline-none focus-visible:z-[3] focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset lg:h-[calc(6rem+var(--more)*32px)] lg:pt-2 [&:not(:last-child)]:border-e [&:not(:last-child)]:border-default ${on ? "bg-accent-soft" : past ? "bg-surface-secondary/60" : i >= 4 && i <= 5 ? "bg-default/40" : ""}`}
                  style={blocked && !who ? { backgroundImage: HATCH } : undefined}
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
                  {who || past ? null : (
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
              : kept.map((b) => {
                  const piece = weekPiece(b, week);
                  return piece ? blockBar(b, piece) : null;
                })}
            {pieces.map(({ b, piece }) =>
              b.stay
                ? stayBar(b.stay, piece, b)
                : b.there
                  ? linkedBar(b.there, piece, b)
                  : takenBar(b.taken, piece, b),
            )}
          </div>
        );
      })}
    </div>
  );
}
