import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  credentialWindow,
  diffProjection,
  FakeClock,
  Id,
  LocalDate,
  projectRevision,
  type Crypto,
  type Id as IdT,
} from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import { sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import {
  doorCodes,
  DrizzleAccessRepository,
  wayInNote,
  wayShown,
  type NewCode,
  type WayToSave,
} from "./access.js";
import { DrizzleBookingRepository } from "./bookings.js";
import { DrizzleOperationsRepository } from "./operations.js";
import { DrizzlePropertyRepository } from "./properties.js";

/**
 * How guests get in, as it is kept (spec 08 §8.4a): the ways into places and rooms, the codes of
 * each stay, and what the doors know of them. Which stay gets which code is decided by the planner
 * (packages/jobs/src/access.int.test.ts).
 */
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
const access = <T>(fn: (r: DrizzleAccessRepository) => Promise<T>) =>
  run((tx) => fn(new DrizzleAccessRepository(tx, ORG, crypto)));

interface Place {
  id: IdT;
  units: IdT[];
  roomTypeId: IdT;
  ratePlanId: IdT;
}
let flat: Place;
let hotel: Place;
let n = 0;

/** A booking as the channel says it now; answers our own id of it. */
async function stay(
  place: Place,
  key: string,
  from: string,
  to: string,
  more: { status?: "new" | "modified" | "cancelled"; name?: string } = {},
): Promise<string> {
  n += 1;
  const nights = LocalDate.parse(from).daysUntil(LocalDate.parse(to));
  const days = Object.fromEntries(
    Array.from({ length: nights }, (_, i) => [LocalDate.parse(from).plusDays(i).toString(), 10000]),
  );
  const who = { name: more.name ?? "Ana", surname: "Silva" };
  const id = await run(async (tx) => {
    const repo = new DrizzleBookingRepository(tx, ORG, crypto);
    const prev = await repo.loadProjection(key);
    const revision = {
      revisionId: Id.next(),
      bookingId: key,
      systemId: `sys-${String(n)}`,
      propertyId: place.id,
      status: more.status ?? "new",
      arrivalDate: from,
      departureDate: to,
      currency: "EUR",
      amount: 10000 * nights,
      otaName: "BookingCom",
      otaReservationCode: key,
      insertedAt: clock.now().toString(),
      rooms: [
        {
          roomTypeId: place.roomTypeId,
          ratePlanId: place.ratePlanId,
          checkinDate: from,
          checkoutDate: to,
          days,
          occupancy: { adults: 2, children: 0, infants: 0 },
          guests: [who],
        },
      ],
      customer: { ...who, email: `${key}@example.com` },
      services: [],
      taxes: [],
      raw: {},
    };
    const projection = projectRevision(revision, prev?.bookingId ?? Id.next(), prev);
    await repo.applyRevision({
      revision,
      projection,
      diff: diffProjection(prev, projection),
      events: [],
      now: clock.now().toString(),
    });
    return projection.bookingId;
  });
  await run((tx) =>
    new DrizzleOperationsRepository(tx, ORG).replan(place.id, "2026-09-01", "2026-12-31"),
  );
  return id;
}
/** The guest sleeps in this room. */
const inRoom = (bookingId: string, unitId: string | null) =>
  run((tx) =>
    tx.execute(
      sql`update booking_room set assigned_unit_id = ${unitId} where booking_id = ${bookingId}`,
    ),
  );

const way = (o: Partial<WayToSave> = {}): WayToSave => ({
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
const getIn = (place: Place, ways: readonly WayToSave[], at = "2026-09-01T10:00:00Z") =>
  access((r) => r.saveWays(place.id, ways, at));

/** A code of a stay, as the planner would give it. */
const give = async (bookingId: string, more: Partial<NewCode> & { code: string }) => {
  const [b] = await access((r) => r.stays({ bookingIds: [bookingId] }, "2026-09-01T00:00:00Z"));
  const window =
    more.window ?? b!.rooms.find((x) => x.unitId === (more.unitId ?? null))?.window ?? b!.window;
  const [id] = await access((r) =>
    r.issue(
      [
        {
          propertyId: b!.propertyId,
          bookingId,
          unitId: null,
          opens: "door",
          madeBy: "guest",
          set: false,
          hours: false,
          issuedBy: "test",
          ...more,
          window,
        },
      ],
      "2026-09-02T09:00:00Z",
    ),
  );
  return id!;
};

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(s.organization)
      .values({ id: ORG, name: "Org", slug: "org-access", country: "PT", defaultCurrency: "EUR" });
    await tx
      .insert(s.user)
      .values({ id: actor.id, email: "ops@access.example", name: "Ops", locale: "en" });
  });
  const place = async (
    title: string,
    kind:
      | { kind: "single_unit" }
      | {
          kind: "multi_unit";
          roomTypes: Array<{
            title: string;
            countOfRooms: number;
            occAdults: number;
            occChildren: number;
          }>;
        },
  ): Promise<Place> => {
    const made = await run((tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 90,
          webhookCredentials: async () => ({ token: `acc-${title}`, secretSealed: "s:x" }),
        },
        { title, currency: "EUR", timezone: "Europe/Lisbon", ...kind },
      ),
    );
    if (!made.ok) throw made.error;
    return {
      id: made.value.property.id,
      units: made.value.units.map((u) => u.id),
      roomTypeId: made.value.roomTypes[0]!.id,
      ratePlanId: made.value.ratePlans[0]!.id,
    };
  };
  flat = await place("Alfama Loft", { kind: "single_unit" });
  hotel = await place("Casa do Largo", {
    kind: "multi_unit",
    roomTypes: [{ title: "Double", countOfRooms: 3, occAdults: 2, occChildren: 0 }],
  });
}, 60_000);
afterAll(() => handle.close());

