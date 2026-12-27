import { Id, LocalDate, rankPlaces, type Clock, type RevisionDiff } from "@pms/core";
import {
  DrizzleOperationsRepository,
  enqueueOutbox,
  freeUnit,
  loadFamily,
  lockInventory,
  movesOf,
  placesOver,
  stayToMove,
  writeMove,
  type MovableStay,
  type Place,
  type Tx,
} from "@pms/db";
import { freeNights, recomputeNights } from "./availability.js";
import { followStay, type OpsDeps } from "./operations.js";

export type MoveProblem =
  /** No such booking, or not here any more. */
  | "unknown_stay"
  | "cancelled"
  /** The guest has left. */
  | "over"
  /** The channel booked something we have no room type for: that has to be settled first. */
  | "unmapped"
  /** The guest was promised the room they have. */
  | "locked"
  | "unknown_place"
  | "same_place"
  /** One of several rooms cannot go to another property without the others. */
  | "other_rooms"
  /** Somebody else has it by now on `nights`. */
  | "not_free";

export type MoveResult =
  | { ok: true; moveId: string; stay: MovableStay; place: Place }
  | { ok: false; problem: MoveProblem; nights?: string[] };

export interface MoveRequest {
  bookingId: string;
  /** Which room, for a booking of several. */
  bookingRoomId?: string | undefined;
  roomTypeId: string;
  /** Leave the old place closed on the nights it loses: something is broken there. */
  keepClosed?: boolean;
  by: string | null;
}

/** The nights that can still move: from tonight on for a guest who is in the house already. */
export interface NightsLeft {
  from: string;
  /** The day of departure. */
  to: string;
}

function nightsLeft(clock: Clock, stay: MovableStay): NightsLeft | null {
  const today = clock.today(stay.timezone).toString();
  if (stay.departureDate <= today) return null;
  return { from: stay.arrivalDate > today ? stay.arrivalDate : today, to: stay.departureDate };
}

function whyNot(clock: Clock, stay: MovableStay | null): MoveProblem | null {
  if (!stay) return "unknown_stay";
  if (stay.status === "cancelled") return "cancelled";
  if (stay.roomTypeId === null) return "unmapped";
  if (!nightsLeft(clock, stay)) return "over";
  return stay.locked ? "locked" : null;
}

export interface WhereTo {
  stay: MovableStay | null;
  problem: MoveProblem | null;
  nights: NightsLeft | null;
  /** What the guest pays for these nights. */
  amountMinor: number;
  places: Place[];
}

/**
 * Where this stay could go instead: free on every night that is left, the likely choice first
 * (spec 08 §8.4b). `allowed` leaves out places the person asking may not book.
 */
export async function placesFor(
  deps: { clock: Clock },
  tx: Tx,
  o: {
    bookingId: string;
    bookingRoomId?: string | undefined;
    allowed?: (propertyId: string) => boolean;
  },
): Promise<WhereTo> {
  const stay = await stayToMove(tx, o.bookingId, { bookingRoomId: o.bookingRoomId });
  const problem = whyNot(deps.clock, stay);
  if (!stay || problem) return { stay, problem, nights: null, amountMinor: 0, places: [] };
  const nights = nightsLeft(deps.clock, stay)!;
  const amountMinor = Object.entries(stay.days)
    .filter(([date]) => date >= nights.from)
    .reduce((sum, [, minor]) => sum + Number(minor), 0);
  const all = await placesOver(tx, nights);
  // its own rooms are full because of this very stay: the villa can still go to its garden flat
  const family = new Set((await loadFamily(tx, stay.roomTypeId!)).members.map((m) => m.id));
  const nowIso = deps.clock.now().toString();
  const free: Place[] = [];
  for (const place of all) {
    if (place.roomTypeId === stay.roomTypeId) continue;
    if (place.propertyId !== stay.propertyId && stay.rooms > 1) continue;
    if (o.allowed && !o.allowed(place.propertyId)) continue;
    const left = family.has(place.roomTypeId)
      ? Math.min(
          ...(
            await freeNights(tx, place.roomTypeId, nights.from, nights.to, nowIso, {
              bookingRoomIds: [stay.bookingRoomId],
            })
          ).values(),
        )
      : place.left;
    if (left > 0) free.push({ ...place, left });
  }
  return {
    stay,
    problem: null,
    nights,
    amountMinor,
    places: rankPlaces({ ...stay, amountMinor }, free),
  };
}

