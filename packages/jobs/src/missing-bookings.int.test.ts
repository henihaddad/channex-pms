import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { createProperty, FakeClock, Id, type Crypto, type PropertyInput } from "@pms/core";
import { FakeProvider, withIdMap, type FaultPlan } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { MemoryCircuitBreaker, TokenBucket } from "@pms/sync";
import { createLogger } from "@pms/runtime";
import { listingsToCompare } from "./missing-bookings.js";
import { runProvisioning } from "./provisioning.js";
import { processAriPush } from "./worker/ari-push.js";
import { processBookings } from "./worker/booking-process.js";
import { memoryLease } from "./worker/lease.js";

const actor = { type: "system" as const, id: "t" };
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-09-01T12:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const [ANA, BEN] = [Id.next(), Id.next()];
let handle: DbHandle;
let fake: FakeProvider;

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    for (const [id, name] of [
      [ANA, "ana"],
      [BEN, "ben"],
    ] as const)
      await tx
        .insert(schema.organization)
        .values({ id, name, slug: `missing-${name}`, country: "PT", defaultCurrency: "EUR" });
  });
});
afterAll(() => handle.close());
/** Another seed counts its revisions in another million: here they all land in one database. */
let seed = 0;
const provider = (...rules: FaultPlan["rules"]) => new FakeProvider({ seed: (seed += 1), rules });
beforeEach(() => {
  fake = provider();
});

const LOFT: PropertyInput = {
  title: "Loft",
  kind: "single_unit",
  currency: "EUR",
  timezone: "Europe/Lisbon",
};
async function listing(orgId: Id, input = LOFT) {
  const created = await withTenant(handle.db, { orgId, actor }, (tx) =>
    createProperty(
      {
        ...{ repo: new DrizzlePropertyRepository(tx, orgId), clock, orgId, horizonDays: 60 },
        webhookCredentials: async () => ({
          token: crypto.randomToken(8),
          secretSealed: "s:secret",
        }),
      },
      input,
    ),
  );
  if (!created.ok) throw created.error;
  return { orgId, propertyId: created.value.property.id };
}
type Listing = Awaited<ReturnType<typeof listing>>;

const setUp = (at: Listing) =>
  runProvisioning(
    { db: handle.db, provider: fake, clock, crypto, log, callbackBase: "https://pms.example" },
    at,
  );
const idMap = (at: Listing) =>
  asSystem(handle.db, at.orgId, (tx) =>
    new DrizzlePropertyRepository(tx, at.orgId).idMap(at.propertyId),
  );
/** What the worker does with a listing's reservations; `reason` as its job says it. */
const take = async (at: Listing, reason: "poll" | "compare" = "poll") =>
  processBookings(
    { db: handle.db, provider: withIdMap(fake, await idMap(at)), crypto, clock, log },
    { ...at, reason },
    Id.next(),
  );

const NIGHTS = {
  arrivalDate: "2026-09-10",
  departureDate: "2026-09-12",
  days: { "2026-09-10": 10_000, "2026-09-11": 10_000 },
};
/** Somebody books on a channel. */
async function book(at: Listing, over: Partial<Parameters<FakeProvider["emitBooking"]>[0]> = {}) {
  const ids = await idMap(at);
  return fake.emitBooking({
    propertyId: ids.property.remote,
    roomTypeId: ids.roomTypes[0]!.remote,
    ratePlanId: ids.ratePlans[0]!.remote,
    ...NIGHTS,
    ...over,
  });
}
const bookings = (at: Listing) =>
  rawRows<{ code: string; state: string; made: string; unacked: number }>(
    handle.db,
    sql`select b.ota_reservation_code as code, b.mapping_state as state, b.created_at::text as made,
          (select count(*)::int from booking_revision r where r.booking_id = b.id and r.acked_at is null) as unacked
        from booking b where b.property_id = ${at.propertyId} order by b.arrival_date, b.id`,
  );
const alerts = async (at: Listing) =>
  (
    await asSystem(handle.db, at.orgId, (tx) =>
      new DrizzleAnalyticsRepository(tx, at.orgId).alerts(null),
    )
  ).filter((a) => a.propertyId === at.propertyId);

/** Whether the hourly round looks at this listing. */
const compared = async (at: Listing) =>
  (await listingsToCompare(handle.db, false)).some((l) => l.propertyId === at.propertyId);