describe("the ways in, as a host keeps them", () => {
  it("are asked for place by place, with the rooms of those that let rooms", async () => {
    const all = await access((r) => r.places());
    expect(all.map((p) => [p.title, p.rooms.length])).toEqual([
      ["Alfama Loft", 0],
      ["Casa do Largo", 3],
    ]);
    expect(all[1]!.rooms.map((r) => r.unitId).sort()).toEqual([...hotel.units].sort());
    await run((tx) =>
      tx.execute(
        sql`update property set address = '{"city": "Lisbon"}'::jsonb, settings = jsonb_set(settings, '{content}', '{"photos": ["/a.jpg", "/b.jpg"]}'::jsonb) where id = ${flat.id}`,
      ),
    );
    expect(await access((r) => r.places(flat.id))).toEqual([
      {
        id: flat.id,
        title: "Alfama Loft",
        city: "Lisbon",
        timezone: "Europe/Lisbon",
        photoUrl: "/a.jpg",
        rooms: [],
      },
    ]);
    // a room or a place that is let no more is not asked about
    await run((tx) =>
      tx.execute(sql`update unit set archived_at = now() where id = ${hotel.units[2]!}`),
    );
    expect((await access((r) => r.places(hotel.id)))[0]!.rooms).toHaveLength(2);
    await run((tx) =>
      tx.execute(sql`update unit set archived_at = null where id = ${hotel.units[2]!}`),
    );
    await run((tx) =>
      tx.execute(sql`update property set archived_at = now() where id = ${flat.id}`),
    );
    expect((await access((r) => r.places())).map((p) => p.id)).toEqual([hotel.id]);
    await run((tx) =>
      tx.execute(sql`update property set archived_at = null where id = ${flat.id}`),
    );
  });

  it("cover the code, keep it when it is not typed again, and know since when it has been the code", async () => {
    await getIn(flat, [
      way({ way: "fixed", code: "C 4711", notes: { en: "Turn right." }, staffNote: "Meter: 88" }),
    ]);
    const [first] = await access((r) => r.ways([flat.id]));
    expect(first).toMatchObject({
      propertyId: flat.id,
      unitId: null,
      way: "fixed",
      codeMasked: "•••••1",
      notes: { en: "Turn right." },
      staffNote: "Meter: 88",
      since: "2026-09-01T10:00:00.000Z",
    });
    expect(JSON.stringify(first)).not.toMatch(/C 4711|"4711"/);
    // another note: the same row, the same code, the same day
    await getIn(flat, [way({ way: "fixed", notes: { en: "Turn left." } })], "2026-09-05T10:00:00Z");
    const [again] = await access((r) => r.ways([flat.id]));
    expect(again).toMatchObject({ id: first!.id, since: first!.since, staffNote: null });
    expect(await access((r) => r.codeOfWay(first!.id))).toEqual({
      code: "C 4711",
      propertyId: flat.id,
    });
    await getIn(flat, [way({ way: "fixed", code: "C 2580" })], "2026-09-06T10:00:00Z");
    expect((await access((r) => r.ways([flat.id])))[0]!.since).toBe("2026-09-06T10:00:00.000Z");
    await getIn(flat, [way()], "2026-09-07T10:00:00Z");
    expect(await access((r) => r.codeOfWay(first!.id))).toBeNull();
    await expect(getIn(flat, [way({ way: "fixed" })])).rejects.toThrow(/missing/);
    expect(await access((r) => r.saidSince([flat.id, hotel.id]))).toHaveProperty("size", 1);
  });

  it("let a room have a code of its own on top of the place's, and lose it again", async () => {
    const [a, b] = hotel.units as [IdT, IdT];
    await getIn(hotel, [
      way({ way: "met", notes: { en: "Rui waits at the desk." } }),
      way({ unitId: b, digits: 4 }),
      way({ unitId: a, way: "fixed", code: "1101" }),
    ]);
    const rooms = await access((r) => r.ways([hotel.id]));
    // the place first, then the rooms by their names
    expect(rooms.map((w) => [w.unitId, w.way])).toEqual([
      [null, "met"],
      [a, "fixed"],
      [b, "per_guest"],
    ]);
    await getIn(hotel, [way({ way: "met" }), way({ unitId: a, way: "fixed" })]);
    const left = await access((r) => r.ways([hotel.id]));
    expect(left.map((w) => w.id)).toEqual([rooms[0]!.id, rooms[1]!.id]);
    // a room nobody lets any more takes its code with it
    await run((tx) => tx.execute(sql`update unit set archived_at = now() where id = ${a}`));
    expect(await access((r) => r.openWays(hotel.id))).toHaveLength(1);
    await run((tx) => tx.execute(sql`update unit set archived_at = null where id = ${a}`));
    expect(await access((r) => r.openWays(hotel.id))).toMatchObject([
      { unitId: null, code: null },
      { unitId: a, code: "1101" },
    ]);
  });
});

