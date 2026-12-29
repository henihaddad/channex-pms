import { afterMidnight } from "@pms/core";
import {
  DrizzleOperationsRepository,
  DrizzleReservationRepository,
  DrizzleTodayRepository,
  rawRows,
  sql,
  SHIPPED_VIEWS,
  type ReservationRow,
  type StayDetail,
} from "@pms/db";
import type { ActorCtx } from "../with-permission";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { guestNames } from "../guest-name";

/** Who comes, who leaves, who stays, and the press that says they are here or gone. */

export interface TodayStay {
  bookingId: string;
  propertyId: string;
  place: string;
  guest: string;
  channel: string | null;
  adults: number;
  children: number;
  arrivalDate: string;
  departureDate: string;
  currency: string;
  balanceMinor: number;
  /** It has no room yet, or we do not know which rate it is on. */
  needsRoom: boolean;
  detail: StayDetail | null;
  /** What whoever arrives asked for, a wish per line (spec 05 BK-12). */
  asksFor: string[];
}
export interface TodayStays {
  arriving: TodayStay[];
  leaving: TodayStay[];
  staying: TodayStay[];
  total: { arriving: number; leaving: number; staying: number };
}
const STAYS_HERE = 40;

/** Whoever opens the door reads them in the order they come: when they said, else from when they may. */
function coming({ detail }: TodayStay): string {
  const hour = detail?.saidArrival ?? detail?.checkIn ?? "";
  return hour !== "" && afterMidnight(hour) ? `24:00 ${hour}` : hour;
}

export async function todayStays(
  ctx: ActorCtx,
  reservations: DrizzleReservationRepository,
  today: string,
): Promise<TodayStays> {
  const read = async (view: string) =>
    reservations.list({ ...SHIPPED_VIEWS[view]!(today), limit: STAYS_HERE }, today);
  const arriving = await read("arrivals_today");
  const leaving = await read("departures_today");
  const inside = await read("in_stay");
  const live = (rows: ReservationRow[]) => rows.filter((r) => r.status !== "cancelled");
  const staying = live(inside.rows).filter((r) => r.arrivalDate !== today);
  const all = [...live(arriving.rows), ...live(leaving.rows), ...staying];
  const details = await new DrizzleTodayRepository(ctx.tx, ctx.orgId).stays(
    all.map((r) => r.id),
    today,
  );
  const wishes = await reservations.wishesOf(live(arriving.rows).map((r) => r.id));
  const { named } = await guestNames();
  const view = (r: ReservationRow): TodayStay => ({
    bookingId: r.id,
    propertyId: r.propertyId,
    place: r.propertyTitle,
    guest: named(r.guestFullName),
    channel: r.otaName,
    adults: r.adults,
    children: r.children,
    arrivalDate: r.arrivalDate,
    departureDate: r.departureDate,
    currency: r.currency,
    balanceMinor: r.balanceMinor,
    needsRoom: r.mappingState !== "mapped" || r.unassignedRooms > 0,
    detail: details.get(r.id) ?? null,
    asksFor: Object.values(wishes.get(r.id) ?? {}).flat(),
  });
  const by = (hour: (s: TodayStay) => string) => (a: TodayStay, b: TodayStay) =>
    hour(a).localeCompare(hour(b)) || a.place.localeCompare(b.place);
  const shown = {
    arriving: live(arriving.rows).map(view).sort(by(coming)),
    leaving: live(leaving.rows)
      .map(view)
      .sort(by((s) => s.detail?.checkOut ?? "")),
    staying: staying.map(view).sort((a, b) => a.departureDate.localeCompare(b.departureDate)),
  };
  return {
    ...shown,
    total: {
      arriving: Math.max(arriving.total, shown.arriving.length),
      leaving: Math.max(leaving.total, shown.leaving.length),
      staying: Math.max(inside.total - shown.arriving.length, shown.staying.length),
    },
  };
}

type RoomState = "expected" | "checked_in" | "checked_out";
export interface StayStep {
  roomId: string;
  state: RoomState;
  /** What the room itself was before a departure made it dirty. */
  unitStatus: string | null;
}

/**
 * The guest is here, or has gone, for every room of the booking. Returns what it was, which is
 * what `restoreStay` takes. A room marked as a no-show is not touched.
 */
export async function markStay(
  ctx: ActorCtx,
  i: { propertyId: string; bookingId: string; state: "checked_in" | "checked_out" },
): Promise<StayStep[]> {
  const was = await stayRooms(ctx, i.propertyId, i.bookingId);
  if (was.length === 0) throw new HttpProblem(404, "not_found", "Reservation not found");
  const c = await container();
  const reservations = new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto);
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const steps = was.filter((r) => r.state !== "no_show" && r.state !== i.state);
  for (const r of steps) {
    await reservations.setStayState(r.roomId, i.state, ctx.userId);
    if (i.state === "checked_out" && r.unitId) await ops.roomIs(r.unitId, "dirty");
  }
  return steps.map((r) => ({
    roomId: r.roomId,
    state: r.state as RoomState,
    unitStatus: i.state === "checked_out" ? r.unitStatus : null,
  }));
}

export async function restoreStay(
  ctx: ActorCtx,
  i: { propertyId: string; bookingId: string; steps: StayStep[] },
): Promise<void> {
  const now = new Map((await stayRooms(ctx, i.propertyId, i.bookingId)).map((r) => [r.roomId, r]));
  const c = await container();
  const reservations = new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto);
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  for (const s of i.steps) {
    const room = now.get(s.roomId);
    if (!room) continue;
    await reservations.setStayState(s.roomId, s.state, ctx.userId);
    // somebody may have cleaned it since: only the mark this very step left is taken away
    if (room.unitId && s.unitStatus && room.unitStatus === "dirty")
      await ops.setUnitStatus(room.unitId, s.unitStatus);
  }
}

const stayRooms = (ctx: ActorCtx, propertyId: string, bookingId: string) =>
  rawRows<{ roomId: string; state: string; unitId: string | null; unitStatus: string | null }>(
    ctx.tx,
    sql`select br.id as "roomId", coalesce(ss.state, 'expected') as state, u.id as "unitId", u.status as "unitStatus"
      from booking b join booking_room br on br.booking_id = b.id
      left join stay_state ss on ss.booking_room_id = br.id
      left join unit u on u.id = coalesce(br.assigned_unit_id, (select su.id from unit su where su.property_id = b.property_id and su.is_system_managed and su.archived_at is null limit 1))
      where b.id = ${bookingId} and b.property_id = ${propertyId} and b.status <> 'cancelled' order by br.id`,
  );