/**
 * Moves a stay to another room type or listing, with everything that belongs to the guest: the
 * nights from tonight on, bill, conversation, cleaning and door code. The guest keeps the dates and
 * the price. The channel still knows the place it sold; what it changes later is applied where the
 * guest is now (BK-9).
 */
export async function moveStay(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  i: MoveRequest,
): Promise<MoveResult> {
  return move(deps, tx, orgId, i, null);
}

/**
 * Puts the last move back: same room, same plan, and the nights that were left closed open again.
 * Refused like any move when somebody else has the old place by now.
 */
export async function moveBack(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  i: { bookingId: string; bookingRoomId?: string | undefined; by: string | null },
): Promise<MoveResult> {
  const last = (await movesOf(tx, i.bookingId)).find(
    (m) => !i.bookingRoomId || m.bookingRoomId === i.bookingRoomId,
  );
  if (!last) return { ok: false, problem: "unknown_stay" };
  return move(
    deps,
    tx,
    orgId,
    { ...i, bookingRoomId: last.bookingRoomId, roomTypeId: last.from.roomTypeId },
    { ratePlanId: last.from.ratePlanId, unitId: last.from.unitId, blockId: last.blockId },
  );
}

/** Whether a stay that was moved could go back now: nobody else has its old place since. */
export async function wayBackIsFree(
  deps: { clock: Clock },
  tx: Tx,
  bookingId: string,
): Promise<boolean> {
  const last = (await movesOf(tx, bookingId))[0];
  const stay = last ? await stayToMove(tx, bookingId, { bookingRoomId: last.bookingRoomId }) : null;
  // a room promised since is no reason to say that somebody else has the old one
  if (!last || !stay || whyNot(deps.clock, { ...stay, locked: false })) return false;
  const nights = nightsLeft(deps.clock, stay)!;
  const free = await freeNights(
    tx,
    last.from.roomTypeId,
    nights.from,
    nights.to,
    deps.clock.now().toString(),
    { bookingRoomIds: [stay.bookingRoomId], blockId: last.blockId },
  );
  return [...free.values()].every((n) => n > 0);
}

interface Before {
  ratePlanId: string | null;
  unitId: string | null;
  blockId: string | null;
}