describe("the stays that have to be let in", () => {
  it("open at the hours of the house, or at those agreed with the guest", async () => {
    const id = await stay(flat, "hours", "2026-10-02", "2026-10-05");
    const read = async () =>
      (await access((r) => r.stays({ bookingIds: [id] }, "2026-09-01T00:00:00Z")))[0]!;
    expect(await read()).toMatchObject({
      over: null,
      // 15:00 and 11:00 in Lisbon, an hour earlier and an hour later
      window: { validFrom: "2026-10-02T13:00:00.000Z", validTo: "2026-10-05T11:00:00.000Z" },
      // a place let as a whole has one room, and it is always the guest's
      rooms: [{ unitId: flat.units[0] }],
      codes: [],
    });
    await run((tx) =>
      tx.execute(
        sql`update booking set agreed_checkin = '12:00', agreed_checkout = '18:00' where id = ${id}`,
      ),
    );
    expect((await read()).window).toEqual({
      validFrom: "2026-10-02T10:00:00.000Z",
      validTo: "2026-10-05T18:00:00.000Z",
    });
    // nobody came
    await run((tx) =>
      tx.execute(
        sql`insert into stay_state (booking_room_id, org_id, booking_id, state)
            select br.id, br.org_id, br.booking_id, 'no_show' from booking_room br where br.booking_id = ${id}`,
      ),
    );
    expect(await read()).toMatchObject({ over: "no_show", rooms: [] });
    await run((tx) => tx.execute(sql`delete from stay_state where booking_id = ${id}`));
    await stay(flat, "hours", "2026-10-02", "2026-10-05", { status: "cancelled" });
    expect(await read()).toMatchObject({ over: "cancelled" });
  });

  it("are looked at while they are not over, and a cancelled one as long as it has a code", async () => {
    const gone = await stay(flat, "gone", "2026-10-06", "2026-10-08");
    const code = await give(gone, { code: "384712" });
    await stay(flat, "gone", "2026-10-06", "2026-10-08", { status: "cancelled" });
    const here = await stay(flat, "here", "2026-10-06", "2026-10-09");
    const seen = async (now: string) =>
      (await access((r) => r.stays({ propertyId: flat.id }, now))).map((x) => x.bookingId).sort();
    expect(await seen("2026-10-09T09:00:00Z")).toEqual([gone, here].sort());
    await access((r) => r.revoke([{ id: code, why: "cancelled" }], "2026-10-01T09:00:00Z"));
    expect(await seen("2026-10-09T09:00:00Z")).toEqual([here]);
    expect(await seen("2026-10-12T09:00:00Z")).toEqual([]);
  });

  it("remember a code that was taken back, until the guest was told another one", async () => {
    const id = await stay(hotel, "back", "2026-10-06", "2026-10-08");
    const [a, b] = hotel.units as [IdT, IdT];
    await inRoom(id, b);
    const first = await give(id, { unitId: a, code: "7391" });
    await access((r) => r.revoke([{ id: first, why: "room_changed" }], "2026-09-03T09:00:00Z"));
    const read = async () =>
      (await access((r) => r.stays({ bookingIds: [id] }, "2026-09-01T00:00:00Z")))[0]!;
    expect((await read()).was.map((c) => [c.id, c.code])).toEqual([[first, "7391"]]);
    await run((tx) =>
      tx.execute(
        sql`update access_credential set issued_at = '2026-09-01T09:00:00Z' where id = ${first}`,
      ),
    );
    const second = await give(id, { unitId: b, code: "2846", set: true });
    await access((r) => r.markTold(id));
    expect(await read()).toMatchObject({ codes: [{ id: second, code: "2846" }], was: [] });
    await inRoom(id, null);
  });

  it("never keep anything that looks like a card number (INV-7)", async () => {
    const id = await stay(flat, "card", "2026-10-10", "2026-10-11");
    await expect(give(id, { code: "4242 4242 4242 4242" })).rejects.toThrow(/INV-7/);
  });
});

