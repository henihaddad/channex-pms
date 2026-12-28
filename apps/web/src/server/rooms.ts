import {
  autoAssign,
  checkRoomMoves,
  Id,
  LocalDate,
  roomsForNew,
  type RoomMove,
  type RoomPlan,
  type RoomProblem,
} from "@pms/core";
import {
  DrizzleOperationsRepository,
  DrizzleRoomsRepository,
  enqueueOutbox,
  rawRows,
  sql,
  type PropertyRoomPlan,
} from "@pms/db";
import { planPlace, recomputeAvailability, type RoomChange } from "@pms/jobs";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";

/** Why a move was refused, with the names the host knows. */
export interface RoomRefusal {
  problem: RoomProblem;
  /** The guest being moved. */
  guest: string;
  /** The room asked for. */
  room: string;
  /** The guest already in it, when that is the reason. */
  other: string;
}
export type RoomsMoved = { ok: true; undo: RoomMove[] } | { ok: false; refusal: RoomRefusal };

const notFound = (what: string): HttpProblem =>
  new HttpProblem(404, "not_found", `${what} not found in this property`);

function refusalOf(
  problem: RoomProblem,
  moves: readonly RoomMove[],
  plan: PropertyRoomPlan,
): RoomRefusal {
  const guestOf = (id: string): string =>
    plan.stays.find((s) => s.bookingRoomId === id)?.guest ?? "";
  const unitId = moves.find((m) => m.bookingRoomId === problem.bookingRoomId)?.unitId;
  return {
    problem,
    guest: guestOf(problem.bookingRoomId),
    room: plan.units.find((u) => u.id === unitId)?.name ?? "",
    other: problem.kind === "taken" ? guestOf(problem.by) : "",
  };
}

/** Turnover tasks and door codes follow the guest to the new room (OPS-1, INV-14). */
async function followMoves(
  ctx: ActorCtx,
  propertyId: string,
  changes: readonly RoomChange[],
): Promise<void> {
  if (changes.length === 0) return;
  const c = await container();
  await replanProperty(ctx, propertyId);
  await enqueueOutbox(ctx.tx, {
    type: "booking.room_changed",
    orgId: ctx.orgId as Id,
    aggregate: { kind: "property", id: propertyId as Id },
    payload: { propertyId, changes },
    occurredAt: c.clock.now().toString(),
    dedupeKey: `booking.room_changed:${Id.next()}`,
  });
}

export async function replanProperty(ctx: ActorCtx, propertyId: string): Promise<void> {
  const c = await container();
  await planPlace(ctx.tx, c.clock, ctx.orgId, propertyId);
}

/**
 * Move stays between rooms as one step (CAL-12, spec 08 §8.4): two guests trading rooms are two
 * moves in one call. Checked again here, whatever the calendar showed: someone else may have
 * used the room in the meantime. Returns the moves that put everything back.
 */
export async function moveRooms(
  ctx: ActorCtx,
  propertyId: string,
  moves: readonly RoomMove[],
): Promise<RoomsMoved> {
  const rooms = new DrizzleRoomsRepository(ctx.tx);
  await rooms.lockProperty(propertyId);
  const span = await rooms.span(
    propertyId,
    moves.map((m) => m.bookingRoomId),
  );
  if (!span) throw notFound("Reservation");
  const plan = await rooms.plan(propertyId, span.from, span.to);
  const problem = checkRoomMoves(moves, plan)[0];
  if (problem) return { ok: false, refusal: refusalOf(problem, moves, plan) };
  const before = new Map(plan.stays.map((s) => [s.bookingRoomId, s]));
  const real = moves.filter((m) => before.get(m.bookingRoomId)?.unitId !== m.unitId);
  await rooms.place(real);
  await followMoves(
    ctx,
    propertyId,
    real.map((m) => {
      const was = before.get(m.bookingRoomId)!;
      return { bookingId: was.bookingId, from: was.unitId, to: m.unitId };
    }),
  );
  return {
    ok: true,
    undo: real.map((m) => ({
      bookingRoomId: m.bookingRoomId,
      unitId: before.get(m.bookingRoomId)!.unitId,
    })),
  };
}

export interface RoomChoice {
  id: string;
  name: string;
  free: boolean;
}

