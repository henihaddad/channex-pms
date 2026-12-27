import { dropOnRoom, soldHere, stayFixed, type RoomMove, type RoomPlan } from "@pms/core";
import { addDays, type Stay } from "@/components/calendar-shared";
import { channelName } from "@/lib/channels";
import { nightsBetween, stay as stayRange } from "@/lib/format";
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
  | { kind: "refused"; label: string };

/** The nights a stay would have after a drag, never fewer than one. */
export function draggedDates(d: StayDrag<Stay>): { from: string; to: string } {
  const { from, to } = d.item;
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

/**
 * The same rules the server applies (core `dropOnRoom`, `stayFixed`), asked while the stay is in
 * the air: another room moves it or trades it, other nights ask for a price first, and anything
 * that cannot be says why.
 */
export function evaluateDrop(
  d: StayDrag<Stay>,
  row: Row | undefined,
  plan: RoomPlan,
  t: Say,
  locale: string,
): Drop {
  const s = d.item;
  const guest = s.guest || t("guest");
  const refused = (label: string): Drop => ({ kind: "refused", label });
  if (d.mode === "move" && row && row.property.id !== s.propertyId)
    return refused(t("refused.other_place", { guest }));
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
    if (why) return refused(t(`dates.refused.${why}`, { channel: channelName(s.otaName) }));
    if (row?.kind === "unit" && d.mode === "move" && row.roomType.id !== s.roomTypeId)
      return refused(t("refused.other_type", { room: roomName }));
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
    const other = plan.stays.find((x) => x.bookingRoomId === by) as Stay | undefined;
    return refused(
      refusalText(
        { problem: r.problem, guest, room: roomName, other: other?.guest ?? "" },
        t,
        locale,
      ),
    );
  }
  if (r.do === "swap") {
    const other = (r.with as Stay).guest || t("guest");
    return {
      kind: "rooms",
      label: t("drag.swap", { guest: other }),
      done: t("swapped", { guest, other }),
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
