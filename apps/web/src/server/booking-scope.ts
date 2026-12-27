import { rawRows, sql } from "@pms/db";
import { HttpProblem } from "./errors";
import type { ActorCtx } from "./with-permission";

/** Property scope comes from the form (no database round trip before the transaction); the handler verifies the booking belongs to it. */
export const bookingScope = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: String(fd.get("propertyId")) }),
};

/** The same for a form about one booking, which the audit log then names. */
export const aboutBooking = {
  ...bookingScope,
  subject: (fd: FormData) => ({ kind: "booking", id: String(fd.get("bookingId")) }),
};

export async function assertBookingInProperty(ctx: ActorCtx, fd: FormData): Promise<string> {
  const bookingId = String(fd.get("bookingId"));
  const [b] = await rawRows<{ property_id: string }>(
    ctx.tx,
    sql`select property_id from booking where id = ${bookingId}`,
  );
  if (!b || b.property_id !== String(fd.get("propertyId")))
    throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  return bookingId;
}

export async function bookingCurrency(ctx: ActorCtx, bookingId: string): Promise<string> {
  const [b] = await rawRows<{ currency: string }>(
    ctx.tx,
    sql`select currency from booking where id = ${bookingId}`,
  );
  return b?.currency ?? "EUR";
}
