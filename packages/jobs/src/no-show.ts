import { Id, LocalDate, type RevisionDiff } from "@pms/core";
import {
  absentRooms,
  asSystem,
  DrizzleBillingRepository,
  DrizzleChannelReportRepository,
  enqueueOutbox,
  lockInventory,
  rawRows,
  sql,
  stayRoom,
  unitTakenSql,
  writeAbsence,
  type StayRoom,
  type Tx,
} from "@pms/db";
import { dateRuns, freeNights, recomputeNights } from "./availability.js";
import { settleChannelAlerts } from "./channel-reports.js";
import type { TxRunner } from "./channels.js";
import {
  expectedAgainToday,
  finishCancellation,
  sendRefund,
  writeExpectedAgain,
  writeNoShow,
  type ExpectedAgain,
  type GuestMoneyDeps,
  type MoneyActor,
} from "./guest-money/index.js";
import { moneyRepo } from "./guest-money/shared.js";
import {
  codesAgain,
  DID_NOT_ARRIVE,
  followStay,
  replanAround,
  stoppedCodes,
  tellAssignees,
  type OpsDeps,
} from "./operations.js";

export type NoShowDeps = OpsDeps & GuestMoneyDeps;

/** Which room of which booking. */
export interface WhichRoom {
  bookingId: string;
  bookingRoomId: string;
}

export type NoShowProblem =
  /** No such room, or the channel has taken it off the booking since. */
  | "unknown_stay"
  | "cancelled"
  /** Their day has not come yet. */
  | "early"
  /** They have checked in. */
  | "arrived"
  /** The channel knows, and has ended the booking (spec 05 BK-13). */
  | "told";

function whyNot(room: StayRoom | null, today: string): NoShowProblem | null {
  if (!room) return "unknown_stay";
  if (room.status === "cancelled") return "cancelled";
  if (room.state === "checked_in" || room.state === "checked_out") return "arrived";
  return today < room.arrivalDate ? "early" : null;
}

const typesOf = (room: StayRoom): string[] => [
  ...new Set(room.nights.flatMap((n) => (n.roomTypeId ? [n.roomTypeId] : []))),
];

/** The rooms first, then the booking, as everybody who changes both does. */
async function hold(tx: Tx, which: WhichRoom): Promise<StayRoom | null> {
  let held: string[] = [];
  let room = await stayRoom(tx, which);
  // moved somewhere else while we waited: that place is ours to wait for too
  while (room && typesOf(room).some((t) => !held.includes(t))) {
    held = [...held, ...typesOf(room)];
    await lockInventory(tx, held);
    room = await stayRoom(tx, which);
  }
  return room && stayRoom(tx, which, { forUpdate: true });
}

/** What hangs on the nights of a room: the calendar, on every listing that shares it, and the cleaning. */
async function follow(
  deps: NoShowDeps,
  tx: Tx,
  orgId: string,
  room: StayRoom,
  source: string,
): Promise<void> {
  await recomputeNights(tx, orgId, room.nights, deps.clock.now().epochMilliseconds, source);
  const at = [...new Set([room.propertyId, ...room.nights.map((n) => n.propertyId)])];
  const { changed } = await replanAround(deps, tx, orgId, at);
  await tellAssignees(deps, tx, orgId, changed);
}

/** The same event as any other change of a booking, for plugins and whoever else follows bookings. */
async function announce(
  deps: NoShowDeps,
  tx: Tx,
  orgId: string,
  room: StayRoom,
  change: Pick<RevisionDiff, "nightsAdded" | "nightsRemoved" | "expectedAgain">,
  more: Record<string, unknown> = {},
): Promise<void> {
  const diff: RevisionDiff = {
    first: false,
    statusChanged: null,
    datesChanged: null,
    amountChanged: false,
    mappingState: "mapped",
    ...change,
  };
  await enqueueOutbox(tx, {
    type: "booking.revision_applied",
    orgId: orgId as Id,
    aggregate: { kind: "booking", id: room.bookingId as Id },
    payload: {
      propertyId: room.propertyId,
      bookingId: room.bookingId,
      diff,
      revisionId: room.lastRevisionId,
      ...more,
    },
    occurredAt: deps.clock.now().toString(),
    dedupeKey: `booking.no_show:${Id.next()}`,
  });
}

