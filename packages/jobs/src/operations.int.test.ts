import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  Id,
  ingestProperty,
  type Crypto,
  type DomainEvent,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleAccessRepository,
  DrizzleBillingRepository,
  DrizzleOperationsRepository,
  DrizzlePropertyRepository,
  DrizzleRoomsRepository,
  drainOutbox,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type WayToSave,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { planAccess } from "./access.js";
import {
  escalateTurnovers,
  purgeCardMetadata,
  followRoomChange,
  replanOperations,
  runDailyCloses,
} from "./operations.js";

/**
 * M3 exit (spec 15): a simulated week with FakeClock: arrivals, departures, a
 * same-day changeover, a modification, a cancellation. Tasks regenerate, the
 * door code follows the revision, escalation fires, daily close posts once.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-10-01T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 11, rules: [] });
/** A new code for each guest, put on the door in the lock's app; or whatever else is said. */
const wayIn = (o: Partial<WayToSave> = {}): WayToSave => ({
  unitId: null,
  way: "per_guest",
  opens: "door",
  code: null,
  digits: 6,
  setter: "office",
  notes: {},
  mainLocale: "en",
  staffNote: null,
  ...o,
});
const getIn = (place: string, ...ways: WayToSave[]) =>
  asSystem(handle.db, ORG, (tx) =>
    new DrizzleAccessRepository(tx, ORG, crypto).saveWays(place, ways, clock.now().toString()),
  );
/** How often the people in charge were to be told of something (spec 09 §9.11). */
const looksAsked = async (): Promise<number> => {
  const [r] = await withoutTenant(handle.db, (tx) =>
    rawRows<{ n: number }>(
      tx,
      sql`select count(*)::int as n from outbox_event where type = 'notify.look'`,
    ),
  );
  return r!.n;
};
const deps = {
  provider: fake,
  clock,
  crypto,
  log,
};
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;
let unitId: string;

async function ingestAndReplan(): Promise<void> {
  const repo = new BookingRepositoryPerCall(handle.db, ORG, crypto);
  await ingestProperty({ provider: fake, repo, clock, orgId: ORG, log }, propertyId, {
    dedupeKey: `t:${String(clock.now().epochMilliseconds)}`,
    requestId: "t",
  });
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(
      tx,
      {
        publish: async (e) => {
          events.push(e);
        },
      },
      100,
    ),
  );
  for (const e of events)
    if (e.type === "booking.revision_applied")
      await replanOperations({ db: handle.db, ...deps }, e);
}
const tasks = () =>
  asSystem(handle.db, ORG, (tx) =>
    rawRows<{
      date: string;
      type: string;
      state: string;
      is_same_day: boolean;
      assignee_id: string | null;
    }>(
      tx,
      sql`select date::text, type, state, is_same_day, assignee_id from turnover_task where property_id = ${propertyId} order by date, type`,
    ),
  );

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-ops", country: "PT", defaultCurrency: "EUR" }),
  );
  const created = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 60,
          webhookCredentials: async () => ({ token: "tok-ops", secretSealed: "s:x" }),
        },
        {
          title: "Bairro Alto Flat",
          kind: "single_unit",
          currency: "EUR",
          timezone: "Europe/Lisbon",
        },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  unitId = created.value.units[0]!.id;
  await asSystem(handle.db, ORG, (tx) => tx.update(schema.property).set({ state: "live" }));
});
afterAll(() => handle.close());