describe("where the way in of a stay stands", () => {
  const stateOf = (id: string) => access((r) => r.stateOf(id));

  it("goes from nobody has said it, over the door does not know it, to the guest was told", async () => {
    const id = await stay(flat, "state", "2026-10-12", "2026-10-15");
    await getIn(flat, []);
    expect(await stateOf(id)).toBe("none");
    await getIn(flat, [way({ way: "met" })]);
    expect(await stateOf(id)).toBe("met");
    // the place has codes, this stay has none yet: the planner comes in a moment
    await getIn(flat, [way()]);
    expect(await stateOf(id)).toBe("not_set");
    const code = await give(id, { code: "845162" });
    expect(await stateOf(id)).toBe("not_set");
    // a page or a message never shows a code no door knows
    await access((r) => r.markTold(id));
    expect(await run((tx) => doorCodes(tx, crypto, id))).toEqual({});
    await access((r) => r.markSet(code, "2026-09-10T09:00:00Z"));
    expect(await stateOf(id)).toBe("ready");
    expect(await run((tx) => doorCodes(tx, crypto, id))).toEqual({
      codes: [{ code: "845162", opens: "door", room: null }],
      valid_from: "2026-10-12T13:00:00.000Z",
      valid_to: "2026-10-15T11:00:00.000Z",
    });
    expect((await run((tx) => doorCodes(tx, crypto, id, true))).codes?.[0]?.code).toBe("•••••2");
    await access((r) => r.markTold(id));
    expect(await stateOf(id)).toBe("told");
    // told, but the lock still has yesterday's hours: they would stand there
    const window = { validFrom: "2026-10-12T09:00:00Z", validTo: "2026-10-15T11:00:00Z" };
    await access((r) => r.move([{ id: code, opens: "door", window }]));
    expect(await stateOf(id)).toBe("not_set");
  });

  it("waits for a room where each room has a code, and for both doors of whoever passes two", async () => {
    const [a] = hotel.units as [IdT];
    await getIn(hotel, [
      way({ way: "fixed", code: "C 4711" }),
      way({ unitId: a, way: "per_guest", digits: 4 }),
    ]);
    const id = await stay(hotel, "rooms", "2026-10-12", "2026-10-14");
    await inRoom(id, null);
    await give(id, { code: "C 4711", madeBy: "fixed", set: true });
    expect(await stateOf(id)).toBe("no_room");
    await inRoom(id, a);
    expect(await stateOf(id)).toBe("ready");
    const room = await give(id, { code: "7391", unitId: a });
    expect(await stateOf(id)).toBe("not_set");
    await access((r) => r.markSet(room, "2026-09-10T09:00:00Z"));
    expect(await stateOf(id)).toBe("ready");
    // the front door first, as they come to it
    const door = await run((tx) => doorCodes(tx, crypto, id));
    expect(door.codes?.map((c) => [c.code, c.room === null])).toEqual([
      ["C 4711", true],
      ["7391", false],
    ]);
    expect((await access((r) => r.ofStay(id))).map((c) => c.madeBy)).toEqual(["fixed", "guest"]);
  });
});