export type MarkResult =
  | {
      ok: true;
      /** Nobody is left of the whole booking. */
      over: boolean;
      /** Moves the money, once what is written here is committed. */
      finish: (run: TxRunner) => Promise<void>;
    }
  | { ok: false; problem: NoShowProblem };

/**
 * The guest of a room never came (spec 08 §8.10). In one transaction its nights go back on sale on
 * every channel, nobody cleans after them, their door code stops and the bill says what they owe
 * for it. Somebody who marks the same room again corrects the fee; nothing is charged twice.
 */
export async function markNoShow(
  deps: NoShowDeps,
  tx: Tx,
  orgId: string,
  i: WhichRoom & { feeMinor: number; by: MoneyActor },
): Promise<MarkResult> {
  const room = await hold(tx, i);
  const problem = whyNot(room, deps.clock.today(room?.timezone ?? "UTC").toString());
  if (!room || problem) return { ok: false, problem: problem ?? "unknown_stay" };
  const at = deps.clock.now().toString();
  if (room.state !== "no_show") {
    await writeAbsence(tx, orgId, { ...i, absent: true, by: i.by.id, at });
    await follow(deps, tx, orgId, room, "no_show");
    await announce(
      deps,
      tx,
      orgId,
      room,
      { nightsAdded: [], nightsRemoved: room.nights },
      { nobodyCame: [room.bookingRoomId] },
    );
  }
  const [left] = await rawRows<{ rooms: number }>(
    tx,
    sql`select count(*)::int as rooms from booking_room where booking_id = ${i.bookingId}`,
  );
  const over = (await absentRooms(tx, i.bookingId)).size === left!.rooms;
  // the door is somebody else's by tonight
  if (over || room.unitId)
    await followStay(deps, tx, orgId, {
      bookingId: i.bookingId,
      moved: false,
      goesOn: false,
      why: DID_NOT_ARRIVE,
      ...(over ? {} : { unitId: room.unitId }),
    });
  const written = await writeNoShow(deps, tx, orgId, { ...i, over });
  return {
    ok: true,
    over,
    finish: async (run) => {
      await (over
        ? finishCancellation(deps, orgId, written, i.by, run)
        : sendRefund(deps, orgId, written, run));
    },
  };
}

/**
 * No-shows from before the nights said so (migration 0042): the room was marked, but its nights
 * stayed sold and on the bill. Returns how many rooms were brought up to date.
 */
export async function openOldNoShows(
  deps: Pick<NoShowDeps, "db" | "clock">,
  orgId: string,
): Promise<number> {
  const old = await asSystem(deps.db, orgId, (tx) =>
    rawRows<WhichRoom & { by: string | null; at: string }>(
      tx,
      sql`select booking_id as "bookingId", booking_room_id as "bookingRoomId", updated_by as by, updated_at::text as at
          from stay_state where state = 'no_show' and no_show_at is null order by booking_id, booking_room_id`,
    ),
  );
  for (const i of old)
    await asSystem(deps.db, orgId, async (tx) => {
      const room = await hold(tx, i);
      if (room?.state !== "no_show") return;
      await writeAbsence(tx, orgId, { ...i, absent: true });
      const now = deps.clock.now().epochMilliseconds;
      const today = deps.clock.today(room.timezone).toString();
      const ahead = room.nights.filter((n) => n.date >= today);
      await recomputeNights(tx, orgId, ahead, now, "no_show");
      await new DrizzleBillingRepository(tx, orgId).takeOffNights(i.bookingId, i.bookingRoomId, {
        today,
        by: "system",
      });
    });
  return old.length;
}

/** What stands against taking a no-show back, and what it means. */
export interface WayBack {
  problem: NoShowProblem | null;
  /** Nights from today on that somebody else has booked, or somebody has closed, since. */
  taken: string[];
  /** The unit they had is somebody else's by now: they need another one. */
  unitTaken: boolean;
  /** Their door code stopped: they get a new one, which somebody has to give them. */
  newCode: boolean;
  /** Null where a channel collects the price. */
  money: ExpectedAgain | null;
}

