import { packLanes } from "@pms/core";
import type { CalendarLabels } from "@/components/calendar-labels";
import { fmt, plural, type Stay, type Taken } from "@/components/calendar-shared";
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

/** What lies across a row's nights: a stay there, or nights the same rooms were sold elsewhere. */
export type RowBar = Span & {
  lane: number;
  of: number;
  /** Somebody else has one of these nights as well. */
  double: boolean;
} & ({ stay: Stay; taken: null } | { stay: null; taken: Taken });

export function rowBars(stays: readonly Stay[], taken: readonly Taken[]): RowBar[] {
  const all = [
    ...stays.map((stay) => ({ from: stay.from, to: stay.to, stay, taken: null })),
    ...taken.map((x) => ({ from: x.from, to: x.to, stay: null, taken: x })),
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

/** "Lagos Villa Sol · Ana Silva", "3 stays · Double room, Twin room": who took these nights. */
export function takenWords(x: Taken, L: CalendarLabels, locale: string): string {
  const place = listed(
    x.places.map((p) =>
      p.nextDoor ? p.roomTypeTitle : placeName(p.propertyTitle, p.roomTypeTitle),
    ),
    locale,
  );
  if (!x.only) return plural(L.takenMany, { n: x.count, place }, locale);
  const who = x.only.reason
    ? (L[`block_${x.only.reason}` as keyof CalendarLabels] ?? L.blocked)
    : x.only.guest || L.guest;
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
        : takenWords(b.taken, L, locale),
    ),
  ]
    .filter(Boolean)
    .join(" · ");
}