describe("what the doors still have to learn (OPS-16)", () => {
  const toSet = (nowIso: string, untilIso = "2026-12-31T00:00:00Z") =>
    access((r) => r.toSet({ nowIso, untilIso, propertyId: flat.id }));
  const toTakeOff = async (nowIso: string) =>
    (await access((r) => r.toTakeOff(nowIso))).filter((c) => c.propertyId === flat.id);
  const clean = () =>
    run((tx) =>
      tx.execute(
        sql`update access_credential set revoked_at = now(), revoke_reason = 'by_hand', removed_at = now() where property_id = ${flat.id} and revoked_at is null`,
      ),
    );

  it("in a lock's app: put a code in, give it other hours, take it out; each can be taken back", async () => {
    await clean();
    await getIn(flat, [way()]);
    const id = await stay(flat, "app", "2026-10-20", "2026-10-23", { name: "Clara" });
    const code = await give(id, { code: "561394" });
    const now = "2026-10-18T09:00:00Z";
    expect(await toSet(now)).toMatchObject([
      {
        id: code,
        due: "code",
        masked: "•••••4",
        guest: "Clara Silva",
        propertyTitle: "Alfama Loft",
        timezone: "Europe/Lisbon",
        arrivalDate: "2026-10-20",
        byCleaner: false,
        alone: false,
        told: false,
      },
    ]);
    // nobody has to think of a guest in a month already
    expect(await toSet("2026-09-20T09:00:00Z", "2026-09-23T09:00:00Z")).toEqual([]);
    const before = await access((r) => r.markSet(code, now));
    expect(await toSet(now)).toEqual([]);
    await access((r) => r.unmarkSet(before!));
    expect((await toSet(now)).map((c) => c.due)).toEqual(["code"]);
    await access((r) => r.markSet(code, now));
    // one more night: the app closes the door on them a day early
    const window = credentialWindow({
      arrivalDate: "2026-10-20",
      departureDate: "2026-10-24",
      timezone: "Europe/Lisbon",
      checkInTime: "15:00",
      checkOutTime: "11:00",
    });
    await access((r) => r.move([{ id: code, opens: "door", window }]));
    expect((await toSet(now)).map((c) => c.due)).toEqual(["hours"]);
    await access((r) => r.markSet(code, now));
    expect(await toSet(now)).toEqual([]);
    // cancelled: the code still opens
    await access((r) => r.revoke([{ id: code, why: "cancelled" }], now));
    expect((await toTakeOff(now)).map((c) => c.id)).toEqual([code]);
    expect(await access((r) => r.markSet(code, now))).toBeNull();
    expect(await access((r) => r.markRemoved(code, now))).toBe(id);
    expect(await toTakeOff(now)).toEqual([]);
    await access((r) => r.markRemoved(code, null));
    expect(await toTakeOff(now)).toHaveLength(1);
    // the lock forgets it by itself on their last day
    expect(await toTakeOff("2026-10-24T12:00:00Z")).toEqual([]);
  });

  it("on a door that knows one code: whoever cleans before the guest changes it", async () => {
    await clean();
    await getIn(flat, [
      way({ setter: "cleaner", digits: 4, staffNote: "Reset pin in the drawer" }),
    ]);
    const one = await stay(flat, "door-1", "2026-11-02", "2026-11-05");
    const two = await stay(flat, "door-2", "2026-11-05", "2026-11-08");
    const [c1, c2] = [await give(one, { code: "8251" }), await give(two, { code: "3974" })];
    const cleans = await run((tx) =>
      rawRows<{ id: string; date: string }>(
        tx,
        sql`select id, date::text from turnover_task where property_id = ${flat.id} and state <> 'cancelled' and date >= '2026-11-01' order by date`,
      ),
    );
    expect(cleans.map((c) => c.date)).toEqual(["2026-11-05", "2026-11-08"]);
    // nobody cleans before the first of them: that is for the office to know
    const now = "2026-11-01T09:00:00Z";
    expect((await toSet(now)).map((c) => [c.id, c.byCleaner, c.alone])).toEqual([
      [c1, false, true],
      [c2, true, true],
    ]);
    const asked = await access((r) => r.forCleans(cleans.map((c) => c.id)));
    expect(asked).toEqual([
      {
        taskId: cleans[0]!.id,
        codeId: c2,
        code: "3974",
        opens: "door",
        set: false,
        arrivalDate: "2026-11-05",
      },
    ]);
    const staff = async () => (await access((r) => r.staffWays([flat.id])))[0];
    expect(await staff()).toMatchObject({ code: null, note: "Reset pin in the drawer" });
    await access((r) => r.markSet(c1, now));
    expect(await staff()).toMatchObject({ code: "8251" });
    await access((r) => r.markTold(one));
    // the changeover: the next guest's code takes the place of the first one's
    await access((r) => r.markSet(c2, "2026-11-05T11:00:00Z"));
    expect(await staff()).toMatchObject({ code: "3974" });
    expect((await access((r) => r.forCleans([cleans[0]!.id])))[0]).toMatchObject({ set: true });
    expect(await toTakeOff("2026-11-05T11:00:00Z")).toEqual([]);
    // pressed by mistake: the door has the first guest's code after all, and the clean still asks
    const pressed = { id: c2, setAt: null, setFrom: null, setTo: null };
    await access((r) => r.unmarkSet(pressed));
    expect(await staff()).toMatchObject({ code: "8251" });
    expect(await access((r) => r.stateOf(one))).toBe("told");
    expect((await toSet("2026-11-05T11:00:00Z")).map((c) => c.id)).toEqual([c2]);
    await access((r) => r.markSet(c2, "2026-11-05T11:30:00Z"));
    // the first guest stays on after all: their code is not on the door any more
    const window = { validFrom: "2026-11-02T14:00:00Z", validTo: "2026-11-06T12:00:00Z" };
    await access((r) => r.move([{ id: c1, opens: "door", window }]));
    expect((await toSet("2026-11-05T12:00:00Z")).map((c) => [c.id, c.due])).toEqual([[c1, "code"]]);
  });

  it("names a place somebody comes to before anybody has said the way in", async () => {
    await getIn(flat, []);
    const first = await stay(flat, "unsaid-1", "2026-12-02", "2026-12-04", { name: "Nora" });
    await stay(flat, "unsaid-2", "2026-12-04", "2026-12-06", { name: "Paul" });
    const ask = async (from: string, to: string) =>
      (await access((r) => r.unsaid(from, to))).filter((p) => p.propertyId === flat.id);
    // the next guest is reason enough to ask, once
    expect(await ask("2026-12-01", "2026-12-04")).toEqual([
      {
        propertyId: flat.id,
        propertyTitle: "Alfama Loft",
        guest: "Nora Silva",
        arrivalDate: "2026-12-02",
      },
    ]);
    expect(await ask("2026-11-28", "2026-12-01")).toEqual([]);
    // they are in already: somebody has let them in
    await run((tx) =>
      tx.execute(
        sql`insert into stay_state (booking_room_id, org_id, booking_id, state)
            select br.id, br.org_id, br.booking_id, 'checked_in' from booking_room br where br.booking_id = ${first}`,
      ),
    );
    expect((await ask("2026-12-01", "2026-12-04")).map((p) => p.guest)).toEqual(["Paul Silva"]);
    await getIn(flat, [way({ way: "met" })]);
    expect(await ask("2026-12-01", "2026-12-04")).toEqual([]);
  });

  it("names whoever knows the code everybody has, and counts how many had it", async () => {
    await clean();
    await getIn(flat, [way({ way: "fixed", code: "1949" })], "2026-09-01T10:00:00Z");
    const [w] = await access((r) => r.ways([flat.id]));
    const past = await stay(flat, "knows-1", "2026-11-20", "2026-11-22", { name: "Rosa" });
    const next = await stay(flat, "knows-2", "2026-11-22", "2026-11-25", { name: "Paul" });
    for (const id of [past, next]) await give(id, { code: "1949", madeBy: "fixed", set: true });
    expect(await access((r) => r.toldSince())).toEqual(new Map());
    for (const id of [past, next]) await access((r) => r.markTold(id));
    expect(await access((r) => r.toldSince())).toEqual(new Map([[w!.id, 2]]));
    expect(await access((r) => r.holders(flat.id, "2026-11-23T09:00:00Z"))).toEqual([
      { bookingId: next, unitId: null, name: "Paul Silva", departureDate: "2026-11-25" },
    ]);
    // a code everybody has is never on the list of things to do at the door
    expect(await toSet("2026-11-19T09:00:00Z")).toEqual([]);
    // who has a code of the place, made for them or everybody's, and still can use it; one that
    // somebody typed for one guest is not the place's
    const own = await stay(flat, "knows-3", "2026-11-25", "2026-11-27", { name: "Kim" });
    const typed = await stay(flat, "knows-4", "2026-11-27", "2026-11-28", { name: "Lea" });
    await give(own, { code: "8251", set: true });
    await give(typed, { code: "9999", madeBy: "hand", set: true });
    for (const id of [own, typed]) await access((r) => r.markTold(id));
    expect(
      (await access((r) => r.holders(flat.id, "2026-11-23T09:00:00Z"))).map((h) => h.name),
    ).toEqual(["Paul Silva", "Kim Silva"]);
  });
});

