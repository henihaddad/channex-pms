import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
  type WayToSave,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { guestAccess, planAccess, randomBelow, replaceCode } from "./access.js";
import { answersFor, runInbox } from "./answers.js";
import { draftMaterial } from "./assistant.js";
import { syncThreads } from "./messaging.js";
import { markNoShow, undoNoShow } from "./no-show.js";
import { followAgreedTimes, planAllPlaces } from "./operations.js";

/**
 * Every stay has exactly the codes of the doors it passes, whatever happens to it (INV-14, spec 08
 * §8.4a), and its guest hears of them when it is time, on their page and in the conversation.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "error", service: "test" });
const clock = new FakeClock("2026-10-01T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 5, rules: [] });
fake.nowSource = () => clock.now().toString();
const deps = () => ({ db: handle.db, provider: fake, clock, crypto, log });
const nowIso = () => clock.now().toString();
const db = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const access = <T>(fn: (r: DrizzleAccessRepository) => Promise<T>) =>
  db((tx) => fn(new DrizzleAccessRepository(tx, ORG, crypto)));
const inbox = <T>(fn: (r: DrizzleMessagingRepository) => Promise<T>) =>
  db((tx) => fn(new DrizzleMessagingRepository(tx, ORG, crypto)));

interface Place {
  id: string;
  units: string[];
  roomTypeId: string;
  ratePlanId: string;
}
let flat: Place;
let hotel: Place;
let guests = 0;

const nights = (from: string, to: string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (let d = Date.parse(from); d < Date.parse(to); d += 86_400_000)
    out[new Date(d).toISOString().slice(0, 10)] = 9000;
  return out;
};
async function ingest(place: Place): Promise<void> {
  const repo = new BookingRepositoryPerCall(handle.db, ORG, crypto);
  await ingestProperty({ provider: fake, repo, clock, orgId: ORG, log }, place.id, {
    dedupeKey: `t:${String(clock.now().epochMilliseconds)}:${String(++guests)}`,
    requestId: "t",
  });
}
async function book(
  place: Place,
  arrivalDate: string,
  departureDate: string,
  language = "en",
): Promise<{ id: string; remote: string; roomId: string }> {
  const b = fake.emitBooking({
    propertyId: place.id,
    roomTypeId: place.roomTypeId,
    ratePlanId: place.ratePlanId,
    arrivalDate,
    departureDate,
    days: nights(arrivalDate, departureDate),
    otaName: "Booking.com",
    customer: { name: "Ana", surname: `Silva ${String(++guests)}`, language },
  });
  await ingest(place);
  const [row] = await db((tx) =>
    rawRows<{ id: string; roomId: string }>(
      tx,
      sql`select b.id, br.id as "roomId" from booking b join booking_room br on br.booking_id = b.id where b.channex_booking_id = ${b.bookingId}`,
    ),
  );
  return { ...row!, remote: b.bookingId };
}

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
/** How guests get in from now on; the page plans the stays in the same transaction. */
const getIn = (place: Place, ...ways: WayToSave[]) =>
  db(async (tx) => {
    await new DrizzleAccessRepository(tx, ORG, crypto).saveWays(place.id, ways, nowIso());
    return planAccess(deps(), tx, ORG, { propertyId: place.id });
  });
const plan = (place: Place, ...bookingIds: string[]) =>
  db((tx) =>
    planAccess(deps(), tx, ORG, {
      propertyId: place.id,
      ...(bookingIds.length ? { bookingIds } : {}),
    }),
  );
const nothing = { issued: 0, moved: 0, revoked: 0 };

/** The codes a stay has, or had: the door, the code, what became of it. */
const codesOf = (bookingId: string) =>
  db((tx) =>
    rawRows<{ unit: string | null; code: string; by: string; until: string; why: string | null }>(
      tx,
      sql`select u.name as unit, substr(ac.value_enc, 3) as code, ac.made_by as by, to_char(ac.valid_to at time zone 'Europe/Lisbon', 'MM-DD HH24:MI') as until, ac.revoke_reason as why
          from access_credential ac left join unit u on u.id = ac.unit_id where ac.booking_id = ${bookingId} order by ac.issued_at, ac.unit_id is not null, ac.id`,
    ),
  );
const onTheDoor = (bookingId: string) =>
  access(async (r) => {
    for (const c of await r.ofStay(bookingId)) await r.markSet(c.id, nowIso());
  });
