import { ingestProperty, LocalDate, type DomainEvent, type Id } from "@pms/core";
import { asSystem, BookingRepositoryPerCall, rawRows, sql, withoutTenant } from "@pms/db";
import { FakeProvider } from "@pms/connectivity";
import { deriveAvailability, followStayMoney, replanOperations } from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { container, opsDeps } from "@/server/container";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { testHooksEnabled } from "@/server/test-hooks";

/**
 * PMS_TEST_HOOKS=1 only: a guest books on a channel, also nights that are taken, which is how two
 * sales that crossed look to us (spec 05 BK-9). Read, placed and followed up by the code that does
 * it for a real one, in this listing's organization only.
 */
export const POST = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const c = await container();
  const body = (await req.json()) as {
    propertyId: string;
    arrival: string;
    departure: string;
    channel?: string;
    guest?: { name: string; surname: string };
    /** How many rooms alike, one by default. */
    rooms?: number;
    /** Whether the channel or the host takes the money; the host by default. */
    collects?: "property" | "ota";
  };
  const [p] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string; room_type_id: string; rate_plan_id: string }>(
      tx,
      sql`select p.org_id, rt.id as room_type_id, rp.id as rate_plan_id
          from property p join room_type rt on rt.property_id = p.id
          join rate_plan rp on rp.room_type_id = rt.id and rp.archived_at is null
          where p.id = ${body.propertyId} order by rt.created_at, rp.created_at limit 1`,
    ),
  );
  if (!p) throw notFound();
  const log = c.log.child({ hook: "booking" });
  const days: Record<string, number> = {};
  for (let d = LocalDate.parse(body.arrival); d.toString() < body.departure; d = d.plusDays(1))
    days[d.toString()] = 14_500;
  // a channel of its own: real time, and revision numbers nobody used yet
  const channel = new FakeProvider({ seed: 1, rules: [] }, Date.now() % 1_000_000_000);
  channel.nowSource = () => new Date().toISOString();
  const revision = channel.emitBooking({
    propertyId: body.propertyId,
    roomTypeId: p.room_type_id,
    ratePlanId: p.rate_plan_id,
    arrivalDate: body.arrival,
    departureDate: body.departure,
    days,
    otaName: body.channel ?? "Booking.com",
    ...(body.rooms ? { rooms: body.rooms } : {}),
    ...(body.collects ? { paymentCollect: body.collects } : {}),
    ...(body.guest ? { guest: body.guest } : {}),
  });
  await ingestProperty(
    {
      provider: channel,
      repo: new BookingRepositoryPerCall(c.db.db, p.org_id, c.crypto),
      clock: c.clock,
      orgId: p.org_id as Id,
      log,
    },
    body.propertyId as Id,
    { dedupeKey: `test:${revision.revisionId}`, requestId: "test" },
  );
  const [event] = await asSystem(c.db.db, p.org_id, (tx) =>
    rawRows<{ booking_id: string; type: string; payload: unknown; dedupe_key: string }>(
      tx,
      sql`select b.id as booking_id, e.type, e.payload, e.dedupe_key
          from booking b join outbox_event e on e.org_id = b.org_id
            and e.type = 'booking.revision_applied' and e.payload->>'bookingId' = b.id::text
          where b.channex_booking_id = ${revision.bookingId} order by e.occurred_at desc limit 1`,
    ),
  );
  if (!event) throw new Error("The booking was not applied");
  const applied = {
    type: event.type,
    orgId: p.org_id as Id,
    payload: event.payload,
    dedupeKey: event.dedupe_key,
  } as DomainEvent;
  await deriveAvailability(c.db.db, applied, log, c.clock.now().epochMilliseconds);
  await replanOperations(await opsDeps(log), applied);
  await followStayMoney(await engineDeps(), applied);
  return Response.json({ bookingId: event.booking_id }, { status: 201 });
});
