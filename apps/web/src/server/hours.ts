import { Id } from "@pms/core";
import { DrizzleOperationsRepository, enqueueOutbox, rawRows, sql } from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { replanProperty } from "./rooms";

export interface AgreedHours {
  /** "HH:MM", `null` for the house time, left out for no change. */
  checkIn?: string | null | undefined;
  checkOut?: string | null | undefined;
}

/**
 * Agree an hour with one guest (spec 09 §9.2a): the cleaning plan, the door code, the guest page and
 * the messages follow. Returns what was agreed before, which is also how the change is undone.
 */
export async function agreeHours(
  ctx: ActorCtx,
  propertyId: string,
  bookingId: string,
  hours: AgreedHours,
): Promise<{ checkIn: string | null; checkOut: string | null }> {
  const [b] = await rawRows<{ id: string }>(
    ctx.tx,
    sql`select id from booking where id = ${bookingId} and property_id = ${propertyId} and status <> 'cancelled'`,
  );
  if (!b) throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const was = await ops.setAgreedTimes(bookingId, hours);
  await replanProperty(ctx, propertyId);
  const c = await container();
  await enqueueOutbox(ctx.tx, {
    type: "booking.times_agreed",
    orgId: ctx.orgId as Id,
    aggregate: { kind: "booking", id: bookingId as Id },
    payload: { propertyId, bookingId },
    occurredAt: c.clock.now().toString(),
    dedupeKey: `booking.times_agreed:${Id.next()}`,
  });
  return was;
}
