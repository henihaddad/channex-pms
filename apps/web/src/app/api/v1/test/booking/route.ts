import {
  ingestProperty,
  LocalDate,
  type BookingRevisionPayload,
  type DomainEvent,
  type Id,
} from "@pms/core";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzlePropertyRepository,
  rawRows,
  sql,
  withoutTenant,
} from "@pms/db";
import { withIdMap } from "@pms/connectivity";
import { deriveAvailability, followStayMoney, replanOperations } from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { container, opsDeps } from "@/server/container";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { testHooksEnabled } from "@/server/test-hooks";

interface Asked {
  propertyId: string;
  /** Without dates nobody books: only what the channel has said since is read. */
  arrival?: string;
  departure?: string;
  channel?: string;
  /** Who books, and how the channel says to reach them. */
  guest?: BookingRevisionPayload["customer"];
  /** How many rooms alike, one by default. */
  rooms?: number;
  /** Whether the channel or the host takes the money; the host by default. */
  collects?: "property" | "ota";
  /** The last four digits of the card the guest gave the channel for the host to charge. */
  card?: string;
}

/**
 * PMS_TEST_HOOKS=1 only: a guest books on a channel, also nights that are taken, which is how two
 * sales that crossed look to us (spec 05 BK-9). Read, placed and followed up by the code that does
 * it for a real one, in this listing's organization only.
 */
export const POST = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const c = await container();
  if (!c.fake) throw notFound();
  const body = (await req.json()) as Asked;
  const [p] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string; remote: string | null; room_type_id: string; rate_plan_id: string }>(
      tx,
      sql`select p.org_id, p.channex_property_id as remote, rt.id as room_type_id, rp.id as rate_plan_id
          from property p join room_type rt on rt.property_id = p.id
          join rate_plan rp on rp.room_type_id = rt.id and rp.archived_at is null
          where p.id = ${body.propertyId} order by rt.created_at, rp.created_at limit 1`,
    ),
  );
  if (!p) throw notFound();
  const log = c.log.child({ hook: "booking" });
  // the channel the app itself talks to: it knows the booking when we say something about it
  c.fake.nowSource = () => new Date().toISOString();
  const ids = await asSystem(c.db.db, p.org_id, (tx) =>
    new DrizzlePropertyRepository(tx, p.org_id).idMap(body.propertyId),
  );
  const there = (kind: "roomTypes" | "ratePlans", id: string): string =>
    ids[kind].find((x) => x.local === id)?.remote ?? id;
  const booked = body.arrival
    ? c.fake.emitBooking({
        propertyId: ids.property.remote,
        roomTypeId: there("roomTypes", p.room_type_id),
        ratePlanId: there("ratePlans", p.rate_plan_id),
        arrivalDate: body.arrival,
        departureDate: body.departure!,
        days: Object.fromEntries(nightsOf(body.arrival, body.departure!).map((d) => [d, 14_500])),
        otaName: body.channel ?? "Booking.com",
        ...(body.rooms ? { rooms: body.rooms } : {}),
        ...(body.collects ? { paymentCollect: body.collects } : {}),
        ...(body.guest ? { guest: body.guest } : {}),
        ...(body.card ? { guarantee: cardEnding(body.card) } : {}),
      })
    : null;
  await ingestProperty(
    {
      // a sample portfolio is on no channel: its listing is booked under the ids it has here
      provider: p.remote ? withIdMap(c.fake, ids) : c.fake,
      repo: new BookingRepositoryPerCall(c.db.db, p.org_id, c.crypto),
      clock: c.clock,
      orgId: p.org_id as Id,
      log,
    },
    body.propertyId as Id,
    { dedupeKey: `test:${String(Date.now())}`, requestId: "test" },
  );
  // whoever follows a booking follows these now, not when the worker finds them
  const news = await asSystem(c.db.db, p.org_id, (tx) =>
    rawRows<{ type: string; payload: unknown; dedupe_key: string }>(
      tx,
      sql`select e.type, e.payload, e.dedupe_key from outbox_event e join booking b on b.id::text = e.payload->>'bookingId'
          where e.org_id = ${p.org_id} and e.type = 'booking.revision_applied' and b.property_id = ${body.propertyId}
            and not exists (select 1 from processed_event d where d.dedupe_key = e.dedupe_key and d.consumer = 'availability.derive')
          order by e.occurred_at`,
    ),
  );
  for (const { type, payload, dedupe_key: dedupeKey } of news) {
    const event = { type, orgId: p.org_id as Id, payload, dedupeKey } as DomainEvent;
    await deriveAvailability(c.db.db, event, log, c.clock.now().epochMilliseconds);
    await replanOperations(await opsDeps(log), event);
    await followStayMoney(await engineDeps(), event);
  }
  const [b] = await asSystem(c.db.db, p.org_id, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select id from booking where channex_booking_id = ${booked?.bookingId ?? null}`,
    ),
  );
  if (booked && !b) throw new Error("The booking was not applied");
  return Response.json({ bookingId: b?.id ?? null, news: news.length }, { status: 201 });
});

function nightsOf(arrival: string, departure: string): string[] {
  const nights: string[] = [];
  for (let d = LocalDate.parse(arrival); d.toString() < departure; d = d.plusDays(1))
    nights.push(d.toString());
  return nights;
}

const cardEnding = (last4: string) => ({
  cardType: "VI",
  maskedNumber: `**** ${last4}`,
  expiry: "10/2030",
  isVirtual: false,
});