const page = (bookingId: string, language = "en") =>
  db((tx) => guestAccess(deps(), tx, ORG, bookingId, language));

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "Sol", slug: "o-way-in", country: "PT", defaultCurrency: "EUR" }),
  );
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
    const made = await withTenant(
      handle.db,
      { orgId: ORG, actor: { type: "system", id: "t" } },
      (tx) =>
        createProperty(
          {
            repo: new DrizzlePropertyRepository(tx, ORG),
            clock,
            orgId: ORG,
            horizonDays: 120,
            webhookCredentials: async () => ({ token: `way-${title}`, secretSealed: "s:x" }),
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
    roomTypes: [{ title: "Double", countOfRooms: 2, occAdults: 2, occChildren: 0 }],
  });
  await db((tx) =>
    tx.execute(sql`update property set state = 'live', channex_property_id = id::text`),
  );
}, 60_000);
afterAll(() => handle.close());

/** Every case is about its own guests. */
beforeEach(() =>
  db((tx) =>
    tx.execute(sql`update booking set mapping_state = 'unmapped' where mapping_state = 'mapped'`),
  ),
);

describe("a code follows its stay (INV-14)", () => {
  it("is made with the booking, once, and is the same after the night's look at everything", async () => {
    expect(await getIn(flat, way())).toEqual(nothing);
    const b = await book(flat, "2026-10-10", "2026-10-13");
    expect(await plan(flat, b.id)).toEqual({ ...nothing, issued: 1 });
    expect(await plan(flat, b.id)).toEqual(nothing);
    const [code] = await codesOf(b.id);
    expect(code).toMatchObject({ unit: null, by: "guest", until: "10-13 12:00", why: null });
    expect(await planAllPlaces(deps(), ORG)).toMatchObject({ codes: 0 });
    expect(await codesOf(b.id)).toEqual([code]);
  });

  it("keeps the code a guest knows through other days and hours, a no-show, and back", async () => {
    clock.set("2026-10-02T09:00:00Z");
    const b = await book(flat, "2026-10-10", "2026-10-13");
    await plan(flat);
    await onTheDoor(b.id);
    await access((r) => r.markTold(b.id));
    const code = (await codesOf(b.id))[0]!.code;
    fake.modifyBooking(b.remote, {
      departureDate: "2026-10-14",
      days: nights("2026-10-10", "2026-10-14"),
    });
    await ingest(flat);
    expect(await plan(flat, b.id)).toEqual({ ...nothing, moved: 1 });
    // a late check-out agreed in the conversation; the queue delivers it twice
    await db((tx) =>
      tx.execute(sql`update booking set agreed_checkout = '16:00' where id = ${b.id}`),
    );
    const agreed: DomainEvent = {
      id: Id.next(),
      type: "booking.times_agreed",
      orgId: ORG,
      aggregate: { kind: "booking", id: b.id as Id },
      payload: { propertyId: flat.id, bookingId: b.id },
      occurredAt: nowIso(),
      dedupeKey: `times:${b.id}`,
    };
    expect(await followAgreedTimes(deps(), agreed)).toEqual({ ...nothing, moved: 1 });
    expect(await followAgreedTimes(deps(), agreed)).toEqual(nothing);
    expect(await codesOf(b.id)).toMatchObject([{ code, until: "10-14 17:00", why: null }]);

    clock.set("2026-10-10T23:30:00Z");
    const room = { bookingId: b.id, bookingRoomId: b.roomId, by: "test" };
    await db((tx) => markNoShow(deps(), tx, ORG, room));
    expect(await codesOf(b.id)).toMatchObject([{ code, why: "no_show" }]);
    expect((await page(b.id)).access).toEqual({ state: "over", off: true });
    // at two in the morning they stand at the door
    clock.set("2026-10-11T01:00:00Z");
    await db((tx) => undoNoShow(deps(), tx, ORG, room));
    expect(await codesOf(b.id)).toMatchObject([{ code, why: null }]);
    expect((await page(b.id)).access).toMatchObject({ state: "revealed", codes: [{ code }] });

    fake.cancelBooking(b.remote);
    await ingest(flat);
    expect(await plan(flat, b.id)).toEqual({ ...nothing, revoked: 1 });
    expect(await codesOf(b.id)).toMatchObject([{ why: "cancelled" }]);
  });

  it("gives everybody who is still to come the new code when the place gets another one", async () => {
    clock.set("2026-10-15T09:00:00Z");
    const left = await book(flat, "2026-10-12", "2026-10-14");
    const there = await book(flat, "2026-10-14", "2026-10-17");
    const next = await book(flat, "2026-10-20", "2026-10-22");
    expect(await getIn(flat, way({ way: "fixed", code: "C 4711" }))).toMatchObject({ issued: 2 });
    // whoever has left gets nothing any more
    expect(await codesOf(left.id)).toEqual([]);
    expect(await getIn(flat, way({ way: "fixed", code: "C 2580" }))).toEqual({
      issued: 2,
      moved: 0,
      revoked: 2,
    });
    for (const b of [there, next])
      expect(await codesOf(b.id)).toMatchObject([
        { code: "C 4711", why: "code_changed" },
        { code: "C 2580", why: null },
      ]);
    // from now on each guest gets their own; nobody lets them in with a code of the past
    expect(await getIn(flat, way({ digits: 4 }))).toMatchObject({ issued: 2, revoked: 2 });
    const own = (await codesOf(next.id)).at(-1)!;
    expect(own.code).toMatch(/^[1-9]{4}$/);
    expect(await getIn(flat, way({ way: "met" }))).toEqual({ ...nothing, revoked: 2 });
    expect((await codesOf(next.id)).at(-1)).toMatchObject({ why: "way_changed" });
    // and back: the door still knows the codes of a moment ago
    await getIn(flat, way({ digits: 4 }));
    expect((await codesOf(next.id)).filter((c) => c.why === null)).toEqual([{ ...own, why: null }]);
  });

  it("gives a stay in a room both codes, and the other room's with the other room", async () => {
    clock.set("2026-10-15T09:00:00Z");
    const [a, z] = hotel.units as [string, string];
    await getIn(
      hotel,
      way({ way: "fixed", code: "C 4711" }),
      way({ unitId: a, way: "fixed", code: "1101" }),
      way({ unitId: z, digits: 4 }),
    );
    const b = await book(hotel, "2026-10-20", "2026-10-22");
    const inRoom = (unitId: string | null) =>
      db((tx) =>
        tx.execute(
          sql`update booking_room set assigned_unit_id = ${unitId} where id = ${b.roomId}`,
        ),
      );
    await inRoom(null);
    await plan(hotel, b.id);
    const now = async () =>
      (await codesOf(b.id)).filter((c) => c.why === null).map((c) => [c.by, c.code]);
    expect(await now()).toEqual([["fixed", "C 4711"]]);
    await inRoom(a);
    await plan(hotel, b.id);
    expect(await now()).toEqual([
      ["fixed", "C 4711"],
      ["fixed", "1101"],
    ]);
    await inRoom(z);
    await plan(hotel, b.id);
    const own = (await now())[1]!;
    expect(own[0]).toBe("guest");
    // moved away and back again: the code they had there
    await inRoom(a);
    await plan(hotel, b.id);
    await inRoom(z);
    await plan(hotel, b.id);
    expect((await now())[1]).toEqual(own);
  });

  it("never gives two guests of one door the same code within three months", async () => {
    clock.set("2026-10-15T09:00:00Z");
    await getIn(flat, way({ digits: 4 }));
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const day = String(i + 1).padStart(2, "0");
      const next = String(i + 2).padStart(2, "0");
      ids.push((await book(flat, `2026-11-${day}`, `2026-11-${next}`)).id);
    }
    await plan(flat);
    const all = (await Promise.all(ids.map(codesOf))).flat().map((c) => c.code);
    expect(all).toHaveLength(12);
    expect(new Set(all).size).toBe(12);
    const thrown = Array.from({ length: 600 }, () => randomBelow(3));
    expect(new Set(thrown)).toEqual(new Set([0, 1, 2]));
  });
});