describe("what a guest is told beside the code", () => {
  it("is the place's word and the room's, in their language where it was written", async () => {
    const [a] = hotel.units as [IdT];
    await getIn(hotel, [
      way({
        way: "fixed",
        code: "C 4711",
        notes: { pt: "Portão verde.", en: "The green gate.", fr: "" },
        mainLocale: "pt",
      }),
      way({ unitId: a, way: "fixed", code: "1101", notes: { pt: "Primeiro andar." } }),
    ]);
    const note = (units: string[], language: string | string[] | null) =>
      run((tx) => wayInNote(tx, hotel.id, units, language));
    expect(await note([], "en-GB")).toEqual({ text: "The green gate.", foreign: false });
    expect(await note([a], "pt")).toEqual({
      text: "Portão verde.\nPrimeiro andar.",
      foreign: false,
    });
    // part of it is not in their language: a person reads it before it goes out
    expect(await note([a], "en")).toEqual({
      text: "The green gate.\nPrimeiro andar.",
      foreign: true,
    });
    expect(await note([], "fr")).toMatchObject({ foreign: true });
    // somebody who reads several languages gets the first of them that was written
    expect(await note([], ["de", "en", "pt"])).toEqual({ text: "The green gate.", foreign: false });
    expect(await note([a], ["de", "pt", "en"])).toEqual({
      text: "Portão verde.\nPrimeiro andar.",
      foreign: false,
    });
    await getIn(hotel, [way({ way: "met" })]);
    expect(await note([a], "pt")).toBeNull();
    expect(await run((tx) => wayShown(tx, hotel.id, []))).toEqual({ way: "met", codes: [] });
    await getIn(hotel, [way({ digits: 4, opens: "key_box" })]);
    expect(await run((tx) => wayShown(tx, hotel.id, []))).toEqual({
      way: "door",
      codes: [{ code: "••••", opens: "key_box", room: null }],
    });
  });
});
