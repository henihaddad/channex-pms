import { bookingBalance, soldHere, type BalanceState } from "@pms/core";
import { ARRIVAL_HOUR, DrizzleReservationRepository, rawRows, sql } from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";

/** A stay as the calendar's card shows it: who, when, how much, which room, what is open. */
export interface StayCard {
  bookingId: string;
  bookingRoomId: string;
  propertyId: string;
  propertyTitle: string;
  guest: string;
  otaName: string | null;
  code: string | null;
  /** Sold here, so its dates can change here (spec 08 §8.4). */
  direct: boolean;
  from: string;
  to: string;
  adults: number;
  children: number;
  currency: string;
  /** Everything the guest pays for the stay, to us or to the channel. */
  totalMinor: number;
  balance: BalanceState;
  state: "expected" | "checked_in" | "checked_out" | "no_show";
  roomTypeTitle: string | null;
  unitId: string | null;
  unitName: string | null;
  locked: boolean;
  /** Rooms of the stay's type; one means there is nothing to choose. */
  units: Array<{ id: string; name: string }>;
  rooms: number;
  /** The conversation, when there is one. */
  threadId: string | null;
  /** When they said they come, "HH:MM", and what they asked for (spec 05 BK-12). */
  expectedAt: string | null;
  asksFor: string[];
  notes: string[];
}

export async function stayCard(
  ctx: ActorCtx,
  propertyId: string,
  bookingRoomId: string,
): Promise<StayCard> {
  const c = await container();
  const [room] = await rawRows<
    Pick<
      StayCard,
      | "bookingId"
      | "from"
      | "to"
      | "state"
      | "roomTypeTitle"
      | "unitId"
      | "unitName"
      | "locked"
      | "rooms"
      | "threadId"
      | "expectedAt"
    > & {
      timezone: string;
      units: StayCard["units"] | null;
      notes: string[] | null;
    }
  >(
    ctx.tx,
    sql`select b.id as "bookingId", br.checkin_date::text as "from", br.checkout_date::text as "to", coalesce(ss.state, 'expected') as state, ${ARRIVAL_HOUR} as "expectedAt",
        rt.title as "roomTypeTitle", br.assigned_unit_id as "unitId", u.name as "unitName", br.room_locked as locked, p.timezone,
        (select count(*)::int from booking_room o where o.booking_id = b.id) as rooms,
        (select t.id from message_thread t where t.booking_id = b.id order by t.created_at limit 1) as "threadId",
        (select json_agg(json_build_object('id', x.id, 'name', x.name)) from unit x where x.room_type_id = br.room_type_id and x.archived_at is null) as units,
        (select json_agg(n.body order by n.pinned desc, n.created_at desc) from note n where n.subject_type = 'booking' and n.subject_id = b.id) as notes
      from booking_room br join booking b on b.id = br.booking_id join property p on p.id = b.property_id
      left join room_type rt on rt.id = br.room_type_id left join unit u on u.id = br.assigned_unit_id left join stay_state ss on ss.booking_room_id = br.id
      where br.id = ${bookingRoomId} and b.property_id = ${propertyId}`,
  );
  if (!room) throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  const { timezone, units, notes, ...rest } = room;
  const reservations = new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto);
  const { rows } = await reservations.list(
    { bookingId: room.bookingId, limit: 1 },
    c.clock.today(timezone).toString(),
  );
  const b = rows[0]!;
  const wishes = (await reservations.wishesOf([room.bookingId])).get(room.bookingId);
  return {
    ...rest,
    bookingRoomId,
    propertyId,
    propertyTitle: b.propertyTitle,
    guest: b.guestFullName,
    otaName: b.otaName,
    code: b.otaReservationCode,
    direct: soldHere(b.otaName),
    adults: b.adults,
    children: b.children,
    currency: b.currency,
    totalMinor: b.stayTotalMinor,
    balance: bookingBalance({ ...b, totalMinor: b.totalAmountMinor }),
    units: (units ?? []).sort((x, y) => x.name.localeCompare(y.name, "en", { numeric: true })),
    asksFor: Object.values(wishes ?? {}).flat(),
    notes: (notes ?? []).slice(0, 3),
  };
}
