import { sql } from "drizzle-orm";
import type { RoomBlock, RoomMove, RoomPlan, RoomStay, RoomUnit } from "@pms/core";
import { rawRows, type Tx } from "../tenant.js";

export interface PlannedStay extends RoomStay {
  /** For the messages: "Room 3 is taken by Ana Silva". */
  guest: string;
}
export interface PlannedUnit extends RoomUnit {
  name: string;
  attributes: Record<string, unknown>;
}
export interface PropertyRoomPlan extends RoomPlan {
  stays: PlannedStay[];
  units: PlannedUnit[];
  blocks: RoomBlock[];
}

/** Which stay sleeps in which room (spec 08 §8.4, 06 CAL-12). */
export class DrizzleRoomsRepository {
  constructor(private readonly tx: Tx) {}

  /**
   * Two people dragging bookings in the same house take turns: without this, both could be told
   * room 3 is free. Held until the transaction ends; it does not block reads or new bookings.
   */
  async lockProperty(propertyId: string): Promise<void> {
    await this.tx.execute(sql`select 1 from property where id = ${propertyId} for no key update`);
  }

  /** Every room of a property with the stays and blocks that touch the nights from `from` to `to`. */
  async plan(propertyId: string, from: string, to: string): Promise<PropertyRoomPlan> {
    const units = await rawRows<PlannedUnit>(
      this.tx,
      sql`select id, room_type_id as "roomTypeId", name, status, attributes from unit where property_id = ${propertyId} and archived_at is null`,
    );
    const stays = await rawRows<PlannedStay>(
      this.tx,
      sql`select br.id as "bookingRoomId", b.id as "bookingId", br.room_type_id as "roomTypeId", br.assigned_unit_id as "unitId",
          br.checkin_date::text as "from", br.checkout_date::text as "to", coalesce(ss.state, 'expected') as state, br.room_locked as locked,
          trim(coalesce(br.guest_names->0->>'name', '') || ' ' || coalesce(br.guest_names->0->>'surname', '')) as guest
        from booking_room br join booking b on b.id = br.booking_id left join stay_state ss on ss.booking_room_id = br.id
        where b.property_id = ${propertyId} and b.status <> 'cancelled' and br.checkout_date > ${from} and br.checkin_date < ${to}
        order by br.checkin_date, br.id`,
    );
    const blocks = await rawRows<RoomBlock>(
      this.tx,
      sql`select unit_id as "unitId", date_from::text as "from", date_to::text as "to" from unit_block
        where property_id = ${propertyId} and cancelled_at is null and date_to > ${from} and date_from < ${to}`,
    );
    return {
      units: units.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })),
      stays,
      blocks,
    };
  }

  /** The nights a set of stays covers, and the property they are in; null when they are not one property's. */
  async span(
    propertyId: string,
    bookingRoomIds: readonly string[],
  ): Promise<{ from: string; to: string } | null> {
    if (bookingRoomIds.length === 0) return null;
    const [r] = await rawRows<{ from: string | null; to: string | null; n: number }>(
      this.tx,
      sql`select min(br.checkin_date)::text as "from", max(br.checkout_date)::text as "to", count(*)::int as n
        from booking_room br join booking b on b.id = br.booking_id
        where b.property_id = ${propertyId} and br.id in (${sql.join(
          bookingRoomIds.map((id) => sql`${id}`),
          sql`, `,
        )})`,
    );
    return r?.from && r.to && r.n === new Set(bookingRoomIds).size
      ? { from: r.from, to: r.to }
      : null;
  }

  /** Write the moves in one statement. The caller has checked them against `plan`. */
  async place(moves: readonly RoomMove[]): Promise<void> {
    if (moves.length === 0) return;
    await this.tx.execute(sql`
      update booking_room br set assigned_unit_id = x.unit
      from jsonb_to_recordset(${JSON.stringify(
        moves.map((m) => ({ id: m.bookingRoomId, unit: m.unitId })),
      )}::jsonb) as x(id uuid, unit uuid)
      where br.id = x.id`);
  }

  async setLocked(bookingRoomId: string, propertyId: string, locked: boolean): Promise<boolean> {
    const r = await this.tx.execute(sql`
      update booking_room br set room_locked = ${locked} from booking b
      where br.id = ${bookingRoomId} and b.id = br.booking_id and b.property_id = ${propertyId}
        and (br.assigned_unit_id is not null or not ${locked}::boolean)`);
    return Number((r as { rowCount?: number }).rowCount ?? 0) > 0;
  }
}