export async function wayBackOf(
  deps: Pick<NoShowDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  which: WhichRoom,
): Promise<WayBack> {
  const room = await stayRoom(tx, which);
  const problem = room ? await noWayBack(tx, orgId, room) : "unknown_stay";
  if (!room || problem)
    return { problem, taken: [], unitTaken: false, newCode: false, money: null };
  const [unit] = await rawRows<{ taken: boolean }>(
    tx,
    sql`select ${unitTakenSql("br")} as taken from booking_room br where br.id = ${room.bookingRoomId}`,
  );
  return {
    problem,
    taken: await takenSince(deps, tx, room),
    unitTaken: unit?.taken ?? false,
    newCode: (await stoppedCodes(deps, tx, room.bookingId, room.bookingRoomId)).length > 0,
    money: await expectedAgainToday(deps, tx, orgId, which),
  };
}

/** A booking that the channel has cancelled, or is just cancelling because we told it. */
async function noWayBack(tx: Tx, orgId: string, room: StayRoom): Promise<NoShowProblem | null> {
  if (room.status === "cancelled") return "cancelled";
  const said = await new DrizzleChannelReportRepository(tx, orgId).of([room.bookingId]);
  return said.some((r) => r.kind === "no_show" && r.state === "told") ? "told" : null;
}

async function takenSince(
  deps: Pick<NoShowDeps, "clock">,
  tx: Tx,
  room: StayRoom,
): Promise<string[]> {
  const today = deps.clock.today(room.timezone).toString();
  const now = deps.clock.now().toString();
  const taken: string[] = [];
  for (const type of typesOf(room)) {
    const ahead = room.nights.filter((n) => n.roomTypeId === type && n.date >= today);
    for (const { from, to } of dateRuns(ahead.map((n) => n.date))) {
      const until = LocalDate.parse(to).plusDays(1).toString();
      for (const [date, free] of await freeNights(tx, type, from, until, now, {
        bookingRoomId: room.bookingRoomId,
      }))
        if (free < 1) taken.push(date);
    }
  }
  return taken;
}

/**
 * They came after all (spec 08 §8.10): the room is expected again, its nights close on every channel,
 * the cleaning is planned, a new door code is made and the bill is what it was before the no-show.
 * It goes ahead when somebody else has the nights by now, because the guest is at the door: the two
 * are then a double booking, with everything that offers to solve one. What cannot be taken back is
 * a booking that the channel has cancelled, or is cancelling because it was told; a report that is
 * still on its way there is stopped.
 */
export async function takeBackNoShow(
  deps: NoShowDeps,
  tx: Tx,
  orgId: string,
  i: WhichRoom & { by: MoneyActor },
): Promise<{ ok: true; taken: string[] } | { ok: false; problem: NoShowProblem }> {
  const room = await hold(tx, i);
  if (!room) return { ok: false, problem: "unknown_stay" };
  if (room.state !== "no_show") return { ok: true, taken: [] };
  const problem = await noWayBack(tx, orgId, room);
  if (problem) return { ok: false, problem };
  await new DrizzleChannelReportRepository(tx, orgId).drop(i.bookingId, "no_show");
  const taken = await takenSince(deps, tx, room);
  const at = deps.clock.now().toString();
  await writeAbsence(tx, orgId, { ...i, absent: false, by: i.by.id, at });
  await follow(deps, tx, orgId, room, "no_show_taken_back");
  await codesAgain(deps, tx, orgId, i.bookingId);
  await writeExpectedAgain(tx, orgId, {
    bookingId: i.bookingId,
    bookingRoomIds: [i.bookingRoomId],
    today: deps.clock.today(room.timezone).toString(),
    by: i.by.id,
  });
  await moneyRepo(tx, orgId).refreshAgreement(i.bookingId, at);
  await announce(deps, tx, orgId, room, {
    nightsAdded: room.nights,
    nightsRemoved: [],
    expectedAgain: [i.bookingRoomId],
  });
  await settleChannelAlerts(tx, orgId, deps.clock);
  return { ok: true, taken };
}