describe("another code for one guest", () => {
  it("is the one somebody types, a new one, or the place's own again", async () => {
    clock.set("2026-10-15T09:00:00Z");
    await getIn(flat, way({ way: "fixed", code: "C 4711" }));
    const b = await book(flat, "2026-10-20", "2026-10-22");
    await plan(flat, b.id);
    const at = { propertyId: flat.id, bookingId: b.id, unitId: null };
    const own = { code: " 8080# ", opens: "key_box", set: true, by: "user:1" } as const;
    const replace = (typed: typeof own | null, where: Partial<typeof at> = {}) =>
      db((tx) => replaceCode(deps(), tx, ORG, { ...at, ...where }, typed));
    expect(await replace(own)).toBe(true);
    expect(await codesOf(b.id)).toMatchObject([
      { code: "C 4711", why: "by_hand" },
      { code: "8080#", by: "hand", why: null },
    ]);
    // it stays theirs whatever the place does, and through the night's look
    expect(await getIn(flat, way({ way: "fixed", code: "C 2580" }))).toEqual(nothing);
    expect(await plan(flat)).toEqual(nothing);
    expect(await replace(null)).toBe(true);
    expect((await codesOf(b.id)).at(-1)).toMatchObject({ code: "C 2580", by: "fixed" });
    await getIn(flat, way());
    const first = (await codesOf(b.id)).at(-1)!.code;
    expect(await replace(null)).toBe(true);
    const second = (await codesOf(b.id)).at(-1)!;
    expect(second.why).toBeNull();
    expect(second.code).not.toBe(first);
    // no door of theirs, another place, a stay that is over
    expect(await replace(null, { unitId: hotel.units[0]! as unknown as null })).toBe(false);
    expect(await replace(own, { propertyId: hotel.id })).toBe(false);
    clock.set("2026-10-23T09:00:00Z");
    expect(await replace(own)).toBe(false);
  });
});

