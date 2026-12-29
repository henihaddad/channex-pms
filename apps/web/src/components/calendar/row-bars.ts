import { packLanes } from "@pms/core";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  fmt,
  plural,
  type Block,
  type Elsewhere,
  type Stay,
  type Taken,
} from "@/components/calendar-shared";
import { channelLabel, listed } from "@/lib/format";
import { placeName } from "@/lib/place";

/** Anything that lies across nights. */
export interface Span {
  from: string;
  /** Exclusive: the day of departure. */
  to: string;
}

/**
 * Bars that want the same nights lie above each other, so that a double booking shows everybody in
 * it. `of` is how many share the height of the row; one is the usual case.
 */
export function inLanes<T extends Span>(
  bars: readonly T[],
): Array<{ bar: T; lane: number; of: number }> {
  const together: T[][] = [];
  let until = "";
  for (const bar of [...bars].sort(
    (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  )) {
    // everybody before has left: what follows has the whole height again
    if (bar.from >= until) together.push([]);
    together.at(-1)!.push(bar);
    if (bar.to > until) until = bar.to;
  }
  return together.flatMap((group) => {
    const lanes = packLanes(group);
    return lanes.flatMap((lane, i) => lane.map((bar) => ({ bar, lane: i, of: lanes.length })));
  });
}

/**
 * What lies across a row's nights: a stay there, a guest of a linked site, or nights the same rooms
 * were sold under another name.
 */
export type RowBar = Span & {
  lane: number;
  of: number;
  /** Somebody else has one of these nights as well. */
  double: boolean;
} & (
    | { stay: Stay; there: null; taken: null }
    | { stay: null; there: Elsewhere; taken: null }
    | { stay: null; there: null; taken: Taken }
  );

export function rowBars(on: {
  stays?: readonly Stay[] | undefined;
  elsewhere?: readonly Elsewhere[] | undefined;
  taken?: readonly Taken[] | undefined;
}): RowBar[] {
  const all = [
    ...(on.stays ?? []).map((x) => ({ from: x.from, to: x.to, stay: x, there: null, taken: null })),
    ...(on.elsewhere ?? []).map((x) => ({
      from: x.from,
      to: x.to,
      stay: null,
      there: x,
      taken: null,
    })),
    ...(on.taken ?? []).map((x) => ({ from: x.from, to: x.to, stay: null, there: null, taken: x })),
  ];
  // the nights of a guest who never came are for sale again
  const holds = (x: (typeof all)[number]): boolean => x.stay?.state !== "no_show";
  return inLanes(all).map(({ bar, lane, of }) => ({
    ...bar,
    lane,
    of,
    double:
      of > 1 &&
      holds(bar) &&
      all.some((x) => x !== bar && holds(x) && x.from < bar.to && bar.from < x.to),
  }));
}

/** The most bars that share one night of a row. */
export const lanesOf = (bars: readonly RowBar[]): number =>
  bars.reduce((n, b) => Math.max(n, b.of), 1);

/** Why nights are closed: the linked site that keeps them so, or the reason somebody gave. */
export const blockWords = (
  b: Pick<Block, "reason"> & { link: { name: string } | null },
  L: CalendarLabels,
) =>
  b.link
    ? fmt(L.closedOn, { site: b.link.name })
    : (L[`block_${b.reason}` as keyof CalendarLabels] ?? L.blocked);

/** "Guest from Vrbo": where they booked is all that is known of them. */
export const guestWords = (g: { link: { name: string } }, L: CalendarLabels): string =>
  fmt(L.guestFrom, { site: g.link.name });

/** "Lagos Villa Sol · Ana Silva", "3 stays · Double room, Twin room": who took these nights. */
export function takenWords(x: Taken, L: CalendarLabels, locale: string): string {
  const place = listed(
    x.places.map((p) =>
      p.nextDoor ? p.roomTypeTitle : placeName(p.propertyTitle, p.roomTypeTitle),
    ),
    locale,
  );
  if (!x.only) return plural(L.takenMany, { n: x.count, place }, locale);
  const { reason, link, guest } = x.only;
  const who = reason
    ? blockWords({ reason, link }, L)
    : link
      ? guestWords({ link }, L)
      : guest || L.guest;
  return fmt(L.takenBy, { place, who });
}

/** Everybody on these nights in a line, and that it is one too many when it is. */
export function whoHas(
  bars: readonly RowBar[],
  L: CalendarLabels,
  direct: string,
  locale: string,
): string | null {
  if (bars.length === 0) return null;
  return [
    bars.some((b) => b.double) ? L.doubleBooking : null,
    ...bars.map((b) =>
      b.stay
        ? `${b.stay.guest || L.guest} · ${channelLabel(b.stay.otaName, direct)}`
        : b.there
          ? guestWords(b.there, L)
          : takenWords(b.taken, L, locale),
    ),
  ]
    .filter(Boolean)
    .join(" · ");
}
