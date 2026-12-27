import {
  heroPlan,
  type GridProperty,
  type GridRatePlan,
  type GridRoomType,
  type GridUnit,
  type Stay,
  type Taken,
} from "@/components/calendar-shared";
import { hasRooms, waitingLanes } from "./model";
import { rowBars, type RowBar } from "./row-bars";

/** One line of the strip: a listing, a room type, a price, a room, or the stays with no room yet. */
export type Row =
  | { kind: "property"; key: string; property: GridProperty }
  | { kind: "room_type"; key: string; property: GridProperty; roomType: GridRoomType }
  | {
      kind: "rate_plan";
      key: string;
      property: GridProperty;
      roomType: GridRoomType;
      ratePlan: GridRatePlan;
      derived: boolean;
      /** A listing with one room type and one base plan is one row: the plan row carries the listing. */
      hero: boolean;
    }
  | {
      kind: "waiting";
      key: string;
      property: GridProperty;
      roomType: GridRoomType;
      stays: Stay[];
      /** Every stay of the type that waits, on the first of its rows. */
      count: number;
      first: boolean;
    }
  | {
      kind: "unit";
      key: string;
      property: GridProperty;
      roomType: GridRoomType;
      unit: GridUnit;
      stays: Stay[];
    };
export type RowKind = Row["kind"];
export type PlanRow = Extract<Row, { kind: "rate_plan" }>;
export type UnitRow = Extract<Row, { kind: "unit" }>;

export const HEADER_H = 50;
export const LABEL_W = 236;
export const MIN_COL_W = 62;
const ROW_H: Record<RowKind, number> = {
  property: 46,
  room_type: 34,
  rate_plan: 46,
  waiting: 34,
  unit: 34,
};
/** What a bar needs of a row's height. */
const LANE_H = 27;
/** A row, as high as the bars that share a night on it need. */
export const rowHeight = (row: Row | undefined, lanes = 1): number =>
  Math.max(
    row?.kind === "rate_plan" && row.hero ? 54 : ROW_H[row?.kind ?? "rate_plan"],
    lanes > 1 ? lanes * LANE_H : 0,
  );

/** The rows under a room type: first who still waits for a room, then every room. */
function roomRows(property: GridProperty, roomType: GridRoomType, stays: readonly Stay[]): Row[] {
  const lanes = waitingLanes(roomType, stays);
  const count = lanes.reduce((n, l) => n + l.length, 0);
  return [
    ...lanes.map((lane, i): Row => ({
      kind: "waiting",
      key: `w:${roomType.id}:${String(i)}`,
      property,
      roomType,
      stays: lane,
      count,
      first: i === 0,
    })),
    ...roomType.units.map((unit): Row => ({
      kind: "unit",
      key: `u:${unit.id}`,
      property,
      roomType,
      unit,
      stays: stays.filter((s) => s.unitId === unit.id),
    })),
  ];
}

export function buildRows(
  data: readonly GridProperty[],
  stays: readonly Stay[],
  view: {
    collapsed: ReadonlySet<string>;
    /** One-row listings whose other rate plans are open. */
    expanded: ReadonlySet<string>;
    /** A row for every room of the types that have several. */
    rooms: boolean;
  },
): Row[] {
  const out: Row[] = [];
  const byType = new Map<string, Stay[]>();
  for (const s of stays)
    if (s.roomTypeId) byType.set(s.roomTypeId, [...(byType.get(s.roomTypeId) ?? []), s]);
  const rooms = (p: GridProperty, rt: GridRoomType): Row[] =>
    view.rooms && hasRooms(rt) ? roomRows(p, rt, byType.get(rt.id) ?? []) : [];
  for (const p of data) {
    const hero = heroPlan(p);
    if (hero) {
      out.push({
        kind: "rate_plan",
        key: hero.plan.id,
        property: p,
        roomType: hero.rt,
        ratePlan: hero.plan,
        derived: false,
        hero: true,
      });
      if (view.expanded.has(p.id))
        for (const rp of hero.rt.ratePlans)
          if (rp.parentRatePlanId !== null)
            out.push({
              kind: "rate_plan",
              key: rp.id,
              property: p,
              roomType: hero.rt,
              ratePlan: rp,
              derived: true,
              hero: false,
            });
      out.push(...rooms(p, hero.rt));
      continue;
    }
    out.push({ kind: "property", key: p.id, property: p });
    if (view.collapsed.has(p.id)) continue;
    for (const rt of p.roomTypes) {
      out.push({ kind: "room_type", key: rt.id, property: p, roomType: rt });
      if (view.collapsed.has(rt.id)) continue;
      for (const rp of rt.ratePlans)
        out.push({
          kind: "rate_plan",
          key: rp.id,
          property: p,
          roomType: rt,
          ratePlan: rp,
          derived: rp.parentRatePlanId !== null,
          hero: false,
        });
      out.push(...rooms(p, rt));
    }
  }
  return out;
}

/**
 * The bars drawn on a row: the stays of a room, or on the row of a place with one room its stays
 * and what other listings sold of it (spec 06 §6.2a). Where there are several rooms, the row says
 * how many are left instead.
 */
export function barsOnRow(
  row: Row,
  stays: ReadonlyMap<string, readonly Stay[]>,
  taken: ReadonlyMap<string, readonly Taken[]>,
): readonly RowBar[] {
  if (row.kind === "unit" || row.kind === "waiting") return rowBars(row.stays, []);
  if (row.kind === "property" || row.roomType.countOfRooms !== 1) return [];
  if (row.kind === "rate_plan" && !row.hero) return [];
  const id = row.roomType.id;
  return rowBars(stays.get(id) ?? [], taken.get(id) ?? []);
}

/** Which row this is, for every cell's name: listing, then room type, then plan or room. */
export function rowName(row: Row, waiting: string): string {
  const place = row.property.title;
  if (row.kind === "property") return place;
  if (row.kind === "room_type") return `${place} · ${row.roomType.title}`;
  if (row.kind === "unit") return `${place} · ${row.unit.name}`;
  if (row.kind === "waiting") return `${place} · ${row.roomType.title} · ${waiting}`;
  return row.hero
    ? `${place} · ${row.ratePlan.title}`
    : `${place} · ${row.roomType.title} · ${row.ratePlan.title}`;
}
