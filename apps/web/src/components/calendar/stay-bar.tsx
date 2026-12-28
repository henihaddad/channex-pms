"use client";

import type { MouseEvent, PointerEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { soldHere } from "@pms/core";
import Link from "@/components/link";
import { HATCH, type Stay } from "@/components/calendar-shared";
import { channelColour, channelInk } from "@/lib/channels";
import { channelLabel, stay as stayRange } from "@/lib/format";
import type { DragMode } from "./use-stay-drag";

/** Where a bar lies, in columns: the first night it shows and how many. */
export interface BarSpan {
  col: number;
  nights: number;
  /** Cut by the edge of the calendar: the stay goes on beyond it. */
  cutStart: boolean;
  cutEnd: boolean;
}

/** The part of a stay between two nights in view, or null when none of it is. */
export function barSpan(
  stay: { from: string; to: string },
  dates: readonly string[],
  indexOf: ReadonlyMap<string, number>,
): BarSpan | null {
  const [first, last] = [dates[0], dates.at(-1)];
  if (!first || !last || stay.to <= first || stay.from > last) return null;
  const cutStart = stay.from < first;
  const cutEnd = !indexOf.has(stay.to) && stay.to > last && !isNext(last, stay.to);
  const col = cutStart ? 0 : indexOf.get(stay.from)!;
  const end = indexOf.get(stay.to) ?? dates.length;
  return { col, nights: end - col, cutStart, cutEnd };
}
const isNext = (day: string, next: string): boolean =>
  Date.parse(`${next}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`) === 86_400_000;

function LockMark() {
  return (
    <svg
      viewBox="0 0 12 12"
      aria-hidden="true"
      className="size-2.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <rect x="2" y="5.2" width="8" height="5.6" rx="1.2" fill="currentColor" stroke="none" />
      <path d="M3.9 5.4V3.6a2.1 2.1 0 0 1 4.2 0v1.8" />
    </svg>
  );
}

/**
 * A stay on the calendar: press it for its card, carry it to another room, or pull an end to
 * change the dates of a stay sold here. It stays a link, so opening it in a new tab works, and
 * everything the pointer does is on the card as fields (WCAG 2.5.7).
 */
export function StayBar({
  stay,
  left,
  width,
  span,
  dimmed,
  onOpen,
  onPick,
  justDragged,
  onHover,
}: {
  stay: Stay;
  left: number;
  width: number;
  span: BarSpan;
  /** Being carried: the bar it came from fades. */
  dimmed: boolean;
  onOpen: (s: Stay) => void;
  /** Absent when this person may not move stays. */
  onPick?: ((e: PointerEvent, s: Stay, mode: DragMode) => void) | undefined;
  justDragged: () => boolean;
  onHover: () => void;
}) {
  const t = useTranslations("stays");
  const locale = useLocale();
  const guest = stay.guest || t("guest");
  const ch = channelLabel(stay.otaName, t("direct"));
  const inHouse = stay.state === "checked_in";
  const over = stay.state === "checked_out" || stay.state === "no_show";
  const canStretch = onPick !== undefined && soldHere(stay.otaName) && !over;
  const words = [
    guest,
    ch,
    stayRange(stay.from, stay.to, locale),
    stay.state === "expected" ? null : t(`state.${stay.state}`),
    stay.locked ? t("locked") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const pick = (mode: DragMode) => (e: PointerEvent) => {
    // the calendar's own drag selects nights; this one carries the stay
    e.stopPropagation();
    onPick?.(e, stay, mode);
  };
  const ink = channelInk(stay.otaName);
  return (
    <div
      className={`group/bar absolute top-1/2 z-[5] h-[25px] -translate-y-1/2 ${dimmed ? "opacity-40" : ""}`}
      style={{ insetInlineStart: left, width }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onMouseEnter={onHover}
    >
      <Link
        href={`/reservations/${stay.bookingId}`}
        tabIndex={-1}
        draggable={false}
        className={`flex size-full items-center gap-1.5 px-2.5 text-start text-[11px] font-semibold shadow-sm hover:brightness-110 ${span.cutStart ? "rounded-s-[4px]" : "rounded-s-full"} ${span.cutEnd ? "rounded-e-[4px]" : "rounded-e-full"} ${over ? "opacity-70" : ""} ${onPick && !stay.locked && !over ? "cursor-grab active:cursor-grabbing" : ""}`}
        style={{ background: channelColour(stay.otaName), color: ink }}
        title={words}
        aria-label={words}
        data-testid="booking-bar"
        data-stay={stay.bookingRoomId}
        onPointerDown={pick("move")}
        onClick={(e: MouseEvent) => {
          if (justDragged()) {
            e.preventDefault();
            return;
          }
          // a new tab or window is still the reservation itself
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          onOpen(stay);
        }}
      >
        {inHouse ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full ring-2 ring-current/30"
            style={{ background: ink }}
          />
        ) : null}
        {/* a Latin name keeps its beginning when it is cut, in Arabic too */}
        <span dir="auto" className="truncate">
          {guest} · {ch}
        </span>
        {stay.locked ? (
          <span className="ms-auto">
            <LockMark />
          </span>
        ) : null}
      </Link>
      {canStretch && !span.cutStart && !inHouse ? (
        <span
          aria-hidden="true"
          title={t("drag.resizeStart")}
          className="absolute inset-y-0 start-0 w-2 cursor-ew-resize touch-none rounded-s-full group-hover/bar:bg-black/20"
          onPointerDown={pick("start")}
          data-testid="stay-start"
        />
      ) : null}
      {canStretch && !span.cutEnd ? (
        <span
          aria-hidden="true"
          title={t("drag.resizeEnd")}
          className="absolute inset-y-0 end-0 w-2 cursor-ew-resize touch-none rounded-e-full group-hover/bar:bg-black/20"
          onPointerDown={pick("end")}
          data-testid="stay-end"
        />
      ) : null}
    </div>
  );
}

/** Nights a room is kept free, as one bar: press it to see why and to put the room back on sale. */
export function BlockBar({
  left,
  width,
  span,
  label,
  onOpen,
}: {
  left: number;
  width: number;
  span: BarSpan;
  label: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`absolute top-1/2 z-[4] flex h-[25px] -translate-y-1/2 items-center border border-border-control bg-default px-2.5 text-[11px] font-semibold text-muted hover:text-foreground ${span.cutStart ? "rounded-s-[4px]" : "rounded-s-full"} ${span.cutEnd ? "rounded-e-[4px]" : "rounded-e-full"}`}
      style={{ insetInlineStart: left, width, backgroundImage: HATCH }}
      title={label}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onClick={onOpen}
      data-testid="block-bar"
    >
      <span className="truncate">{label}</span>
    </button>
  );
}