describe("a simulated week of operations", () => {
  const codesOf = (arrival: string) =>
    asSystem(handle.db, ORG, (tx) =>
      rawRows<{ code: string; madeBy: string; from: string; to: string; why: string | null }>(
        tx,
        sql`select substr(value_enc, 3) as code, made_by as "madeBy", to_char(valid_from at time zone 'UTC', 'MM-DD HH24:MI') as from,
              to_char(valid_to at time zone 'UTC', 'MM-DD HH24:MI') as to, revoke_reason as why
            from access_credential where booking_id = (select id from booking where arrival_date = ${arrival}::date order by created_at limit 1) order by issued_at, id`,
      ),
    );

  it("Monday: two OTA bookings arrive; a departure task and a same-day changeover are planned; each guest gets a code", async () => {
    await getIn(propertyId, wayIn());
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-10-03",
      departureDate: "2026-10-06",
      days: { "2026-10-03": 12000, "2026-10-04": 12000, "2026-10-05": 12000 },
    });
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-10-06",
      departureDate: "2026-10-08",
      days: { "2026-10-06": 11000, "2026-10-07": 11000 },
    });
    await ingestAndReplan();
    expect((await tasks()).map((t) => [t.date, t.type, t.is_same_day])).toEqual([
      ["2026-10-06", "changeover", true],
      ["2026-10-08", "departure", false],
    ]);
    const [first] = await codesOf("2026-10-03");
    expect(first).toMatchObject({ madeBy: "guest", from: "10-03 13:00", to: "10-06 11:00" });
    expect(first?.code).toMatch(/^[1-9]{6}$/);
    const [second] = await codesOf("2026-10-06");
    expect(second?.code).toMatch(/^[1-9]{6}$/);
    expect(second?.code).not.toBe(first?.code);
  });

  it("Tuesday: the first guest extends by a day; tasks re-plan, the assignee is told, and the code they know opens a day longer (RES-4, INV-14)", async () => {
    const known = await codesOf("2026-10-03");
    const t = await tasks();
    const [changeover] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select id from turnover_task where property_id = ${propertyId} and type = 'changeover'`,
      ),
    );
    const cleaner = Id.next();
    await withoutTenant(handle.db, (tx) =>
      tx.insert(schema.user).values({
        id: cleaner,
        email: "c@example.com",
        name: "Cleo",
        passwordHash: "x",
        locale: "en",
      }),
    );
    await asSystem(handle.db, ORG, (tx) =>
      new DrizzleOperationsRepository(tx, ORG).assign(changeover!.id, cleaner, null),
    );
    expect(t).toHaveLength(2);
    clock.advance({ hours: 24 });
    const first = fake.ledger.emitted[0]!;
    fake.modifyBooking(first.bookingId, {
      departureDate: "2026-10-07",
      days: { ...first.rooms[0]!.days, "2026-10-06": 12000 },
    });
    await ingestAndReplan();
    const after = await tasks();
    // the 10-06 changeover is gone; 10-07 is now the departure of guest 1 while guest 2 is in house on another... single unit: overlap means guest 2's stay is squeezed; planner keeps what the stays say
    expect(after.find((x) => x.date === "2026-10-06" && x.type === "changeover")?.state).toBe(
      "cancelled",
    );
    expect(after.some((x) => x.date === "2026-10-07" && x.state !== "cancelled")).toBe(true);
    expect(await codesOf("2026-10-03")).toEqual([{ ...known[0], to: "10-07 11:00" }]);
  });

  it("Wednesday: the second guest cancels; their tasks cancel and their code stops counting", async () => {
    clock.advance({ hours: 24 });
    const second = fake.ledger.emitted[1]!;
    fake.cancelBooking(second.bookingId);
    await ingestAndReplan();
    const after = await tasks();
    expect(after.filter((x) => x.state !== "cancelled").map((x) => [x.date, x.type])).toEqual([
      ["2026-10-07", "departure"],
    ]);
    expect((await codesOf("2026-10-06")).map((c) => c.why)).toEqual(["cancelled"]);
  });

  it("Thursday: an unassigned same-day changeover escalates as its window approaches (OPS-4)", async () => {
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-10-07",
      departureDate: "2026-10-09",
      days: { "2026-10-07": 9000, "2026-10-08": 9000 },
      told: { arrivalHour: "15:30", wishes: ["Two single beds"] },
    });
    await ingestAndReplan();
    const open = (await tasks()).filter((x) => x.state !== "cancelled");
    expect(open.map((x) => [x.date, x.type, x.is_same_day])).toEqual([
      ["2026-10-07", "changeover", true],
      ["2026-10-09", "departure", false],
    ]);
    const before = await looksAsked();
    clock.set("2026-10-07T08:00:00Z"); // 10:00 Lisbon, window ends 14:30 → 5.5 h left → coordinator
    expect(await escalateTurnovers({ db: handle.db, ...deps })).toEqual({ escalated: 1 });
    expect(await looksAsked()).toBe(before + 1);
    expect(await escalateTurnovers({ db: handle.db, ...deps })).toEqual({ escalated: 0 });
    clock.set("2026-10-07T11:00:00Z"); // 2.5 h left → property manager
    expect(await escalateTurnovers({ db: handle.db, ...deps })).toEqual({ escalated: 1 });
    const [task] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ level: string }>(
        tx,
        sql`select escalated_level as level from turnover_task where date = '2026-10-07' and is_same_day and state = 'planned'`,
      ),
    );
    expect(task!.level).toBe("property_manager");
    expect(await looksAsked()).toBe(before + 2);
  });

  it("the cleaner reads when the next guest comes and what the team told them, nothing else (OPS-19)", async () => {
    const ops = <T>(fn: (repo: DrizzleOperationsRepository) => Promise<T>) =>
      asSystem(handle.db, ORG, (tx) => fn(new DrizzleOperationsRepository(tx, ORG)));
    const stays = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; day: string }>(
        tx,
        sql`select id, arrival_date::text as day from booking where status <> 'cancelled'`,
      ),
    );
    const [last, next] = ["2026-10-03", "2026-10-07"].map(
      (day) => stays.find((s) => s.day === day)!.id,
    ) as [string, string];
    const note = (subjectId: string, body: string, more: { readers?: "cleaners" } = {}) =>
      ops((r) =>
        r.addNote({ subjectType: "booking", subjectId, body, authorId: Id.next(), ...more }),
      );
    await note(next, "Two single beds", { readers: "cleaners" });
    await note(last, "They broke a glass in the kitchen", { readers: "cleaners" });
    await note(next, "Friends of the owner");
    const changeover = async () =>
      (await ops((r) => r.tasksOn("2026-10-07"))).find((t) => t.state !== "cancelled")!;
    const seen = await changeover();
    expect(seen.expectedAt).toBe("15:30");
    // what the next guests need comes first
    expect(seen.told.map((n) => [n.about, n.body])).toEqual([
      ["next", "Two single beds"],
      ["last", "They broke a glass in the kitchen"],
    ]);
    expect(seen.nextArrival).toBe("2026-10-07");
    // the day the next guests leave, only what is about them
    const leavingOn = async (day: string) =>
      (await ops((r) => r.tasksOn(day))).find((t) => t.state !== "cancelled");
    const leaving = await leavingOn("2026-10-09");
    expect(leaving).toMatchObject({ expectedAt: null, nextArrival: null });
    expect(leaving!.told.map((n) => [n.about, n.body])).toEqual([["last", "Two single beds"]]);

    // somebody books for later: this clean can wait until then, and the coordinates are the listing's
    const later = fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-10-12",
      departureDate: "2026-10-13",
      days: { "2026-10-12": 9000 },
    });
    await ingestAndReplan();
    await asSystem(handle.db, ORG, (tx) =>
      tx.insert(schema.bookingEngineSettings).values({
        propertyId,
        orgId: ORG,
        lat: "38.7118",
        lng: "-9.1430",
      }),
    );
    expect(await leavingOn("2026-10-09")).toMatchObject({
      type: "departure",
      nextArrival: "2026-10-12",
      lat: "38.7118",
      lng: "-9.1430",
    });
    expect((await changeover()).nextArrival).toBe("2026-10-07");
    fake.cancelBooking(later.bookingId);
    await ingestAndReplan();
    expect((await leavingOn("2026-10-09"))?.nextArrival).toBeNull();

    // taken back: gone from the cleaner's day as well, and only once
    const [beds] = seen.told.filter((n) => n.about === "next");
    const other = Id.next();
    expect(await ops((r) => r.removeNote("booking", last, beds!.id))).toBeNull();
    expect(await ops((r) => r.removeNote("booking", next, other))).toBeNull();
    const taken = await ops((r) => r.removeNote("booking", next, beds!.id));
    expect(taken).toMatchObject({ id: beds!.id, body: "Two single beds", visibility: "cleaners" });
    expect(await ops((r) => r.removeNote("booking", next, beds!.id))).toBeNull();
    expect((await changeover()).told.map((n) => n.about)).toEqual(["last"]);
    // undone, twice in a row: the same note once, by whoever wrote it and from when they did
    for (const _ of [1, 2]) await ops((r) => r.putNoteBack(taken!));
    expect((await changeover()).told).toEqual(seen.told);
    expect(await ops((r) => r.removeNote("booking", next, beds!.id))).toEqual(taken);
    expect((await ops((r) => r.notesFor("booking", next))).map((n) => [n.body, n.readers])).toEqual(
      [["Friends of the owner", "staff"]],
    );
  });

  it("Friday: the cleaner completes the changeover with photos; the unit flips to clean and daily close posts each night once", async () => {
    const [task] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select id from turnover_task where property_id = ${propertyId} and date = '2026-10-07' and state <> 'cancelled'`,
      ),
    );
    await asSystem(handle.db, ORG, async (tx) => {
      const ops = new DrizzleOperationsRepository(tx, ORG);
      await ops.assign(
        task!.id,
        (await rawRows<{ id: string }>(tx, sql`select id from "user" limit 1`))[0]!.id,
        null,
      );
      await ops.setState(task!.id, "accepted");
      await ops.setState(task!.id, "on_site");
      await ops.setState(task!.id, "done", {
        photos: [{ ref: "photo-1", takenAt: clock.now().toString() }],
        durationActualMinutes: 95,
      });
      await ops.setUnitStatus(unitId, "clean");
    });
    clock.set("2026-10-08T05:00:00Z");
    expect(await runDailyCloses({ db: handle.db, clock, log })).toEqual({ closed: 1 });
    const lines = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from folio_line where kind = 'room' and date = '2026-10-07'`,
      ),
    );
    expect(lines[0]?.n).toBe(1);
    expect(await runDailyCloses({ db: handle.db, clock, log })).toEqual({ closed: 0 });
    const f = await asSystem(handle.db, ORG, async (tx) => {
      const [b] = await rawRows<{ id: string }>(
        tx,
        sql`select id from booking where arrival_date = '2026-10-07'`,
      );
      return new DrizzleBillingRepository(tx, ORG).foliosForBooking(b!.id);
    });
    expect(f[0]?.lines.map((l) => l.amountMinor)).toEqual([9000]);
    expect(await purgeCardMetadata({ db: handle.db, clock, log }, 30)).toEqual({ purged: 0 });
  });
});

describe("the door code follows the room (CAL-12, INV-14)", () => {
  let hotel: { id: string; units: string[]; roomTypeId: string; ratePlanId: string };
  let bookingId: string;
  let bookingRoomId: string;
  let n = 0;
  const codes = () =>
    asSystem(handle.db, ORG, (tx) =>
      rawRows<{ unit: string; reason: string | null; code: string }>(
        tx,
        sql`select unit_id as unit, revoke_reason as reason, substr(value_enc, 3) as code from access_credential where booking_id = ${bookingId} order by issued_at, id`,
      ),
    );
  const moved = async (from: string | null, to: string | null, key = String(++n)) => {
    await asSystem(handle.db, ORG, (tx) =>
      new DrizzleRoomsRepository(tx).place([{ bookingRoomId, unitId: to }]),
    );
    const ev: DomainEvent = {
      id: Id.next(),
      type: "booking.room_changed",
      orgId: ORG,
      aggregate: { kind: "property", id: hotel.id as Id },
      payload: { propertyId: hotel.id, changes: [{ bookingId, from, to }] },
      occurredAt: clock.now().toString(),
      dedupeKey: `room:${key}`,
    };
    return followRoomChange({ db: handle.db, ...deps }, ev);
  };

  beforeAll(async () => {
    const made = await withTenant(
      handle.db,
      { orgId: ORG, actor: { type: "system", id: "t" } },
      (tx) =>
        createProperty(
          {
            repo: new DrizzlePropertyRepository(tx, ORG),
            clock,
            orgId: ORG,
            horizonDays: 60,
            webhookCredentials: async () => ({ token: "tok-hotel", secretSealed: "s:x" }),
          },
          {
            title: "Casa do Largo",
            kind: "multi_unit",
            currency: "EUR",
            timezone: "Europe/Lisbon",
            roomTypes: [{ title: "Double", countOfRooms: 3, occAdults: 2, occChildren: 0 }],
          },
        ),
    );
    if (!made.ok) throw made.error;
    hotel = {
      id: made.value.property.id,
      units: made.value.units.map((u) => u.id),
      roomTypeId: made.value.roomTypes[0]!.id,
      ratePlanId: made.value.ratePlans[0]!.id,
    };
    fake.emitBooking({
      propertyId: hotel.id,
      roomTypeId: hotel.roomTypeId,
      ratePlanId: hotel.ratePlanId,
      arrivalDate: "2026-10-20",
      departureDate: "2026-10-22",
      days: { "2026-10-20": 9000, "2026-10-21": 9000 },
    });
    const repo = new BookingRepositoryPerCall(handle.db, ORG, crypto);
    await ingestProperty({ provider: fake, repo, clock, orgId: ORG, log }, hotel.id, {
      dedupeKey: "hotel:1",
      requestId: "t",
    });
    const [r] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; booking: string }>(
        tx,
        sql`select br.id, b.id as booking from booking_room br join booking b on b.id = br.booking_id where b.property_id = ${hotel.id}`,
      ),
    );
    bookingId = r!.booking;
    bookingRoomId = r!.id;
  });

  const none = { issued: 0, moved: 0, revoked: 0 };

  it("does nothing where nobody has said how guests get in", async () => {
    expect(await moved(null, hotel.units[0]!)).toEqual(none);
    expect(await codes()).toEqual([]);
  });

  it("takes the old room's code back and gives the new room's, once", async () => {
    const [a, b, c] = hotel.units as [string, string, string];
    // the street door has a lock of its own, each room a code everybody gets
    await getIn(
      hotel.id,
      wayIn({ way: "met" }),
      wayIn({ unitId: a, way: "fixed", code: "1101" }),
      wayIn({ unitId: b, way: "fixed", code: "2202" }),
      wayIn({ unitId: c, way: "fixed", code: "3303" }),
    );
    await asSystem(handle.db, ORG, (tx) => planAccess(deps, tx, ORG, { propertyId: hotel.id }));
    expect(await codes()).toEqual([{ unit: a, reason: null, code: "1101" }]);
    expect(await moved(a, c, "same")).toEqual({ issued: 1, moved: 0, revoked: 1 });
    // the queue delivers twice: the second time changes nothing
    expect(await moved(a, c, "same")).toEqual(none);
    expect(await codes()).toEqual([
      { unit: a, reason: "room_changed", code: "1101" },
      { unit: c, reason: null, code: "3303" },
    ]);
  });

  it("leaves no working code while the stay waits for a room, and gives the next room's with it", async () => {
    expect(await moved(hotel.units[2]!, null)).toEqual({ issued: 0, moved: 0, revoked: 1 });
    expect((await codes()).every((c) => c.reason !== null)).toBe(true);
    expect(await moved(null, hotel.units[1]!)).toEqual({ issued: 1, moved: 0, revoked: 0 });
    expect((await codes()).at(-1)).toEqual({ unit: hotel.units[1], reason: null, code: "2202" });
  });
});
