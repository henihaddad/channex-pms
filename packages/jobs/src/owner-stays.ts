import { Id, LocalDate } from "@pms/core";
import { DrizzleOperationsRepository, rawRows, sql, type OwnerHome, type Tx } from "@pms/db";
import { fullNights, recomputeAvailability } from "./availability.js";

export interface OwnerStayAsk {
  ownerId: string;
  /** One of the owner's own homes, as `DrizzleOwnerHomesRepository.homes` gives it. */
  home: Pick<OwnerHome, "propertyId" | "roomTypeId" | "unitId">;
  from: string;
  /** The day after the last night. */
  to: string;
  note: string;
  by: string;
  nowMs: number;
}

/**
 * Nights an owner keeps for themselves (spec 17 PORT-3): closed in their own home, and gone from every
 * channel in the same transaction. Answers "taken" when a guest, a repair or the rest of the house has
 * one of the nights; then nothing is written.
 */
export async function bookOwnerStay(
  tx: Tx,
  orgId: string,
  q: OwnerStayAsk,
): Promise<{ id: string } | "taken"> {
  const { propertyId, roomTypeId, unitId } = q.home;
  const lastNight = LocalDate.parse(q.to).plusDays(-1).toString();
  const nowIso = new Date(q.nowMs).toISOString();
  const full = await fullNights(tx, roomTypeId, { from: q.from, to: lastNight, nowIso });
  if (full.size > 0) return "taken";
  if (unitId) {
    // another room of the kind may be free on those nights while this one is not
    const [here] = await rawRows<{ n: number }>(
      tx,
      sql`select (select count(*) from booking_room br join booking b on b.id = br.booking_id
              where br.assigned_unit_id = ${unitId} and b.status <> 'cancelled'
                and br.checkin_date < ${q.to} and br.checkout_date > ${q.from})::int
            + (select count(*) from unit_block k where k.unit_id = ${unitId} and k.cancelled_at is null
                and k.date_from < ${q.to} and k.date_to > ${q.from})::int as n`,
    );
    if ((here?.n ?? 0) > 0) return "taken";
  }
  const id = Id.next();
  const written = await tx
    .transaction(async (sp) => {
      await new DrizzleOperationsRepository(sp, orgId).insertBlock({
        id,
        propertyId,
        roomTypeId,
        unitId,
        dateFrom: q.from,
        dateTo: q.to,
        reason: "owner_stay",
        reducesAvailability: true,
        note: q.note,
        ownerId: q.ownerId,
        createdBy: q.by,
      });
      const r = await recomputeAvailability(
        sp,
        orgId,
        propertyId,
        roomTypeId,
        q.from,
        lastNight,
        q.nowMs,
        "owner_stay",
      );
      // somebody booked while the owner was choosing
      if (r.overbookedHere > 0) throw new Taken();
      return true;
    })
    .catch((e: unknown) => {
      if (e instanceof Taken) return false;
      throw e;
    });
  return written ? { id } : "taken";
}

class Taken extends Error {}

/**
 * An owner gives nights of their own back: all of them, or what is left when they have already arrived.
 * Only their own stays, and never a night that has gone by: it stays on their statement.
 */
export async function giveOwnerStayBack(
  tx: Tx,
  orgId: string,
  q: { ownerId: string; id: string; propertyId: string; today: string; nowMs: number },
): Promise<{ from: string; to: string } | null> {
  const [b] = await rawRows<{ roomTypeId: string; from: string; to: string }>(
    tx,
    sql`select room_type_id as "roomTypeId", date_from::text as "from", date_to::text as "to" from unit_block
        where id = ${q.id} and property_id = ${q.propertyId} and owner_id = ${q.ownerId} and reason = 'owner_stay'
          and cancelled_at is null and date_to > ${q.today} for update`,
  );
  if (!b) return null;
  const from = b.from < q.today ? q.today : b.from;
  if (b.from < q.today)
    await tx.execute(sql`update unit_block set date_to = ${q.today} where id = ${q.id}`);
  else await new DrizzleOperationsRepository(tx, orgId).cancelBlock(q.id);
  await recomputeAvailability(
    tx,
    orgId,
    q.propertyId,
    b.roomTypeId,
    from,
    LocalDate.parse(b.to).plusDays(-1).toString(),
    q.nowMs,
    "owner_stay",
  );
  return { from, to: b.to };
}
