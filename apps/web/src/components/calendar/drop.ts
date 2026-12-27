import { dropOnRoom, soldHere, stayFixed, type RoomMove, type RoomPlan } from "@pms/core";
import { addDays, type GridRoomType, type Stay } from "@/components/calendar-shared";
import { channelLabel, nightsBetween, stay as stayRange } from "@/lib/format";
import { placeName } from "@/lib/place";
import { canStillMove, moveHref } from "./model";
import { refusalText } from "./refusal";
import type { Row } from "./rows";
import type { StayDrag } from "./use-stay-drag";

type Say = (key: string, vars?: Record<string, string | number>) => string;

/** What letting go of a stay here would do, in words the host reads before letting go. */
export type Drop =
  | { kind: "none" }
  | { kind: "rooms"; label: string; done: string; moves: RoomMove[]; with: string | null }
  | {
      kind: "dates";
      label: string;
      from: string;
      to: string;
      unitId?: string | undefined;
    }
  /** Another listing or another type of room: its own page says what that changes, then moves. */
  | { kind: "elsewhere"; label: string; href: string }
  | { kind: "refused"; label: string };

/** The other place under the pointer: another listing, or another type of room of this one. */
function elsewhere(d: StayDrag<Stay>, row: Row | undefined): GridRoomType | null {
  if (d.mode !== "move" || !row || row.kind === "property") return null;
  return row.roomType.id === d.item.roomTypeId ? null : row.roomType;
}

/**
 * The nights a stay would have after a drag, never fewer than one. Carried to another place it
 * keeps its own: nobody holds a straight line over several rows.
 */
export function draggedDates(d: StayDrag<Stay>, row?: Row): { from: string; to: string } {
  const { from, to } = d.item;
  if (elsewhere(d, row)) return { from, to };
  if (d.mode === "start") {
    const next = addDays(from, d.shift);
    return { from: next < to ? next : addDays(to, -1), to };
  }
  if (d.mode === "end") {
    const next = addDays(to, d.shift);
    return { from, to: next > from ? next : addDays(from, 1) };
  }
  return { from: addDays(from, d.shift), to: addDays(to, d.shift) };
}

/** The room under the pointer: undefined keeps the stay where it is, null takes it out. */
function roomAt(d: StayDrag<Stay>, row: Row | undefined): string | null | undefined {
  if (d.mode !== "move" || !row) return undefined;
  if (row.kind === "unit") return row.unit.id;
  if (row.kind === "waiting" && row.roomType.id === d.item.roomTypeId) return null;
  return undefined;
}

/** What the calendar knows about where a stay could go. */
export interface Around {
  /** The rooms and stays of the property it is at. */
  plan: RoomPlan;
  today: string;
  /** Whether another place is free on its nights. */
  fits: (rt: GridRoomType, stay: Stay) => boolean;
}

/**
 * The same rules the server applies (core `dropOnRoom`, `stayFixed`), asked while the stay is in
 * the air: another room moves it or trades it, another place moves it when it is free, other
 * nights ask for a price first, and anything that cannot be says why.
 */
export function evaluateDrop(
  d: StayDrag<Stay>,
  row: Row | undefined,
  { plan, today, fits }: Around,
  t: Say,
  locale: string,
): Drop {
  const s = d.item;
  const guest = s.guest || t("guest");
  const refused = (label: string): Drop => ({ kind: "refused", label });
  const other = elsewhere(d, row);
  if (other) {
    const place = placeName(row!.property.title, other.title);
    if (!canStillMove(s, today)) return refused(t("refused.left", { guest }));
    if (s.locked) return refused(t("refused.locked", { guest }));
    if (!fits(other, s)) return refused(t("refused.not_free", { place }));
    return {
      kind: "elsewhere",
      label: t("drag.moveTo", { room: place }),
      href: moveHref(s, other.id),
    };
  }
  // the name of another listing with several types of room is no place to sleep
  if (d.mode === "move" && row && row.property.id !== s.propertyId) return { kind: "none" };
  const unitId = roomAt(d, row);
  const roomName = row?.kind === "unit" ? row.unit.name : "";
  const { from, to } = draggedDates(d);
  if (from !== s.from || to !== s.to) {
    const why = stayFixed({
      direct: soldHere(s.otaName),
      status: "new",
      state: s.state,
      rooms: 1,
      mapped: s.roomTypeId !== null,
      from: s.from,
      newFrom: from,
    });
    if (why)
      return refused(t(`dates.refused.${why}`, { channel: channelLabel(s.otaName, t("direct")) }));
    return {
      kind: "dates",
      label: t("drag.dates", {
        range: stayRange(from, to, locale),
        nights: t("nights", { n: nightsBetween(from, to) }),
      }),
      from,
      to,
      ...(unitId && unitId !== s.unitId ? { unitId } : {}),
    };
  }
  if (unitId === undefined) return { kind: "none" };
  const r = dropOnRoom(s.bookingRoomId, unitId, plan);
  if (r.do === "nothing") return { kind: "none" };
  if (r.do === "refuse") {
    const by = r.problem.kind === "taken" ? r.problem.by : "";
    const inTheWay = plan.stays.find((x) => x.bookingRoomId === by) as Stay | undefined;
    return refused(
      refusalText(
        { problem: r.problem, guest, room: roomName, other: inTheWay?.guest ?? "" },
        t,
        locale,
      ),
    );
  }
  if (r.do === "swap") {
    const theirs = (r.with as Stay).guest || t("guest");
    return {
      kind: "rooms",
      label: t("drag.swap", { guest: theirs }),
      done: t("swapped", { guest, other: theirs }),
      moves: r.moves,
      with: r.with.bookingRoomId,
    };
  }
  return {
    kind: "rooms",
    label: unitId === null ? t("drag.wait") : t("drag.moveTo", { room: roomName }),
    done: unitId === null ? t("movedOut", { guest }) : t("moved", { guest, room: roomName }),
    moves: r.moves,
    with: null,
  };
}
