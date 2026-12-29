import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkRoomMoves,
  createProperty,
  diffProjection,
  FakeClock,
  Id,
  projectRevision,
  type BookingRevisionPayload,
  type Crypto,
  type Id as IdT,
} from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { sql } from "drizzle-orm";
import { DrizzleBookingRepository } from "./bookings.js";
import { DrizzleOperationsRepository } from "./operations.js";
import { DrizzlePropertyRepository } from "./properties.js";
import { DrizzleReservationRepository } from "./reservations.js";
import { DrizzleRoomsRepository } from "./rooms.js";

/** Which room a stay sleeps in, and what a later change of the booking does to it (CAL-12, RES-4). */
let handle: DbHandle;
const ORG = Id.next();
const actor = { type: "user" as const, id: Id.next() };
const clock = new FakeClock("2026-09-01T12:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(handle.db, { orgId: ORG, actor }, fn);
let propertyId: IdT;
let roomTypeId: IdT;
let ratePlanId: IdT;
let units: IdT[] = [];

const nights = (from: string, to: string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (let d = new Date(from); d.toISOString().slice(0, 10) < to; d.setUTCDate(d.getUTCDate() + 1))
    out[d.toISOString().slice(0, 10)] = 9000;
  return out;
};
let seq = 0;
async function book(
  code: string,
  rooms: Array<[from: string, to: string]>,
  status: BookingRevisionPayload["status"] = "new",
): Promise<void> {
  seq++;
  const all = rooms.flat().sort();
  const rev: BookingRevisionPayload = {
    revisionId: Id.next(),
    bookingId: code,
    systemId: `sys-${String(seq).padStart(3, "0")}`,
    propertyId,
    status,
    arrivalDate: all[0]!,
    departureDate: all.at(-1)!,
    currency: "EUR",
    amount: 9000,
    otaName: "Airbnb",
    otaReservationCode: code,
    insertedAt: `2026-09-01T10:${String(seq).padStart(2, "0")}:00Z`,
    rooms: rooms.map(([from, to]) => ({
      roomTypeId,
      ratePlanId,
      checkinDate: from,
      checkoutDate: to,
      days: status === "cancelled" ? {} : nights(from, to),
      occupancy: { adults: 2, children: 0, infants: 0 },
      guests: [{ name: code, surname: "Guest" }],
    })),
    customer: { name: code, surname: "Guest" },
    services: [],
    taxes: [],
    raw: {},
  };
  await run(async (tx) => {
    const repo = new DrizzleBookingRepository(tx, ORG, crypto);
    const prev = await repo.loadProjection(code);
    const next = projectRevision(rev, prev?.bookingId ?? Id.next(), prev);
    await repo.applyRevision({
      revision: rev,
      projection: next,
      diff: diffProjection(prev, next),
      events: [],
      now: clock.now().toString(),
    });
  });
}
interface RoomRow {
  id: string;
  unit: string | null;
  locked: boolean;
  state: string | null;
  from: string;
  to: string;
}
const roomsOf = (code: string): Promise<RoomRow[]> =>
  run((tx) =>
    rawRows<RoomRow>(
      tx,
      sql`select br.id, br.assigned_unit_id as unit, br.room_locked as locked, ss.state, br.checkin_date::text as "from", br.checkout_date::text as "to"
        from booking_room br join booking b on b.id = br.booking_id left join stay_state ss on ss.booking_room_id = br.id
        where b.channex_booking_id = ${code} order by br.checkin_date, br.created_at, br.id`,
    ),
  );
const give = async (code: string, unit: number, lock = false): Promise<string> => {
  const [r] = await roomsOf(code);
  await run(async (tx) => {
    const rooms = new DrizzleRoomsRepository(tx);
    await rooms.place([{ bookingRoomId: r!.id, unitId: units[unit]! }]);
    if (lock) expect(await rooms.setLocked(r!.id, propertyId, true)).toBe(true);
  });
  return r!.id;
};

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(s.organization)
      .values({ id: ORG, name: "Org", slug: "org-rooms", country: "PT", defaultCurrency: "EUR" }),
  );
  const made = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 90,
        webhookCredentials: async () => ({ token: "t-rooms", secretSealed: "s:x" }),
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
  propertyId = made.value.property.id;
  roomTypeId = made.value.roomTypes[0]!.id;
  ratePlanId = made.value.ratePlans[0]!.id;
  units = made.value.units.map((u) => u.id);
  expect(units).toHaveLength(3);
});
afterAll(() => handle.close());

