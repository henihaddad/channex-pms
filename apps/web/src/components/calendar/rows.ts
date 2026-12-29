import { packLanes } from "@pms/core";
import {
  heroPlan,
  type Block,
  type Elsewhere,
  type GridProperty,
  type GridRatePlan,
  type GridRoomType,
  type GridUnit,
  type OnTheBooks,
  type Stay,
  type Taken,
} from "@/components/calendar-shared";
import { hasRooms, waitingLanes } from "./model";
import { rowBars, type RowBar } from "./row-bars";

/**
 * One line of the strip: a listing, a room type, a price, a room, the stays with no room yet, or
 * what linked sites say of a type with several rooms.
 */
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
      /** Guests of linked sites and nights those keep closed (spec 06 §6.7a): in which room, nobody knows. */
      kind: "linked";
      key: string;
      property: GridProperty;
      roomType: GridRoomType;
      guests: Elsewhere[];
      closed: Block[];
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

/** The rates that nights belong to, each once. */
export const plansOf = (cells: ReadonlyArray<{ row: PlanRow }>): PlanRow[] => [
  ...new Map(cells.map(({ row }) => [row.ratePlan.id, row])).values(),
];

export const HEADER_H = 50;
export const LABEL_W = 236;
export const MIN_COL_W = 62;
const ROW_H: Record<RowKind, number> = {
  property: 46,
  room_type: 34,
  rate_plan: 46,
  waiting: 34,
  linked: 34,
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

/** The rows under a room type: first who still waits for a room, then linked sites, then every room. */
function roomRows(property: GridProperty, roomType: GridRoomType, on: Booked): Row[] {
  const { stays } = on;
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
    ...packLanes([...on.elsewhere, ...on.blocks.filter((b) => b.link)]).map((lane, i): Row => ({
      kind: "linked",
      key: `l:${roomType.id}:${String(i)}`,
      property,
      roomType,
      guests: lane.flatMap((x) => ("reason" in x ? [] : [x])),
      closed: lane.flatMap((x) => ("reason" in x ? [x] : [])),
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

/** What lies on the nights, by room type. */
type Booked = Pick<OnTheBooks, "stays" | "elsewhere" | "blocks">;

export function buildRows(
  data: readonly GridProperty[],
  on: Booked,
  view: {
    collapsed: ReadonlySet<string>;
    /** One-row listings whose other rate plans are open. */
    expanded: ReadonlySet<string>;
    /** A row for every room of the types that have several. */
    rooms: boolean;
  },
): Row[] {
  const out: Row[] = [];
  const [stays, elsewhere, blocks] = [
    byRoomType(on.stays),
    byRoomType(on.elsewhere),
    byRoomType(on.blocks),
  ];
  const rooms = (p: GridProperty, rt: GridRoomType): Row[] =>
    view.rooms && hasRooms(rt)
      ? roomRows(p, rt, {
          stays: stays.get(rt.id) ?? [],
          elsewhere: elsewhere.get(rt.id) ?? [],
          blocks: blocks.get(rt.id) ?? [],
        })
      : [];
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

export function byRoomType<T extends { roomTypeId: string | null }>(
  all: readonly T[],
): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of all) if (x.roomTypeId) m.set(x.roomTypeId, [...(m.get(x.roomTypeId) ?? []), x]);
  return m;
}

/**
 * The bars drawn on a row: the stays of a room, or on the row of a place with one room its stays,
 * the guests of linked sites (spec 06 §6.7a) and what other listings sold of it (§6.2a). Where there
 * are several rooms, the row says how many are left instead.
 */
export function barsOnRow(
  row: Row,
  on: {
    stays: ReadonlyMap<string, readonly Stay[]>;
    elsewhere: ReadonlyMap<string, readonly Elsewhere[]>;
    taken: ReadonlyMap<string, readonly Taken[]>;
  },
): readonly RowBar[] {
  if (row.kind === "unit" || row.kind === "waiting") return rowBars({ stays: row.stays });
  if (row.kind === "linked") return rowBars({ elsewhere: row.guests });
  if (row.kind === "property" || row.roomType.countOfRooms !== 1) return [];
  if (row.kind === "rate_plan" && !row.hero) return [];
  const id = row.roomType.id;
  return rowBars({
    stays: on.stays.get(id),
    elsewhere: on.elsewhere.get(id),
    taken: on.taken.get(id),
  });
}

/**
 * The closed nights a row shows: a room's own, or on the row of a type what closes all of it. A type
 * with several rooms is not off sale because one of them is.
 */
export function blocksOnRow(
  row: Row,
  blocks: ReadonlyMap<string, readonly Block[]>,
): readonly Block[] {
  if (row.kind === "property" || row.kind === "waiting") return [];
  if (row.kind === "linked") return row.closed;
  const of = blocks.get(row.roomType.id) ?? [];
  return row.kind === "unit"
    ? of.filter((b) => b.unitId === row.unit.id)
    : of.filter((b) => row.roomType.countOfRooms === 1 || (b.unitId === null && !b.link));
}

/** Which row this is, for every cell's name: listing, then room type, then plan or room. */
export function rowName(row: Row, words: { waiting: string; linked: string }): string {
  const place = row.property.title;
  if (row.kind === "property") return place;
  if (row.kind === "room_type") return `${place} · ${row.roomType.title}`;
  if (row.kind === "unit") return `${place} · ${row.unit.name}`;
  if (row.kind === "waiting" || row.kind === "linked")
    return `${place} · ${row.roomType.title} · ${words[row.kind]}`;
  return row.hero
    ? `${place} · ${row.ratePlan.title}`
    : `${place} · ${row.roomType.title} · ${row.ratePlan.title}`;
}