describe("what the guest sees, and when (GUIDE-2)", () => {
  it("is nothing before its time, then the code as soon as the door knows it, and nothing afterwards", async () => {
    clock.set("2026-10-15T09:00:00Z");
    await getIn(flat);
    const b = await book(flat, "2026-10-20", "2026-10-22");
    expect(await page(b.id)).toEqual({ access: { state: "none" }, guideOpen: false });
    await getIn(flat, way({ notes: { en: "Lift the cover." } }));
    const opensAt = "2026-10-19T13:00:00.000Z";
    expect(await page(b.id)).toEqual({
      access: { state: "hidden", met: false, opensAt },
      guideOpen: false,
    });
    clock.set("2026-10-19T13:00:00Z");
    // the Wi-Fi does not wait for the door
    expect(await page(b.id)).toEqual({
      access: { state: "waiting", met: false, opensAt },
      guideOpen: true,
    });
    await onTheDoor(b.id);
    const code = (await codesOf(b.id))[0]!.code;
    expect(await page(b.id, "de")).toEqual({
      access: {
        state: "revealed",
        met: false,
        codes: [{ code, opens: "door", room: null }],
        note: "Lift the cover.",
        foreign: true,
        validFrom: "2026-10-20T13:00:00.000Z",
        validTo: "2026-10-22T11:00:00.000Z",
      },
      guideOpen: true,
    });
    await getIn(flat, way({ way: "met", notes: { en: "Rui waits for you." } }));
    expect((await page(b.id)).access).toMatchObject({
      state: "revealed",
      met: true,
      codes: [],
      note: "Rui waits for you.",
    });
    clock.set("2026-10-22T11:01:00Z");
    expect(await page(b.id)).toEqual({ access: { state: "over", off: false }, guideOpen: false });
  });
});