/** The rooms a new stay could sleep in, by name; empty where the type has a single one. */
export async function roomChoices(
  ctx: ActorCtx,
  stay: { propertyId: string; roomTypeId: string; arrivalDate: string; departureDate: string },
): Promise<RoomChoice[]> {
  const plan = await new DrizzleRoomsRepository(ctx.tx).plan(
    stay.propertyId,
    stay.arrivalDate,
    stay.departureDate,
  );
  const names = new Map(plan.units.map((u) => [u.id, u.name]));
  const rooms = roomsForNew(
    { roomTypeId: stay.roomTypeId, from: stay.arrivalDate, to: stay.departureDate },
    plan,
  );
  return rooms.length > 1
    ? rooms.map((r) => ({ id: r.unitId, name: names.get(r.unitId) ?? "", free: r.free }))
    : [];
}

export async function lockRoom(
  ctx: ActorCtx,
  propertyId: string,
  bookingRoomId: string,
  locked: boolean,
): Promise<void> {
  if (!(await new DrizzleRoomsRepository(ctx.tx).setLocked(bookingRoomId, propertyId, locked)))
    throw new HttpProblem(409, "no_room", "This stay has no room to lock");
}

/** How far ahead "Assign all" looks: every stay a host can already see on the calendar. */
const ASSIGN_DAYS = 400;

/**
 * Give a room to every stay that waits for one (or to one booking's rooms), keeping stays back
 * to back so that long free stretches survive (spec 08 §8.4). Nobody who has a room is moved.
 */
export async function assignWaiting(
  ctx: ActorCtx,
  propertyId: string,
  bookingId?: string,
): Promise<{ assigned: number; left: number; undo: RoomMove[] }> {
  const c = await container();
  const rooms = new DrizzleRoomsRepository(ctx.tx);
  await rooms.lockProperty(propertyId);
  const [p] = await rawRows<{ timezone: string }>(
    ctx.tx,
    sql`select timezone from property where id = ${propertyId}`,
  );
  const today = c.clock.today(p?.timezone ?? "UTC");
  const plan = await rooms.plan(
    propertyId,
    today.toString(),
    today.plusDays(ASSIGN_DAYS).toString(),
  );
  const mine = (s: { bookingId: string }): boolean => !bookingId || s.bookingId === bookingId;
  const moves = placeWaiting(plan, mine);
  await rooms.place(moves);
  const stays = new Map(plan.stays.map((s) => [s.bookingRoomId, s]));
  await followMoves(
    ctx,
    propertyId,
    moves.map((m) => ({
      bookingId: stays.get(m.bookingRoomId)!.bookingId,
      from: null,
      to: m.unitId,
    })),
  );
  const several = roomTypesWithRooms(plan);
  return {
    assigned: moves.length,
    left:
      plan.stays.filter((s) => mine(s) && s.unitId === null && several.has(s.roomTypeId ?? ""))
        .length - moves.length,
    undo: moves.map((m) => ({ bookingRoomId: m.bookingRoomId, unitId: null })),
  };
}

export interface RoomPreview {
  /** What `moveRooms` would be asked to do. */
  moves: Array<
    RoomMove & { unitId: string; guest: string; room: string; from: string; to: string }
  >;
  /** Guests no room of their type is free for, for the whole stay. */
  left: Array<{ bookingId: string; guest: string; from: string; to: string }>;
}

/**
 * The same choice of rooms, only looked at: for stays that start before `until`. `through` is the
 * last night any of them sleeps, so a stay further ahead still counts as in the way.
 */
export async function previewWaiting(
  ctx: ActorCtx,
  propertyId: string,
  at: { from: string; until: string; through: string },
): Promise<RoomPreview> {
  const plan = await new DrizzleRoomsRepository(ctx.tx).plan(propertyId, at.from, at.through);
  const soon = (s: { from: string }): boolean => s.from < at.until;
  const moves = placeWaiting(plan, soon);
  const stays = new Map(plan.stays.map((s) => [s.bookingRoomId, s]));
  const rooms = new Map(plan.units.map((u) => [u.id, u.name]));
  const placed = new Set(moves.map((m) => m.bookingRoomId));
  const several = roomTypesWithRooms(plan);
  return {
    moves: moves.map((m) => {
      const s = stays.get(m.bookingRoomId)!;
      return { ...m, guest: s.guest, room: rooms.get(m.unitId) ?? "", from: s.from, to: s.to };
    }),
    left: plan.stays
      .filter(
        (s) =>
          soon(s) &&
          s.unitId === null &&
          s.state !== "no_show" &&
          several.has(s.roomTypeId ?? "") &&
          !placed.has(s.bookingRoomId),
      )
      .map((s) => ({ bookingId: s.bookingId, guest: s.guest, from: s.from, to: s.to })),
  };
}

/** Room types where a room has to be chosen at all. */
function roomTypesWithRooms(plan: RoomPlan): Set<string> {
  const n = new Map<string, number>();
  for (const u of plan.units) n.set(u.roomTypeId, (n.get(u.roomTypeId) ?? 0) + 1);
  return new Set([...n].filter(([, count]) => count > 1).map(([id]) => id));
}

