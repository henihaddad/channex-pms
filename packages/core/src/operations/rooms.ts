/**
 * Which stay sleeps in which room (spec 08 §8.4, 06 CAL-12). The calendar asks these questions
 * while a booking is being dragged and the server asks them again before anything is written, so
 * both give the same answer. Dates are ISO nights; ranges are half-open.
 */

/** Why a room is kept free of guests. */
export const BLOCK_REASONS = ["maintenance", "owner_stay", "staff", "renovation"] as const;
export type BlockReason = (typeof BLOCK_REASONS)[number];

/** What state a room is in. Only `out_of_order` takes it off sale. */
export const ROOM_STATES = [
  "clean",
  "dirty",
  "in_progress",
  "inspected",
  "out_of_order",
  "out_of_service",
] as const;
export type RoomState = (typeof ROOM_STATES)[number];

export interface RoomStay {
  bookingRoomId: string;
  bookingId: string;
  roomTypeId: string | null;
  unitId: string | null;
  /** First night. */
  from: string;
  /** Check-out day: the night before it is the last one. */
  to: string;
  state: "expected" | "checked_in" | "checked_out" | "no_show";
  /** The host promised this very room: nothing moves it until someone unlocks it. */
  locked: boolean;
}
export interface RoomUnit {
  id: string;
  roomTypeId: string;
  /** `out_of_order` takes no guests; every other housekeeping state does. */
  status: string;
}
export interface RoomBlock {
  unitId: string | null;
  from: string;
  to: string;
}
export interface RoomPlan {
  stays: readonly RoomStay[];
  units: readonly RoomUnit[];
  blocks: readonly RoomBlock[];
}
export interface RoomMove {
  bookingRoomId: string;
  /** Null takes the stay out of its room, back to the ones waiting for a room. */
  unitId: string | null;
}

export type RoomProblem =
  | { kind: "unknown"; bookingRoomId: string }
  | { kind: "locked"; bookingRoomId: string }
  /** The guest has left: moving the stay would rewrite which room was used. */
  | { kind: "left"; bookingRoomId: string }
  | { kind: "other_type"; bookingRoomId: string }
  | { kind: "out_of_order"; bookingRoomId: string }
  | { kind: "blocked"; bookingRoomId: string; from: string; to: string }
  | { kind: "taken"; bookingRoomId: string; by: string; from: string; to: string };

const overlaps = (a: { from: string; to: string }, b: { from: string; to: string }): boolean =>
  a.from < b.to && b.from < a.to;

/**
 * Check a set of moves as one step: everything moves, then every moved stay must have its room
 * to itself. Two stays trading rooms are two moves in one set, and neither is "taken" by the other.
 */
export function checkRoomMoves(moves: readonly RoomMove[], plan: RoomPlan): RoomProblem[] {
  const target = new Map(moves.map((m) => [m.bookingRoomId, m.unitId]));
  const units = new Map(plan.units.map((u) => [u.id, u]));
  const after = plan.stays.map((s) => ({
    ...s,
    unitId: target.has(s.bookingRoomId) ? target.get(s.bookingRoomId)! : s.unitId,
  }));
  const out: RoomProblem[] = [];
  for (const [bookingRoomId, unitId] of target) {
    const was = plan.stays.find((s) => s.bookingRoomId === bookingRoomId);
    if (!was) {
      out.push({ kind: "unknown", bookingRoomId });
      continue;
    }
    if (was.unitId === unitId) continue;
    if (was.locked) out.push({ kind: "locked", bookingRoomId });
    if (was.state === "checked_out" || was.state === "no_show")
      out.push({ kind: "left", bookingRoomId });
    if (unitId === null) continue;
    const unit = units.get(unitId);
    if (!unit || unit.roomTypeId !== was.roomTypeId) {
      out.push({ kind: "other_type", bookingRoomId });
      continue;
    }
    if (unit.status === "out_of_order") out.push({ kind: "out_of_order", bookingRoomId });
    const block = plan.blocks.find((b) => b.unitId === unitId && overlaps(b, was));
    if (block) out.push({ kind: "blocked", bookingRoomId, from: block.from, to: block.to });
    // a guest who never came is not in the way: their nights are back on sale
    const other = after.find(
      (s) =>
        s.unitId === unitId &&
        s.bookingRoomId !== bookingRoomId &&
        s.state !== "no_show" &&
        overlaps(s, was),
    );
    if (other)
      out.push({
        kind: "taken",
        bookingRoomId,
        by: other.bookingRoomId,
        from: other.from,
        to: other.to,
      });
  }
  return out;
}

