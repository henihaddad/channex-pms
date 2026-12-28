import type { PointerEvent, MouseEvent, ReactNode } from "react";
import Link from "@/components/link";
import { inLanes } from "@/components/calendar-bars";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  addDays,
  fmt,
  HATCH,
  listOf,
  plural,
  type Stay,
  type Taken,
} from "@/components/calendar-shared";
import { cn } from "@/components/ui";
import { channelColour, channelInk, channelName } from "@/lib/channels";
import { placeName } from "@/lib/place-name";

/** "Lagos Villa Sol · Ana Silva", "3 stays · Double room, Twin room": who took these nights. */
export function takenWords(x: Taken, L: CalendarLabels, locale: string): string {
  const place = listOf(
    x.places.map((p) => (p.nextDoor ? p.roomTypeTitle : placeName(p))),
    locale,
  );
  if (!x.only) return plural(L.takenMany, { n: x.count, place }, locale);
  const why = x.only.reason
    ? (L[`block_${x.only.reason}` as keyof CalendarLabels] ?? L.blocked)
    : x.only.guest || L.guest;
  return fmt(L.takenBy, { place, who: why });
}

/**
 * The bars across one listing's nights, each under the first rendered night it covers, so that it
 * is in a cell: its own stays in their channel's colour and, in outline, what another listing with
 * the same rooms sold (spec 06 §6.2a). Two that want the same nights share the row's height, with
 * a red edge: that is a double booking (§6.2b).
 */
export function rowBars({
  stays,
  taken,
  dates,
  firstCol,
  colW,
  labelW,
  height,
  L,
  onEnter,
  grab,
  held,
  today,
  locale,
}: {
  stays: readonly Stay[];
  taken: readonly Taken[];
  dates: readonly string[];
  /** The first column on screen. */
  firstCol: number;
  colW: number;
  /** The names' column: a long stay keeps its guest's name beside it while the nights scroll. */
  labelW: number;
  height: number;
  L: CalendarLabels;
  onEnter: () => void;
  /** Picks a stay up to move it; absent for people who may not. */
  grab?: ((e: PointerEvent, stay: Stay) => void) | undefined;
  /** The room of a booking that is being dragged now. */
  held: string | null;
  today: string;
  locale: string;
}): Map<number, ReactNode[]> {
  const out = new Map<number, ReactNode[]>();
  const [start, end] = [dates[0]!, dates.at(-1)!];
  const own = new Set<Stay | Taken>(stays);
  for (const { bar, lane, of } of inLanes([...stays, ...taken])) {
    const lastNight = addDays(bar.to, -1);
    if (bar.from > end || lastNight < start) continue;
    const a = bar.from < start ? 0 : dates.indexOf(bar.from);
    const b = lastNight > end ? dates.length - 1 : dates.indexOf(lastNight);
    if (b < firstCol) continue;
    const at = Math.max(a, firstCol);
    const mine = own.has(bar);
    const stay = mine ? (bar as Stay) : null;
    const pickUp = stay && grab && stay.to > today ? grab : undefined;
    const who = stay
      ? `${stay.guest || L.guest} · ${channelName(stay.otaName)}`
      : takenWords(bar as Taken, L, locale);
    const room = stay ? stay.bookingRoomId : (bar as Taken).only?.bookingRoomId;
    const bookingId = stay ? stay.bookingId : (bar as Taken).only?.bookingId;
    const size = Math.min(27, Math.floor(height / of) - 3);
    const style = {
      insetInlineStart: (a - at) * colW + 4,
      width: (b - a + 1) * colW - 8,
      top: ((lane + 0.5) * height) / of - size / 2,
      height: size,
      ...(stay
        ? { background: channelColour(stay.otaName), color: channelInk(stay.otaName) }
        : { backgroundImage: HATCH }),
    };
    const common = {
      className: cn(
        "absolute z-[5] flex items-center rounded-full px-2.5 text-start text-[11px] leading-4 font-semibold shadow-sm",
        stay
          ? "hover:brightness-110"
          : "border border-dashed border-border-control bg-surface text-muted hover:text-foreground",
        of > 1 && "ring-2 ring-danger",
        pickUp && "cursor-grab",
        held && held === room && "opacity-40",
      ),
      style,
      title: of > 1 ? `${L.doubleBooking} · ${who}` : who,
      onMouseDown: (e: MouseEvent) => e.stopPropagation(),
      onContextMenu: (e: MouseEvent) => e.stopPropagation(),
      onMouseEnter: onEnter,
    };
    const words = (
      <bdi className="sticky min-w-0 truncate" style={{ insetInlineStart: labelW + 10 }}>
        {of > 1 ? <span className="sr-only">{L.doubleBooking}: </span> : null}
        {who}
      </bdi>
    );
    out.set(at, [
      ...(out.get(at) ?? []),
      bookingId ? (
        <Link
          key={`${String(mine)}|${room!}|${bar.from}`}
          href={`/reservations/${bookingId}`}
          draggable={false}
          data-testid={mine ? "booking-bar" : "taken-bar"}
          data-double={of > 1 || undefined}
          onPointerDown={pickUp ? (e) => pickUp(e, stay!) : undefined}
          {...common}
        >
          {words}
        </Link>
      ) : (
        <span key={`${bar.from}|${bar.to}|${String(lane)}`} data-testid="taken-bar" {...common}>
          {words}
        </span>
      ),
    ]);
  }
  return out;
}