function placeWaiting(
  plan: PropertyRoomPlan,
  wanted: (s: PropertyRoomPlan["stays"][number]) => boolean,
): Array<RoomMove & { unitId: string }> {
  const waiting = plan.stays.filter(
    (s) => wanted(s) && s.unitId === null && s.roomTypeId !== null && s.state !== "no_show",
  );
  // the engine leaves a requested booking's own stays out of "busy", so each waiting room is its
  // own request and the rooms its booking already holds stay taken
  return autoAssign(
    waiting.map((s) => ({
      bookingId: s.bookingRoomId,
      bookingRoomId: s.bookingRoomId,
      roomTypeId: s.roomTypeId!,
      checkinDate: s.from,
      checkoutDate: s.to,
    })),
    plan.units.map((u) => ({
      id: u.id,
      roomTypeId: u.roomTypeId,
      attributes: u.attributes,
      status: u.status,
      busy: [
        ...plan.stays
          .filter((s) => s.unitId === u.id)
          .map((s) => ({ from: s.from, to: s.to, bookingId: s.bookingId })),
        ...plan.blocks
          .filter((b) => b.unitId === u.id)
          .map((b) => ({ from: b.from, to: b.to, bookingId: "" })),
      ],
    })),
  ).flatMap((a) => (a.unitId ? [{ bookingRoomId: a.bookingRoomId, unitId: a.unitId }] : []));
}

export interface BlockInput {
  propertyId: string;
  unitId: string;
  /** First and last night, both blocked. */
  from: string;
  lastNight: string;
  reason: "maintenance" | "owner_stay" | "staff" | "renovation";
  note?: string | undefined;
  /** The repair it is kept free for. */
  issueId?: string | undefined;
}

/** Keep a room free of guests for some nights. Refused while a stay sleeps in it on one of them. */
export async function blockRoom(
  ctx: ActorCtx,
  i: BlockInput,
): Promise<{ ok: true; blockId: string } | { ok: false; guest: string; room: string }> {
  const to = LocalDate.parse(i.lastNight).plusDays(1).toString();
  const rooms = new DrizzleRoomsRepository(ctx.tx);
  await rooms.lockProperty(i.propertyId);
  const plan = await rooms.plan(i.propertyId, i.from, to);
  const unit = plan.units.find((u) => u.id === i.unitId);
  if (!unit) throw notFound("Room");
  const alone = plan.units.filter((u) => u.roomTypeId === unit.roomTypeId).length === 1;
  const inIt = plan.stays.find(
    (s) => s.unitId === i.unitId || (alone && s.roomTypeId === unit.roomTypeId),
  );
  if (inIt) return { ok: false, guest: inIt.guest, room: unit.name };
  const blockId = Id.next();
  await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).insertBlock({
    id: blockId,
    propertyId: i.propertyId,
    roomTypeId: unit.roomTypeId,
    unitId: unit.id,
    dateFrom: i.from,
    dateTo: to,
    reason: i.reason,
    reducesAvailability: true,
    note: i.note?.trim() || undefined,
    ...(i.issueId ? { maintenanceIssueId: i.issueId } : {}),
    createdBy: ctx.userId,
  });
  await recomputeAvailability(
    ctx.tx,
    ctx.orgId,
    i.propertyId,
    unit.roomTypeId,
    i.from,
    to,
    Date.now(),
    "block",
  );
  if (leavesACleanBehind(i.reason)) await replanProperty(ctx, i.propertyId);
  return { ok: true, blockId };
}

/** Somebody sleeps there: the room is cleaned after them like after a guest (OPS-1). */
export const leavesACleanBehind = (reason: string): boolean =>
  reason === "owner_stay" || reason === "staff";

/** Undo of a block, or its end: the nights go back on sale. */
export async function unblockRoom(
  ctx: ActorCtx,
  propertyId: string,
  blockId: string,
): Promise<void> {
  const [own] = await rawRows<{ id: string }>(
    ctx.tx,
    sql`select id from unit_block where id = ${blockId} and property_id = ${propertyId}`,
  );
  if (!own) throw notFound("Block");
  const b = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).cancelBlock(blockId);
  if (b)
    await recomputeAvailability(
      ctx.tx,
      ctx.orgId,
      b.propertyId,
      b.roomTypeId,
      b.dateFrom,
      b.dateTo,
      Date.now(),
      "block_cancelled",
    );
  await replanProperty(ctx, propertyId);
}
