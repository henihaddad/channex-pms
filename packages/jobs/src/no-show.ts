import {
  noShowFee,
  type CancellationPolicy,
  type Clock,
  type Crypto,
  type LockProvider,
} from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzleOperationsRepository,
  DrizzleReservationRepository,
  DrizzleTermsRepository,
  rawRows,
  sql,
  type ReservationDetail,
  type Tx,
} from "@pms/db";
import { recomputeAvailability } from "./availability.js";
import { cancellationPolicy } from "./booking-engine.js";
import { followMoney } from "./booking-money.js";

/**
 * A guest who never came (spec 08 §8.4): the nights left are sold again, nobody cleans up after
 * them, their door code stops working, and they owe what the property's policy says of a
 * cancellation that late, not all the nights and a fee on top. Somebody who turns up at two in
 * the morning is put back with one press.
 */
export interface NoShowDeps {
  clock: Clock;
  crypto: Crypto;
  lock: LockProvider;
}

export interface NoShowCost {
  policy: CancellationPolicy;
  /** What stays owed for the room, and the nights it owes nothing for. */
  feeMinor: number;
  notChargedMinor: number;
  /** What was taken off the price before and goes with those nights (`cancelBill`). */
  goneMinor: number;
  /** The guest paid the channel: any fee is between the two of them, and nothing changes here. */
  channelPays: boolean;
}

/** What marking this room as a no-show does to the bill, before anybody does it. */
export async function noShowCost(
  tx: Tx,
  orgId: string,
  d: ReservationDetail,
  bookingRoomId: string,
): Promise<NoShowCost | null> {
  const room = d.rooms.find((r) => r.id === bookingRoomId);
  if (!room) return null;
  const policy = await cancellationPolicy(tx, d.propertyId);
  return {
    policy,
    ...noShowFee(
      policy,
      {
        arrivalDate: room.checkinDate,
        nightsMinor: room.days.map((n) => Number(n.amountMinor)),
      },
      nobodyElse(d, bookingRoomId) ? await restOfTheBill(tx, orgId, d.id) : undefined,
    ),
    channelPays: d.paymentCollect === "ota",
  };
}

const nobodyElse = (d: ReservationDetail, bookingRoomId: string): boolean =>
  d.rooms.every((r) => r.id === bookingRoomId || r.stayState === "no_show");

/**
 * What the guest of the last room owes and was let off beside its nights. While others of the
 * party are there, a reduction stays with them.
 */
async function restOfTheBill(
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<{ chargedMinor: number; reducedMinor: number }> {
  const terms = new DrizzleTermsRepository(tx, orgId);
  const stay = await terms.stay(bookingId);
  const { chargedMinor, reducedMinor } = await new DrizzleBillingRepository(tx, orgId).byHand(
    bookingId,
  );
  const others = stay ? await terms.absentRooms(stay) : [];
  return { chargedMinor: others.reduce((n, r) => n + r.feeMinor, chargedMinor), reducedMinor };
}

export interface NoShow {
  bookingId: string;
  bookingRoomId: string;
  by: string;
  reason?: string;
  /** Charge nothing at all, whatever the policy says. */
  waiveFee?: boolean;
}

export async function markNoShow(
  deps: NoShowDeps,
  tx: Tx,
  orgId: string,
  n: NoShow,
): Promise<{ feeMinor: number } | null> {
  const reservations = new DrizzleReservationRepository(tx, orgId, deps.crypto);
  const d = await reservations.detail(n.bookingId);
  const cost = d ? await noShowCost(tx, orgId, d, n.bookingRoomId) : null;
  if (!d || !cost || d.status === "cancelled") return null;
  // what the guest pays the channel is between the two of them; anything else is this fee
  const feeMinor = n.waiveFee ? 0 : cost.feeMinor;
  await reservations.setStayState(n.bookingRoomId, "no_show", n.by, {
    reason: n.reason,
    // the reduction stays on the bill, so that much more of the nights does
    feeMinor: cost.channelPays ? null : feeMinor + cost.goneMinor,
  });
  if (nobodyElse(d, n.bookingRoomId)) {
    const ops = new DrizzleOperationsRepository(tx, orgId);
    for (const c of await ops.activeCredentials(n.bookingId)) {
      await deps.lock.revoke({ unitRef: c.unitId ?? d.propertyId, providerRef: c.providerRef });
      await ops.revokeCredential(c.id, "did not come");
    }
  }
  await followMoney(deps, tx, orgId, n.bookingId);
  await release(deps, tx, orgId, d, n.bookingRoomId);
  return { feeMinor: cost.channelPays ? 0 : feeMinor };
}

/** They came after all: the nights are theirs again, as far as nobody else has them. */
export async function undoNoShow(
  deps: NoShowDeps,
  tx: Tx,
  orgId: string,
  n: Pick<NoShow, "bookingId" | "bookingRoomId" | "by">,
): Promise<{ overbooked: boolean; lostRoom: boolean } | null> {
  const reservations = new DrizzleReservationRepository(tx, orgId, deps.crypto);
  const d = await reservations.detail(n.bookingId);
  const room = d?.rooms.find((r) => r.id === n.bookingRoomId);
  if (!d || room?.stayState !== "no_show") return null;
  await reservations.setStayState(n.bookingRoomId, "expected", n.by);
  // the room may have gone to somebody else: this stay then waits for another one
  const lost = await rawRows<{ id: string }>(
    tx,
    sql`update booking_room br set assigned_unit_id = null, room_locked = false
        where br.id = ${n.bookingRoomId} and br.assigned_unit_id is not null and exists (
          select 1 from booking_room o join booking b on b.id = o.booking_id left join stay_state ss on ss.booking_room_id = o.id
          where o.assigned_unit_id = br.assigned_unit_id and o.id <> br.id and b.status <> 'cancelled' and coalesce(ss.state, 'expected') <> 'no_show'
            and o.checkin_date < br.checkout_date and o.checkout_date > br.checkin_date)
        returning br.id`,
  );
  await followMoney(deps, tx, orgId, n.bookingId);
  const { overbooked } = await release(deps, tx, orgId, d, n.bookingRoomId);
  return { overbooked: overbooked > 0, lostRoom: lost.length > 0 };
}

/** Count the room's nights again from today on, and send what changed to the channels. */
async function release(
  deps: Pick<NoShowDeps, "clock">,
  tx: Tx,
  orgId: string,
  d: ReservationDetail,
  bookingRoomId: string,
): Promise<{ overbooked: number }> {
  const room = d.rooms.find((r) => r.id === bookingRoomId);
  const today = deps.clock.today(d.timezone).toString();
  if (!room?.roomTypeId || room.checkoutDate <= today) return { overbooked: 0 };
  return recomputeAvailability(
    tx,
    orgId,
    d.propertyId,
    room.roomTypeId,
    room.checkinDate > today ? room.checkinDate : today,
    room.checkoutDate,
    deps.clock.now().epochMilliseconds,
    "no_show",
  );
}