describe("a changed booking keeps its room", () => {
  it("keeps the room, the lock and the check-in when the guest adds a night", async () => {
    await book("stay-1", [["2026-10-04", "2026-10-07"]]);
    const id = await give("stay-1", 0, true);
    await run((tx) =>
      new DrizzleReservationRepository(tx, ORG, crypto).setStayState(id, "checked_in", actor.id),
    );
    await book("stay-1", [["2026-10-04", "2026-10-08"]], "modified");
    expect(await roomsOf("stay-1")).toEqual([
      {
        id,
        unit: units[0],
        locked: true,
        state: "checked_in",
        from: "2026-10-04",
        to: "2026-10-08",
      },
    ]);
  });

  it("waits for a room again when the new dates run into the next guest of the same room", async () => {
    await book("stay-2", [["2026-10-12", "2026-10-14"]]);
    await book("stay-3", [["2026-10-14", "2026-10-16"]]);
    const id = await give("stay-2", 1, true);
    await give("stay-3", 1);
    await book("stay-2", [["2026-10-12", "2026-10-15"]], "modified");
    expect(await roomsOf("stay-2")).toEqual([
      { id, unit: null, locked: false, state: null, from: "2026-10-12", to: "2026-10-15" },
    ]);
    // the guest who did not change anything keeps the room
    expect((await roomsOf("stay-3"))[0]!.unit).toBe(units[1]);
  });

  it("never takes the room from a guest who is already in it", async () => {
    await book("stay-4", [["2026-10-20", "2026-10-22"]]);
    await book("stay-5", [["2026-10-22", "2026-10-24"]]);
    const id = await give("stay-4", 2);
    await give("stay-5", 2);
    await run((tx) =>
      new DrizzleReservationRepository(tx, ORG, crypto).setStayState(id, "checked_in", actor.id),
    );
    await book("stay-4", [["2026-10-20", "2026-10-23"]], "modified");
    expect((await roomsOf("stay-4"))[0]).toMatchObject({ unit: units[2], state: "checked_in" });
  });

  it("frees a room that is blocked on a night the change adds", async () => {
    await book("stay-6", [["2026-11-02", "2026-11-04"]]);
    await give("stay-6", 0);
    await run((tx) =>
      new DrizzleOperationsRepository(tx, ORG).insertBlock({
        id: Id.next(),
        propertyId,
        roomTypeId,
        unitId: units[0]!,
        dateFrom: "2026-11-04",
        dateTo: "2026-11-06",
        reason: "maintenance",
        reducesAvailability: true,
        createdBy: actor.id,
      }),
    );
    await book("stay-6", [["2026-11-02", "2026-11-05"]], "modified");
    expect((await roomsOf("stay-6"))[0]!.unit).toBeNull();
  });

  it("matches rooms by their dates when a booking of two rooms loses one", async () => {
    await book("stay-7", [
      ["2026-11-10", "2026-11-12"],
      ["2026-11-11", "2026-11-13"],
    ]);
    const [a, b] = await roomsOf("stay-7");
    await run((tx) =>
      new DrizzleRoomsRepository(tx).place([
        { bookingRoomId: a!.id, unitId: units[0]! },
        { bookingRoomId: b!.id, unitId: units[1]! },
      ]),
    );
    await book("stay-7", [["2026-11-11", "2026-11-13"]], "modified");
    expect(await roomsOf("stay-7")).toMatchObject([{ id: b!.id, unit: units[1] }]);
  });

  it("keeps the rows of a cancelled booking and gives its room back", async () => {
    await book("stay-8", [["2026-11-20", "2026-11-22"]]);
    await give("stay-8", 0);
    await book("stay-8", [["2026-11-20", "2026-11-22"]], "cancelled");
    const plan = await run((tx) =>
      new DrizzleRoomsRepository(tx).plan(propertyId, "2026-11-20", "2026-11-22"),
    );
    expect(plan.stays).toEqual([]);
    expect(await roomsOf("stay-8")).toHaveLength(1);
  });
});

describe("the room plan", () => {
  it("lists the rooms in counting order with the stays and blocks of the nights asked for", async () => {
    const plan = await run((tx) =>
      new DrizzleRoomsRepository(tx).plan(propertyId, "2026-10-12", "2026-10-16"),
    );
    expect(plan.units.map((u) => u.id)).toEqual(units);
    expect(plan.stays.map((x) => [x.guest, x.unitId])).toEqual([
      ["stay-2 Guest", null],
      ["stay-3 Guest", units[1]],
    ]);
    // the check the console runs before it writes: room 2 is taken from the 14th
    const waiting = plan.stays[0]!;
    expect(
      checkRoomMoves([{ bookingRoomId: waiting.bookingRoomId, unitId: units[1]! }], plan),
    ).toMatchObject([{ kind: "taken", from: "2026-10-14" }]);
    expect(
      checkRoomMoves([{ bookingRoomId: waiting.bookingRoomId, unitId: units[0]! }], plan),
    ).toEqual([]);
  });

  it("knows the nights a set of stays covers, and refuses one from another property", async () => {
    const [a] = await roomsOf("stay-2");
    const [b] = await roomsOf("stay-3");
    await run(async (tx) => {
      const rooms = new DrizzleRoomsRepository(tx);
      expect(await rooms.span(propertyId, [a!.id, b!.id])).toEqual({
        from: "2026-10-12",
        to: "2026-10-16",
      });
      expect(await rooms.span(Id.next(), [a!.id])).toBeNull();
      expect(await rooms.span(propertyId, [a!.id, Id.next()])).toBeNull();
    });
  });

  it("does not lock a stay that has no room", async () => {
    const [waiting] = await roomsOf("stay-2");
    await run(async (tx) => {
      const rooms = new DrizzleRoomsRepository(tx);
      expect(await rooms.setLocked(waiting!.id, propertyId, true)).toBe(false);
      expect(await rooms.setLocked(waiting!.id, propertyId, false)).toBe(true);
    });
  });
});
