import { byText, type BookingRevisionPayload } from "@pms/core";
import { withIdMap } from "@pms/connectivity";
import { asSystem, DrizzlePropertyRepository, rawRows, sql } from "@pms/db";
import { processBookings } from "@pms/jobs";
import { container } from "@/server/container";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { testHooksEnabled } from "@/server/test-hooks";

/**
 * PMS_TEST_HOOKS=1 only: a guest books on a channel, and the booking arrives here the way every
 * other does. With a card when the channel passes one on for the property to charge.
 */
export const POST = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const c = await container();
  if (!c.fake) throw notFound();
  const body = (await req.json()) as {
    orgId: string;
    propertyId: string;
    guest: string;
    /** How the channel says to reach them, and where they are from. */
    reach?: Pick<BookingRevisionPayload["customer"], "email" | "phone" | "country">;
    /** The nights and what each costs, minor units. */
    nights: Record<string, number>;
    channel?: "BookingCom" | "AirBNB" | "Expedia";
    /** Who takes the guest's money (default: the property). */
    collect?: "property" | "ota";
    card?: boolean;
  };
  const [at] = await asSystem(c.db.db, body.orgId, (tx) =>
    rawRows<{ property: string; room: string; plan: string }>(
      tx,
      sql`select p.channex_property_id as property, rt.channex_room_type_id as room,
                 rp.channex_rate_plan_id as plan
          from property p
          join room_type rt on rt.property_id = p.id
          join rate_plan rp on rp.room_type_id = rt.id
          where p.id = ${body.propertyId} order by rt.id, rp.id limit 1`,
    ),
  );
  const dates = Object.keys(body.nights).sort(byText);
  if (!at?.property || dates.length === 0) throw notFound();
  const last = new Date(`${dates.at(-1)!}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() + 1);
  const [name = "Guest", ...surname] = body.guest.split(" ");
  c.fake.nowSource = () => new Date().toISOString();
  const emitted = c.fake.emitBooking({
    propertyId: at.property,
    roomTypeId: at.room,
    ratePlanId: at.plan,
    arrivalDate: dates[0]!,
    departureDate: last.toISOString().slice(0, 10),
    days: body.nights,
    otaName: body.channel ?? "BookingCom",
    paymentCollect: body.collect ?? "property",
    customer: {
      name,
      surname: surname.join(" "),
      ...(body.reach ?? { email: "guest@example.com" }),
    },
    ...(body.card
      ? {
          guarantee: { cardType: "VI", maskedNumber: "411111******1111", expiry: "12/2030" },
        }
      : {}),
  });
  const idMap = await asSystem(c.db.db, body.orgId, (tx) =>
    new DrizzlePropertyRepository(tx, body.orgId).idMap(body.propertyId),
  );
  await processBookings(
    {
      db: c.db.db,
      clock: c.clock,
      crypto: c.crypto,
      log: c.log,
      provider: withIdMap(c.provider, idMap),
    },
    { orgId: body.orgId, propertyId: body.propertyId, reason: "webhook" },
    `test:${emitted.revisionId}`,
  );
  const [made] = await asSystem(c.db.db, body.orgId, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select id from booking where channex_booking_id = ${emitted.bookingId}`,
    ),
  );
  return Response.json({ bookingId: made?.id ?? null }, { status: 201 });
});
