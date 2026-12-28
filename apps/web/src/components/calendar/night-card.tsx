"use client";

import { useLocale, useTranslations } from "next-intl";
import { guestPrice, Money } from "@pms/core";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  cellOn,
  fmt,
  Kbd,
  mondayIndex,
  plural,
  SyncMark,
  syncWord,
  type GridSeason,
  type SyncState,
} from "@/components/calendar-shared";
import { channelNameOf } from "@/lib/channels";
import { day as dayLabel, money as moneyText, share, signed } from "@/lib/format";
import { KeptNote } from "./kept";
import { hasRooms, tipOn, type GridGap } from "./model";
import type { PlanRow } from "./rows";

const TONE: Record<SyncState, string> = {
  synced: "text-success-soft-foreground",
  pending: "text-muted",
  in_flight: "text-info",
  failed: "text-danger",
  conflicted: "text-warning-soft-foreground",
  past: "text-muted",
};
const isWeekend = (iso: string): boolean => mondayIndex(iso) >= 4 && mondayIndex(iso) <= 5;

/**
 * What one night costs and shows, everywhere, on hover (design: the night card): the price on
 * every channel, what kind of night it is, and the better price or the unsellable gap when there
 * is one. The actions are in the panel that a click opens; the card is for reading.
 */
export function NightCard({
  L,
  row,
  date,
  x,
  y,
  id,
  season,
  holiday,
  gap,
  onPointerEnter,
  onPointerLeave,
}: {
  L: CalendarLabels;
  row: PlanRow;
  date: string;
  x: number;
  y: number;
  /** Set when the card describes the focused night (it is then the cell's description). */
  id?: string;
  season?: GridSeason | undefined;
  holiday?: string | undefined;
  gap?: GridGap | undefined;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}) {
  const locale = useLocale();
  const t = useTranslations("nightCard");
  const cell = cellOn(row.ratePlan.cells, date);
  const v = cell?.[1];
  const cur = row.property.currency;
  const amount = (minor: number | undefined) => moneyText(minor, cur, locale);
  const note = row.property.notes[`${row.ratePlan.id}|${date}`];
  const otas = row.property.channels.filter((c) => c !== "direct" && c !== "other");
  const tip = tipOn(row.ratePlan, date);
  const nights = (n: number) => plural(L.nights, { n }, locale);
  const width = typeof window === "undefined" ? 1440 : window.innerWidth;
  const height = typeof window === "undefined" ? 900 : window.innerHeight;
  return (
    <div
      id={id}
      role={id ? "tooltip" : undefined}
      className="fixed z-40 w-[250px] rounded-card border border-border bg-surface px-3.5 py-3 text-xs shadow-float"
      style={{
        left: Math.min(x + 8, width - 262),
        top: Math.max(8, Math.min(y - 8, height - 320)),
      }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      data-testid="night-card"
    >
      <div className="flex items-baseline justify-between gap-2">
        <strong className="truncate text-[13px]">
          {dayLabel(date, locale)} · {row.property.title}
        </strong>
        {isWeekend(date) ? <span className="text-muted">{L.weekend}</span> : null}
      </div>
      {holiday || season ? (
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted">
          {holiday ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
              {holiday}
            </span>
          ) : null}
          {season ? (
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-1 w-3 rounded-full"
                style={{ background: season.colour }}
              />
              {season.name}
            </span>
          ) : null}
        </p>
      ) : null}
      <table className="mt-2 w-full border-collapse">
        <tbody>
          <tr>
            <td className="py-[3px]">{L.yourPrice}</td>
            <td className="py-[3px] text-end font-bold">{amount(v?.rate)}</td>
          </tr>
          {tip ? (
            <tr className="font-semibold text-warning-soft-foreground">
              <td className="py-[3px]">
                <span aria-hidden="true">✦ </span>
                {t("smart")}
              </td>
              <td className="py-[3px] text-end">{amount(tip[1])}</td>
            </tr>
          ) : null}
          {v?.rate !== undefined
            ? otas.map((ch) => {
                const bps = row.property.markupBps[ch] ?? 0;
                const shown = guestPrice(Money.of(v.rate!, cur), bps);
                return (
                  <tr key={ch} className="text-muted">
                    <td className="py-[3px]">
                      {channelNameOf(ch as "airbnb")}
                      {bps > 0 ? ` · ${signed(bps, share(bps, locale), locale)}` : null}
                    </td>
                    <td className="py-[3px] text-end">
                      {fmt(L.guestSees, { price: amount(shown.minor) })}
                    </td>
                  </tr>
                );
              })
            : null}
          {v?.rate !== undefined ? (
            <tr className="text-muted">
              <td className="py-[3px]">{t("direct")}</td>
              <td className="py-[3px] text-end">{fmt(L.bestPrice, { price: amount(v.rate) })}</td>
            </tr>
          ) : null}
          <tr className="text-muted">
            <td className="py-[3px]">{L.minStayShort}</td>
            <td className="py-[3px] text-end">{nights(v?.minStay ?? 1)}</td>
          </tr>
          {v?.stopSell || v?.closedToArrival ? (
            <tr className="text-muted">
              <td className="py-[3px]">{L.status}</td>
              <td className="py-[3px] text-end">{v.stopSell ? L.blocked : L.closedToArrival}</td>
            </tr>
          ) : null}
          {cell ? (
            <tr>
              <td className="py-[3px] text-muted">{L.sync}</td>
              <td className={`py-[3px] text-end ${TONE[cell[2]]}`}>
                <span className="inline-flex items-center gap-1">
                  <SyncMark state={cell[2]} />
                  {syncWord(cell[2], L)}
                </span>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      <KeptNote
        cell={cellOn(row.roomType.cells, date)}
        date={date}
        windowMonths={row.property.windowMonths}
        several={hasRooms(row.roomType)}
        className="mt-2 rounded-lg bg-default px-2 py-1"
      />
      {gap ? (
        <p className="mt-2 rounded-lg bg-warning-soft px-2 py-1 text-warning-soft-foreground">
          {t("gap", { nights: nights(gap.nights), min: nights(gap.minStay) })}
        </p>
      ) : null}
      {note ? (
        <p className="mt-2 rounded-lg bg-warning-soft px-2 py-1 text-warning-soft-foreground">
          {note}
        </p>
      ) : null}
      <p className="mt-2 flex flex-wrap items-center gap-1 text-muted">
        {tip && id ? (
          <>
            <Kbd>A</Kbd> {t("keyUse")}
          </>
        ) : (
          L.hoverHint
        )}
      </p>
    </div>
  );
}
