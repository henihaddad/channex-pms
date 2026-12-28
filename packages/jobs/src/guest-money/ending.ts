import { stayBill, stayEnding, type CancellationPolicy, type StayEnding } from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzleReservationRepository,
  rawRows,
  sql,
  type ReservationDetail,
  type StayFacts,
  type Tx,
} from "@pms/db";
import { moneyRepo, type GuestMoneyDeps } from "./shared.js";

type Deps = Pick<GuestMoneyDeps, "crypto" | "clock">;

/** The policy record is free-form JSON from the property editor; unknown shapes fall back to flexible/3 days/100 %. */
export function parsePolicy(raw: Record<string, unknown> | null): CancellationPolicy {
  const type = typeof raw?.type === "string" ? raw.type : "flexible";
  if (type === "non_refundable") return { type: "non_refundable" };
  if (type === "first_night") return { type: "first_night" };
  return {
    type: "flexible",
    freeUntilDaysBefore: Number(raw?.freeUntilDaysBefore ?? 3),
    lateFeePercent: Number(raw?.lateFeePercent ?? 100),
  };
}

async function load(
  deps: Deps,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<{ stay: StayFacts; detail: ReservationDetail; policy: CancellationPolicy } | null> {
  const stay = await moneyRepo(tx, orgId).facts(bookingId, deps.clock.now().toString());
  const detail = await new DrizzleReservationRepository(tx, orgId, deps.crypto).detail(bookingId);
  if (!stay || !detail) return null;
  const [p] = await rawRows<{ cancellation: Record<string, unknown> | null }>(
    tx,
    sql`select cancellation from policy where property_id = ${stay.propertyId} limit 1`,
  );
  return { stay, detail, policy: parsePolicy(p?.cancellation ?? null) };
}

type Room = ReservationDetail["rooms"][number];
const nightsOf = (r: Room): number[] => r.days.map((d) => Number(d.amountMinor));
const total = (amounts: readonly number[]): number => amounts.reduce((n, a) => n + a, 0);

/**
 * What cancelling a direct stay today leaves its guest to pay (spec 10 §10.6), by the property's own
 * policy: the same answer on the guest's page, in the dialog a colleague confirms and for the API.
 */
export async function cancellationToday(
  deps: Deps,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<(StayEnding & { policy: CancellationPolicy; currency: string }) | null> {
  const r = await load(deps, tx, orgId, bookingId);
  if (!r) return null;
  const { stay, detail, policy } = r;
  const unused = await new DrizzleBillingRepository(tx, orgId).unused(bookingId, stay.today);
  return {
    policy,
    currency: stay.currency,
    ...stayEnding({
      policy,
      today: stay.today,
      arrival: stay.arrival,
      priceMinor: stay.totalMinor + unused.adjustmentsMinor,
      firstNightMinor: detail.rooms.reduce((n, room) => n + (nightsOf(room)[0] ?? 0), 0),
      spentMinor: stay.roomChargesMinor,
      restMinor: stayBill({ ...stay, status: "cancelled" }) - unused.minor,
    }),
  };
}

/**
 * What a guest who never came is charged for one room (spec 08 §8.10). Null where a channel collects
 * the price, because nothing is charged here then. The last room of a stay takes its extras with it.
 */
export async function noShowToday(
  deps: Deps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; bookingRoomId: string },
): Promise<(StayEnding & { currency: string }) | null> {
  const r = await load(deps, tx, orgId, input.bookingId);
  const room = r?.detail.rooms.find((x) => x.id === input.bookingRoomId);
  if (!r || !room || r.stay.paymentCollect === "ota") return null;
  const { stay, detail, policy } = r;
  const billing = new DrizzleBillingRepository(tx, orgId);
  const nights = nightsOf(room);
  const last = detail.rooms.every((x) => x.id === room.id || x.stayState === "no_show");
  // the last room takes what the price holds beside the nights with it
  const roomMinor = last ? stay.totalMinor - stay.unusedMinor : total(nights);
  const posted = await billing.postedNights(stay.bookingId, room.id);
  const unused = last
    ? await billing.unused(stay.bookingId, stay.today)
    : { minor: 0, adjustmentsMinor: 0 };
  return {
    currency: stay.currency,
    ...stayEnding({
      policy,
      today: stay.today,
      arrival: stay.arrival,
      priceMinor: roomMinor + unused.adjustmentsMinor,
      firstNightMinor: nights[0] ?? 0,
      spentMinor: 0,
      restMinor:
        stayBill({
          ...stay,
          unusedMinor: stay.unusedMinor + roomMinor,
          roomChargesMinor: stay.roomChargesMinor - total(posted.map((n) => n.amountMinor)),
        }) - unused.minor,
    }),
  };
}

/** What a stay costs once somebody who was given up on comes after all. */
export interface ExpectedAgain {
  currency: string;
  billMinor: number;
  /** Still to pay of it; negative when they paid more. */
  owedMinor: number;
  /** The fee that comes off. */
  feeMinor: number;
}

/**
 * The bill after a no-show is taken back, for the dialog that asks (spec 08 §8.10). Null where a
 * channel collects the price: nothing was charged here, and nothing changes.
 */
export async function expectedAgainToday(
  deps: Deps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; bookingRoomId: string },
): Promise<ExpectedAgain | null> {
  const r = await load(deps, tx, orgId, input.bookingId);
  const room = r?.detail.rooms.find((x) => x.id === input.bookingRoomId);
  if (!r || !room || r.stay.paymentCollect === "ota") return null;
  const { stay, detail } = r;
  const billing = new DrizzleBillingRepository(tx, orgId);
  const others = detail.rooms.filter((x) => x.id !== room.id && x.stayState === "no_show");
  const feeMinor = await billing.sumUnder(stay.bookingId, `no_show_fee:${room.id}`);
  const extrasOff = await billing.sumUnder(stay.bookingId, "cancelled:");
  const closed = await billing.closedNights(room.id);
  const billMinor = stayBill({
    ...stay,
    unusedMinor: total(others.flatMap(nightsOf)),
    roomChargesMinor: stay.roomChargesMinor + total(closed.map((n) => n.amountMinor)),
    otherChargesMinor: stay.otherChargesMinor - feeMinor - extrasOff,
  });
  return { currency: stay.currency, billMinor, owedMinor: billMinor - stay.paidMinor, feeMinor };
}