describe("one listing, one property at the provider (PROV-3)", () => {
  it("listings of the same name get their own, in one organization as in two", async () => {
    const all = [await listing(ANA), await listing(ANA), await listing(BEN)];
    for (const at of all) expect((await setUp(at)).step).toBe("live");
    const maps = await Promise.all(all.map(idMap));
    expect(new Set(maps.map((m) => m.property.remote)).size).toBe(3);
    expect(new Set(maps.map((m) => m.roomTypes[0]!.remote)).size).toBe(3);

    // so a booking for one of them is nobody else's
    const rev = await book(all[2]!);
    for (const at of all) await take(at);
    expect(await Promise.all(all.map(bookings))).toEqual([
      [],
      [],
      [expect.objectContaining({ code: rev.otaReservationCode, state: "mapped", unacked: 0 })],
    ]);
  });

  it("takes up what it asked for when the answer got lost, never another one of that name", async () => {
    const [theirs, mine] = [await listing(ANA), await listing(BEN)];
    // theirs stopped half way, so there is an empty one of that name already
    fake = provider({ op: "ensureRoomType", times: 1, fault: "5xx" });
    await expect(setUp(theirs)).rejects.toThrow();
    fake.plan.rules.push({ op: "ensureProperty", times: 1, fault: "lost_answer" });
    await expect(setUp(mine)).rejects.toThrow("the answer got lost");
    expect((await setUp(mine)).step).toBe("live");

    const half = (await idMap(theirs)).property.remote;
    expect((await idMap(mine)).property.remote).not.toBe(half);
    // and mine was made once: the only empty one left is theirs, which goes on where it stopped
    const empty: string[] = [];
    await fake.ensureProperty(
      { ...LOFT, isFree: async (id) => empty.push(id) < 0 },
      { dedupeKey: "look", requestId: "look" },
    );
    expect(empty).toEqual([half]);
    expect((await setUp(theirs)).step).toBe("live");
    expect((await idMap(theirs)).property.remote).toBe(half);
  });

  it("the database refuses a second listing on one property, whoever it belongs to", async () => {
    const [a, b] = [await listing(ANA), await listing(BEN)];
    await setUp(a);
    const { property } = await idMap(a);
    await expect(
      asSystem(handle.db, BEN, (tx) =>
        new DrizzlePropertyRepository(tx, BEN).setRemoteIds({
          propertyId: { local: b.propertyId, remote: property.remote },
        }),
      ),
    ).rejects.toThrow();
  });
});

describe("a reservation that cannot be taken in (BK-10)", () => {
  it("one on a room and a rate made on the provider's screen arrives and asks for a room", async () => {
    const at = await listing(ANA);
    await setUp(at);
    await book(at, { roomTypeId: "made-there", ratePlanId: "made-there-too" });
    const next = { arrivalDate: "2026-09-14", departureDate: "2026-09-15" };
    await book(at, { ...next, days: { "2026-09-14": 9_000 } });
    await take(at);
    expect(await bookings(at)).toMatchObject([
      { state: "unmapped_room", unacked: 0 },
      { state: "mapped", unacked: 0 },
    ]);
  });

  it("tells the host at once, once, and says so no more when it is in", async () => {
    const at = await listing(ANA);
    await setUp(at);
    const gone = fake.emitUnreadable((await idMap(at)).property.remote, {
      ...{ revisionId: "odd-1", bookingId: "odd", status: "new", reason: "no currency" },
      ...{ otaName: "Booking.com", otaReservationCode: "4021337" },
      ...{ arrivalDate: "2026-09-20", departureDate: "2026-09-22" },
    });
    await book(at);
    await take(at);
    await take(at);
    expect(await bookings(at)).toHaveLength(1);
    const [alert, ...more] = await alerts(at);
    expect(more).toEqual([]);
    expect(alert).toMatchObject({
      type: "booking_not_taken",
      severity: "critical",
      state: "open",
      link: `/calendar?propertyId=${at.propertyId}&from=2026-09-20`,
      params: {
        ...{ place: "Loft", what: "new", channel: "Booking.com", code: "4021337" },
        ...{ arrival: "2026-09-20", departure: "2026-09-22" },
      },
    });
    // every hour until it is over: the feed alone would not say when somebody else takes it
    expect(await compared(at)).toBe(true);
    // the guest cancels, and that cannot be read either: nobody has to keep the nights closed
    const alsoGone = fake.emitUnreadable((await idMap(at)).property.remote, {
      ...{ revisionId: "odd-2", bookingId: "odd", status: "cancelled", reason: "no currency" },
      ...{ arrivalDate: "2026-09-20", departureDate: "2026-09-22" },
    });
    await take(at);
    expect(await alerts(at)).toMatchObject([
      { id: alert!.id, state: "open", params: { what: "cancelled" } },
    ]);
    gone();
    alsoGone();
    await book(at, { arrivalDate: "2026-09-20", departureDate: "2026-09-22", days: {} });
    await take(at);
    expect((await alerts(at)).map((a) => a.state)).toEqual(["resolved"]);
    expect(await compared(at)).toBe(false);
  });

  it("one the database refuses does not stop the next one", async () => {
    const at = await listing(ANA);
    await setUp(at);
    const bad = await book(at, { arrivalDate: "2026-09-31", departureDate: "2026-10-02" });
    await book(at);
    await take(at);
    expect(await bookings(at)).toHaveLength(1);
    // it stays in the feed, for the day we can read it
    expect(fake.unackedRevisionIds()).toEqual([bad.revisionId]);
    expect(await alerts(at)).toMatchObject([{ type: "booking_not_taken", state: "open" }]);
  });
});