async function move(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  i: MoveRequest,
  before: Before | null,
): Promise<MoveResult> {
  const no = (problem: MoveProblem, nights?: string[]): MoveResult => ({
    ok: false,
    problem,
    ...(nights ? { nights } : {}),
  });
  // the rooms first, then the booking, as everybody who changes both does; if the stay went
  // somewhere else while we waited, that place is ours to wait for too
  let stay = await stayToMove(tx, i.bookingId, { bookingRoomId: i.bookingRoomId });
  for (let known: string | null = null; stay && stay.roomTypeId && stay.roomTypeId !== known;) {
    known = stay.roomTypeId;
    await lockInventory(tx, [known, i.roomTypeId]);
    stay = await stayToMove(tx, i.bookingId, { bookingRoomId: i.bookingRoomId, forUpdate: true });
  }
  const problem = whyNot(deps.clock, stay);
  if (!stay || problem) return no(problem ?? "unknown_stay");
  const old = stay.roomTypeId!;
  if (old === i.roomTypeId) return no("same_place");
  const nights = nightsLeft(deps.clock, stay)!;
  const [place] = await placesOver(tx, nights, i);
  if (!place) return no("unknown_place");
  if (place.propertyId !== stay.propertyId && stay.rooms > 1) return no("other_rooms");

  const now = deps.clock.now().toString();
  // what we closed behind the guest is not in their way back
  const free = await freeNights(tx, i.roomTypeId, nights.from, nights.to, now, {
    bookingRoomIds: [stay.bookingRoomId],
    blockId: before?.blockId ?? null,
  });
  const taken = [...free].filter(([, n]) => n < 1).map(([date]) => date);
  if (taken.length > 0) return no("not_free", taken);

  const ops = new DrizzleOperationsRepository(tx, orgId);
  const reopened = before?.blockId ? await ops.cancelBlock(before.blockId) : null;

  // where the channel thinks the guest is; back there, nothing is special about this stay any more
  const booked = stay.placement ?? {
    channelRoomTypeId: old,
    channelRatePlanId: stay.ratePlanId,
    channelPropertyId: stay.propertyId,
    by: null,
    at: now,
  };
  const home = booked.channelRoomTypeId === i.roomTypeId;
  const blockId = i.keepClosed ? Id.next() : null;
  if (blockId)
    await ops.insertBlock({
      id: blockId,
      propertyId: stay.propertyId,
      roomTypeId: old,
      unitId: stay.unitId ?? (await freeUnit(tx, old, nights, stay)),
      dateFrom: nights.from,
      dateTo: nights.to,
      reason: "maintenance",
      reducesAvailability: true,
      ...(i.by ? { createdBy: i.by } : {}),
    });
  const moveId = Id.next();
  await writeMove(
    tx,
    orgId,
    stay,
    {
      roomTypeId: place.roomTypeId,
      propertyId: place.propertyId,
      ratePlanId:
        before?.ratePlanId ??
        (home ? (booked.channelRatePlanId ?? null) : null) ??
        place.ratePlanId,
      // a listing with one unit needs no choice; elsewhere, somebody who picks rooms gets one
      unitId:
        place.propertyKind !== "single_unit" && (stay.unitId || before?.unitId)
          ? await freeUnit(tx, place.roomTypeId, nights, {
              bookingRoomId: stay.bookingRoomId,
              prefer: before?.unitId ?? null,
            })
          : null,
      placement: home ? null : { ...booked, by: i.by, at: now },
    },
    { id: moveId, from: nights.from, blockId, by: i.by, at: now },
  );

  const dates = spread(old, nights.from, nights.to).map((n) => n.date);
  const diff: RevisionDiff = {
    first: false,
    statusChanged: null,
    datesChanged: null,
    amountChanged: false,
    nightsAdded: dates.map((date) => ({ roomTypeId: place.roomTypeId, date })),
    nightsRemoved: dates.map((date) => ({ roomTypeId: old, date })),
    mappingState: "mapped",
  };
  await recomputeNights(
    tx,
    orgId,
    [
      ...diff.nightsAdded,
      ...diff.nightsRemoved,
      ...(reopened ? spread(reopened.roomTypeId, reopened.dateFrom, reopened.dateTo) : []),
    ],
    deps.clock.now().epochMilliseconds,
    "stay_moved",
  );
  // cleaning and door code change now, not when the worker gets to it: whoever moved the guest
  // reads the new code on the next screen
  await followStay(deps, tx, orgId, {
    bookingId: stay.bookingId,
    propertyIds: [place.propertyId, stay.propertyId],
  });
  // the same event as any other change of a booking, for plugins and whoever else follows bookings
  await enqueueOutbox(tx, {
    type: "booking.revision_applied",
    orgId: orgId as Id,
    aggregate: { kind: "booking", id: stay.bookingId as Id },
    payload: {
      propertyId: place.propertyId,
      bookingId: stay.bookingId,
      diff,
      revisionId: stay.lastRevisionId,
      movedFrom: { propertyId: stay.propertyId, roomTypeId: old },
    },
    occurredAt: now,
    dedupeKey: `booking.moved:${moveId}`,
  });
  return { ok: true, moveId, stay, place };
}

function spread(
  roomTypeId: string,
  from: string,
  to: string,
): Array<{ roomTypeId: string; date: string }> {
  const out: Array<{ roomTypeId: string; date: string }> = [];
  for (let d = LocalDate.parse(from); d.toString() < to; d = d.plusDays(1))
    out.push({ roomTypeId, date: d.toString() });
  return out;
}