describe("what the conversation answers (§9.2a)", () => {
  const writes = async (b: { remote: string }, body: string): Promise<string> => {
    fake.emitGuestMessage({ propertyId: flat.id, bookingId: b.remote, body, guestName: "Ana" });
    await syncThreads(deps(), { orgId: ORG, propertyId: flat.id });
    const [t] = await db((tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select t.id from message_thread t join booking b on b.id = t.booking_id where b.channex_booking_id = ${b.remote}`,
      ),
    );
    return t!.id;
  };
  const answers = (threadId: string, look: { covered?: boolean } = {}) =>
    db(async (tx) => {
      const detail = await new DrizzleMessagingRepository(tx, ORG, crypto).detail(
        threadId,
        nowIso(),
      );
      return answersFor({ tx, orgId: ORG, crypto, clock }, detail!, undefined, look);
    });

  it("to “what was the code?” is the code, once they may know it and the door does", async () => {
    clock.set("2026-10-15T09:00:00Z");
    await getIn(flat, way({ notes: { en: "Lift the cover." } }));
    const b = await book(flat, "2026-10-20", "2026-10-22");
    await plan(flat, b.id);
    const t = await writes(b, "Hello! What is the code for the door?");
    const early = await answers(t);
    expect(early.cards.map((c) => [c.ask.kind, c.fact])).toEqual([["arrival", "way_in_early"]]);
    expect(early.alone).toBe(false);

    clock.set("2026-10-20T12:00:00Z");
    expect((await answers(t)).cards[0]).toMatchObject({ fact: "code_not_set", state: "look" });
    await onTheDoor(b.id);
    const code = (await codesOf(b.id))[0]!.code;
    const now = await answers(t);
    expect(now.cards[0]).toMatchObject({ fact: "door_code", state: "ready", automatic: true });
    expect(now.draft).toContain(`Your code: ${code}`);
    expect(now.draft).toContain("Lift the cover.");
    // somebody who may not see codes sees that the door knows one, and sends neither dots nor code
    const covered = await answers(t, { covered: true });
    expect(covered.cards[0]).toMatchObject({ fact: "door_code", state: "look", automatic: false });
    expect(covered.cards[0]!.params.codes?.[0]?.code).toMatch(/^•+\d$/);
    expect(JSON.stringify(covered)).not.toMatch(new RegExp(`${code}|Lift the cover`));
    expect(covered.draft).not.toContain("•");

    // nobody is at the desk: it goes out by itself, and the reservation shows that they were told
    await inbox((r) => r.setAutoAnswer(flat.id, { on: true, minutes: 5 }));
    await writes(b, "Hello? What is the door code please?");
    clock.advance({ minutes: 6 });
    expect((await runInbox(deps(), ORG)).answered).toBe(1);
    expect(fake.ledger.messagesSent.at(-1)!.body).toContain(code);
    expect(await access((r) => r.ofStay(b.id))).toMatchObject([{ told: true }]);
    await inbox((r) => r.setAutoAnswer(flat.id, { on: false, minutes: 5 }));
  });

  it("to “what time is check-in?” is the hour and never the code; “what is the address?” is the street", async () => {
    clock.set("2026-10-20T12:30:00Z");
    await getIn(flat, way({ way: "fixed", code: "C 4711" }));
    const b = await book(flat, "2026-10-20", "2026-10-22");
    await plan(flat, b.id);
    const t = await writes(b, "What time is check-in today? And what is the address?");
    const without = await answers(t);
    expect(without.cards.map((c) => c.fact)).toEqual(["hours_in", "no_address"]);
    expect(without.alone).toBe(false);

    const town = { city: "Lisbon", postcode: "1100-442", country: "PT" };
    const at = (address: object) =>
      db((tx) =>
        tx.execute(
          sql`update property set address = ${JSON.stringify(address)}::jsonb where id = ${flat.id}`,
        ),
      );
    // a town alone leads nobody to the door
    await at(town);
    expect((await answers(t)).cards[1]!.fact).toBe("no_address");
    await at({ street: "Rua dos Remédios 41", ...town });

    await inbox((r) => r.setAutoAnswer(flat.id, { on: true, minutes: 5 }));
    clock.advance({ minutes: 6 });
    expect((await runInbox(deps(), ORG)).answered).toBe(1);
    const said = fake.ledger.messagesSent.at(-1)!.body;
    expect(said).toContain("Check-in is from 15:00.");
    expect(said).toContain("Rua dos Remédios 41, 1100-442 Lisbon");
    expect(said).not.toContain("4711");
    await inbox((r) => r.setAutoAnswer(flat.id, { on: false, minutes: 5 }));
    await at({});
  });

  it("to somebody who stands outside is for a person, with the code at hand", async () => {
    clock.set("2026-10-21T09:00:00Z");
    await getIn(flat, way({ way: "fixed", code: "C 4711" }));
    const b = await book(flat, "2026-10-25", "2026-10-27");
    await plan(flat, b.id);
    clock.set("2026-10-25T16:00:00Z");
    const t = await writes(b, "We are at the door and the code does not work, we can't get in!");
    const a = await answers(t);
    expect(a.cards[0]).toMatchObject({ ask: { kind: "problem" }, automatic: false });
    expect(a.alone).toBe(false);
    const again = a.cards[0]!.options.find((o) => o.phrase === "code_again");
    expect(again?.text).toContain("C 4711");
    expect(again?.recommended).toBe(false);
  });

  it("tells the Wi-Fi password from the day before, also where nobody has said how guests get in", async () => {
    clock.set("2026-10-26T09:00:00Z");
    await getIn(flat);
    await db((tx) =>
      new DrizzleGuideRepository(tx, ORG).save(
        flat.id,
        "en",
        {
          published: true,
          sections: [
            { kind: "wifi", body: "", fields: { name: "Loft", password: "tejo" }, sensitive: true },
          ],
        },
        null,
      ),
    );
    const b = await book(flat, "2026-10-30", "2026-11-01");
    const t = await writes(b, "What is the wifi password?");
    expect((await answers(t)).draft).not.toContain("tejo");
    clock.set("2026-10-29T16:00:00Z");
    expect((await answers(t)).draft).toContain("tejo");
  });

  it("to somebody whose stay is off is nothing of the place, and never by itself", async () => {
    clock.set("2026-11-02T09:00:00Z");
    await getIn(flat);
    await db((tx) =>
      new DrizzleGuideRepository(tx, ORG).save(
        flat.id,
        "en",
        {
          published: true,
          sections: [{ kind: "arrival", body: "The key box opens with 4711.", fields: {} }],
        },
        null,
      ),
    );
    const b = await book(flat, "2026-11-05", "2026-11-07");
    clock.set("2026-11-05T20:00:00Z");
    const t = await writes(b, "How do we get in?");
    expect((await answers(t)).draft).toContain("4711");

    const room = { bookingId: b.id, bookingRoomId: b.roomId, by: "test" };
    await db((tx) => markNoShow(deps(), tx, ORG, room));
    await inbox((r) => r.setAutoAnswer(flat.id, { on: true, minutes: 5 }));
    clock.advance({ minutes: 6 });
    expect((await runInbox(deps(), ORG)).answered).toBe(0);
    await inbox((r) => r.setAutoAnswer(flat.id, { on: false, minutes: 5 }));
    const off = await answers(t);
    expect(off.cards[0]).toMatchObject({ fact: "stay_no_show", automatic: false });
    expect(JSON.stringify(off)).not.toContain("4711");
    const material = await db(async (tx) => {
      const detail = await new DrizzleMessagingRepository(tx, ORG, crypto).detail(t, nowIso());
      return draftMaterial({ tx, orgId: ORG, crypto, clock }, detail!, []);
    });
    expect(JSON.stringify(material.facts)).not.toContain("4711");

    // they came after all
    await db((tx) => undoNoShow(deps(), tx, ORG, room));
    expect((await answers(t)).draft).toContain("4711");
  });

  it("the inbox knows who is in the house: what was noted counts, else the calendar", async () => {
    clock.set("2026-11-08T09:00:00Z");
    await getIn(flat);
    const b = await book(flat, "2026-11-12", "2026-11-15");
    const t = await writes(b, "Is there a hairdryer?");
    const shown = async (view: "arriving" | "in_house", day: string) =>
      (await inbox((r) => r.list({ view, userId: b.id, nowIso: `${day}T09:00:00Z` }))).some(
        (r) => r.id === t,
      );
    const note = (state: "expected" | "checked_in" | "checked_out" | "no_show") =>
      db((tx) =>
        new DrizzleReservationRepository(tx, ORG, crypto).setStayState(b.roomId, state, "test"),
      );
    expect(await shown("arriving", "2026-11-11")).toBe(true);
    expect(await shown("in_house", "2026-11-12")).toBe(false);
    await note("checked_in");
    expect(await shown("in_house", "2026-11-12")).toBe(true);
    await note("checked_out");
    expect(await shown("in_house", "2026-11-14")).toBe(false);
    await note("expected");
    expect(await shown("in_house", "2026-11-13")).toBe(true);
    expect(await shown("in_house", "2026-11-16")).toBe(false);
    await note("no_show");
    expect(await shown("in_house", "2026-11-13")).toBe(false);
    expect(await shown("arriving", "2026-11-11")).toBe(false);
  });
});

describe("the reservations that need somebody to look at the door", () => {
  it("are those whose way in is not ready, and no others", async () => {
    clock.set("2026-10-15T09:00:00Z");
    await getIn(flat, way());
    const b = await book(flat, "2026-10-20", "2026-10-22");
    await plan(flat, b.id);
    const listed = async (id = b.id) =>
      (
        await db((tx) =>
          new DrizzleReservationRepository(tx, ORG, crypto).list(
            { view: "all", noAccessCode: true, propertyId: flat.id },
            "2026-10-15",
          ),
        )
      ).rows
        .filter((r) => r.id === id)
        .map((r) => r.wayIn);
    expect(await listed()).toEqual(["not_set"]);
    await onTheDoor(b.id);
    expect(await listed()).toEqual([]);
    // nobody says any more how guests get in: the code they have still opens, a new guest has none
    await getIn(flat);
    expect(await listed()).toEqual([]);
    const late = await book(flat, "2026-10-24", "2026-10-25");
    expect(await listed(late.id)).toEqual(["none"]);
    await getIn(flat, way({ way: "met" }));
    for (const id of [b.id, late.id]) expect(await listed(id)).toEqual([]);
  });
});