/** The rooms of a type for a stay that does not exist yet, and whether each is free throughout. */
export function roomsForNew(
  stay: { roomTypeId: string; from: string; to: string },
  plan: RoomPlan,
): Array<{ unitId: string; free: boolean }> {
  const bookingRoomId = "new";
  const withIt: RoomPlan = {
    ...plan,
    stays: [
      ...plan.stays,
      { ...stay, bookingRoomId, bookingId: "new", unitId: null, state: "expected", locked: false },
    ],
  };
  return plan.units
    .filter((u) => u.roomTypeId === stay.roomTypeId)
    .map((u) => ({
      unitId: u.id,
      free: checkRoomMoves([{ bookingRoomId, unitId: u.id }], withIt).length === 0,
    }));
}

/**
 * What dropping a stay on a room should do: move it, trade rooms with the one stay in the way
 * when both then fit, or nothing, with the reason.
 */
export type RoomDrop =
  | { do: "nothing" }
  | { do: "move"; moves: RoomMove[] }
  | { do: "swap"; moves: RoomMove[]; with: RoomStay }
  | { do: "refuse"; problem: RoomProblem };

export function dropOnRoom(bookingRoomId: string, unitId: string | null, plan: RoomPlan): RoomDrop {
  const stay = plan.stays.find((s) => s.bookingRoomId === bookingRoomId);
  if (!stay || stay.unitId === unitId) return { do: "nothing" };
  const move = { bookingRoomId, unitId };
  const problems = checkRoomMoves([move], plan);
  if (problems.length === 0) return { do: "move", moves: [move] };
  const refuse = { do: "refuse" as const, problem: problems[0]! };
  if (stay.unitId === null || problems.some((p) => p.kind !== "taken")) return refuse;
  const inTheWay = plan.stays.filter(
    (s) =>
      s.unitId === unitId &&
      s.bookingRoomId !== bookingRoomId &&
      s.state !== "no_show" &&
      overlaps(s, stay),
  );
  if (inTheWay.length !== 1) return refuse;
  const moves = [move, { bookingRoomId: inTheWay[0]!.bookingRoomId, unitId: stay.unitId }];
  return checkRoomMoves(moves, plan).length === 0
    ? { do: "swap", moves, with: inTheWay[0]! }
    : refuse;
}

/** Overlapping ranges in as few rows as they need, first come first placed: the row of each. */
export function packLanes<T extends { from: string; to: string }>(items: readonly T[]): T[][] {
  const lanes: T[][] = [];
  for (const x of [...items].sort(
    (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  )) {
    const lane = lanes.find((l) => l.at(-1)!.to <= x.from);
    if (lane) lane.push(x);
    else lanes.push([x]);
  }
  return lanes;
}

/**
 * Keep the rooms of a booking when a later revision changes it: a room of the same type keeps
 * its identity (and with it the unit, the check-in and the lock), whatever its dates do. Returns
 * for each new room the old one it continues, or null for a room the guest added.
 */
export function continueRooms(
  before: ReadonlyArray<{ id: string; roomTypeId: string | null; from: string; to: string }>,
  after: ReadonlyArray<{ roomTypeId: string | null; from: string; to: string }>,
): Array<string | null> {
  const left = [...before];
  const take = (i: number): string => left.splice(i, 1)[0]!.id;
  const out: Array<string | null> = after.map(() => null);
  // same type and same dates first, then same type with the most nights in common
  after.forEach((a, k) => {
    const i = left.findIndex(
      (b) => b.roomTypeId === a.roomTypeId && b.from === a.from && b.to === a.to,
    );
    if (i >= 0) out[k] = take(i);
  });
  after.forEach((a, k) => {
    if (out[k] !== null) return;
    let best = -1;
    for (let i = 0; i < left.length; i++) {
      if (left[i]!.roomTypeId !== a.roomTypeId) continue;
      if (best < 0 || (overlaps(left[i]!, a) && !overlaps(left[best]!, a))) best = i;
    }
    if (best >= 0) out[k] = take(best);
  });
  return out;
}
