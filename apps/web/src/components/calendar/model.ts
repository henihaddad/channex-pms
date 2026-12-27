import {
  gapMinStay,
  packLanes,
  unsellableGaps,
  type RoomPlan,
  type UnsellableGap,
} from "@pms/core";
import {
  cellOn,
  covers,
  keptWhy,
  onSale,
  type Block,
  type GridProperty,
  type GridRatePlan,
  type GridRoomType,
  type GridSeason,
  type RateCell,
  type Stay,
  type Taken,
  type Tip,
} from "@/components/calendar-shared";

/** A room type whose stays need a room picked: with one room there is nothing to pick. */
export const hasRooms = (rt: GridRoomType): boolean => rt.units.length > 1;

/** Stays of a room type that wait for a room, in as few rows as they need. */
export const waitingLanes = (rt: GridRoomType, stays: readonly Stay[]): Stay[][] =>
  packLanes(stays.filter((s) => s.roomTypeId === rt.id && s.unitId === null && !s.gone));

/** The rooms, stays and blocks of one property as the move rules want them. */
export const roomPlanOf = (
  p: GridProperty,
  stays: readonly Stay[],
  blocks: readonly Block[],
): RoomPlan => ({
  stays: stays.filter((s) => s.propertyId === p.id && !s.gone),
  units: p.roomTypes.flatMap((rt) => rt.units.map((u) => ({ ...u, roomTypeId: rt.id }))),
  blocks: blocks.filter((b) => b.propertyId === p.id),
});

export interface GridGap extends UnsellableGap {
  property: GridProperty;
  ratePlan: GridRatePlan;
}

/**
 * Gaps nobody can book on a listing with one room (CAL-13), from tonight on. A type with several
 * rooms has no such gap: another room can take the stay.
 */
export function gapsOf(
  property: GridProperty,
  rt: GridRoomType,
  plan: GridRatePlan,
  blocks: readonly Block[],
  dates: readonly string[],
  today: string,
): GridGap[] {
  if (rt.countOfRooms !== 1 || plan.parentRatePlanId !== null) return [];
  const mine = blocks.filter((b) => b.roomTypeId === rt.id);
  const nights = dates
    .filter((d) => d >= today)
    .map((date) => {
      const v = cellOn(plan.cells, date)?.[1];
      const cell = cellOn(rt.cells, date);
      return {
        date,
        // one that only opens later is as bookable as any other, just not today
        free:
          (onSale(cell) > 0 || keptWhy(cell) === "window") &&
          v?.stopSell !== true &&
          !mine.some((b) => covers(b, date)),
        minStay: v?.minStay ?? 1,
        closedToArrival: v?.closedToArrival === true,
      };
    });
  return unsellableGaps(nights).map((g) => ({ ...g, property, ratePlan: plan }));
}

/** The nights of a gap whose minimum stay has to come down, with the value that opens it. */
export function gapFix(gap: GridGap): Array<{ cell: RateCell; minStay: number }> {
  return gap.ratePlan.cells
    .filter(([d, v]) => d >= gap.from && d <= gap.to && (v.minStay ?? 1) > gap.nights)
    .map((cell) => ({ cell, minStay: gapMinStay(gap.nights, cell[1].minStay ?? 1) }));
}

const tipIndex = new WeakMap<readonly Tip[], Map<string, Tip>>();
/** The better price waiting on a night, if there is one. */
export function tipOn(plan: GridRatePlan, date: string): Tip | undefined {
  let m = tipIndex.get(plan.tips);
  if (!m) {
    m = new Map(plan.tips.map((t) => [t[0], t]));
    tipIndex.set(plan.tips, m);
  }
  return m.get(date);
}

/** The season a night is in; the last one added wins, as it does in smart pricing. */
export const seasonOf = (p: GridProperty, date: string): GridSeason | undefined =>
  p.seasons.findLast((s) => s.ranges.some((r) => r.from <= date && date <= r.to));

/** The stay a card was opened from, as the calendar has it now: a card opened while a change was
 *  still on its way shows the new dates as soon as the calendar does. */
export function asItIsNow(stays: Stay[], opened: Stay): Stay {
  return stays.find((s) => s.bookingRoomId === opened.bookingRoomId && !s.gone) ?? opened;
}

/** Whether a stay can still go to another place: its guest is coming or here, until they leave. */
export const canStillMove = (s: Stay, today: string): boolean =>
  !s.gone && s.state !== "checked_out" && s.state !== "no_show" && s.to > today;

/** The page that moves a stay to another place, with one picked when it is known. */
export const moveHref = (
  s: Pick<Stay, "bookingId" | "bookingRoomId">,
  toRoomType?: string,
): string =>
  `/reservations/${s.bookingId}/move?room=${s.bookingRoomId}${toRoomType ? `&to=${toRoomType}` : ""}`;

/**
 * Whether a stay fits into another place, as far as this screen knows: a room is free on each of
 * its nights from tonight on. Nights only its own guest took are free too, because they would
 * sleep in the same rooms.
 */
export function freeFor(
  rt: GridRoomType,
  stay: Stay,
  taken: readonly Taken[],
  dates: readonly string[],
  today: string,
): boolean {
  const own = taken.filter(
    (x) => x.roomTypeId === rt.id && x.only?.bookingRoomId === stay.bookingRoomId,
  );
  return dates.every(
    (d) =>
      d < today ||
      !covers(stay, d) ||
      (cellOn(rt.cells, d)?.[1] ?? 1) > 0 ||
      own.some((x) => covers(x, d)),
  );
}