describe("a reservation another program took first (BK-11)", () => {
  it("is found by comparing, with the day it was made, and the host learns why", async () => {
    const at = await listing(ANA);
    await setUp(at);
    const rev = await book(at);
    fake.acknowledgeElsewhere(rev);
    await take(at);
    expect(await bookings(at)).toEqual([]);

    await take(at, "compare");
    expect(await bookings(at)).toMatchObject([
      { code: rev.otaReservationCode, state: "mapped", unacked: 0 },
    ]);
    const { made } = (await bookings(at))[0]!;
    expect(new Date(made).toISOString()).toBe(new Date(rev.insertedAt).toISOString());
    // the calendar follows as it does for any reservation
    const events = await rawRows<{ n: number }>(
      handle.db,
      sql`select count(*)::int as n from outbox_event where type = 'booking.revision_applied' and payload->>'revisionId' = ${rev.revisionId}`,
    );
    expect(events[0]!.n).toBe(1);
    expect(await alerts(at)).toMatchObject([
      { type: "bookings_taken_elsewhere", state: "open", params: { count: 1, last: "2026-09-01" } },
    ]);
    // from now on it is compared every hour
    expect(await compared(at)).toBe(true);

    // a second one adds up; a week without one and it is over
    const again = { arrivalDate: "2026-09-14", departureDate: "2026-09-15" };
    clock.advance({ hours: 24 });
    fake.acknowledgeElsewhere(await book(at, { ...again, days: { "2026-09-14": 9_000 } }));
    await take(at, "compare");
    expect(await alerts(at)).toMatchObject([
      { state: "open", params: { place: "Loft", count: 2, last: "2026-09-02" } },
    ]);
    clock.advance({ hours: 7 * 24 });
    await take(at, "compare");
    expect((await alerts(at)).map((a) => a.state)).toEqual(["open"]);
    clock.advance({ hours: 24 });
    await take(at, "compare");
    expect((await alerts(at)).map((a) => a.state)).toEqual(["resolved"]);
  });

  it("raises nothing when the feed simply had not been read yet", async () => {
    const at = await listing(BEN);
    await setUp(at);
    await book(at);
    await take(at, "compare");
    expect(await bookings(at)).toHaveLength(1);
    expect(await alerts(at)).toEqual([]);
    expect(fake.unackedRevisionIds()).toEqual([]);
  });

  it("compares every listing at night, and in between those that were moved here lately", async () => {
    const [moved, plain, draft] = [await listing(BEN), await listing(BEN), await listing(BEN)];
    await setUp(moved);
    await setUp(plain);
    const at = async (days: number) =>
      handle.db.execute(
        sql`update property set moved_here_at = now() - ${days} * interval '1 day' where id = ${moved.propertyId}`,
      );
    const mine = async (all: boolean) =>
      (await listingsToCompare(handle.db, all)).filter((l) =>
        [moved, plain, draft].some((x) => x.propertyId === l.propertyId),
      );
    await at(6);
    expect(await mine(false)).toEqual([moved]);
    await at(8);
    expect(await mine(false)).toEqual([]);
    expect((await mine(true)).map((l) => l.propertyId).sort()).toEqual(
      [moved.propertyId, plain.propertyId].sort(),
    );
  });
});

describe("a listing that is still being set up", () => {
  it("sends no price or availability: everything goes out when setup says so (spec 05 §5.3)", async () => {
    const at = await listing(ANA);
    const push = () =>
      processAriPush(
        {
          ...{ db: handle.db, provider: fake, clock, log },
          limiter: new TokenBucket(clock, { baseRatePerSecond: 1000, burst: 1000 }),
          breaker: new MemoryCircuitBreaker(clock),
          lease: memoryLease(),
          verifySampleRate: 0,
        },
        at,
        { id: Id.next(), delay: async () => {} },
      );
    const sent = () => fake.ledger.calls.filter((c) => c.op.startsWith("push")).length;
    await push();
    expect(sent()).toBe(0);
    await setUp(at);
    await push();
    expect(sent()).toBeGreaterThan(0);
  });
});
