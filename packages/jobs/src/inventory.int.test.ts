import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  directBookingChange,
  FakeClock,
  FakeLockProvider,
  FakePaymentProvider,
  Id,
  ingestProperty,
  LocalDate,
  type BookingRevisionPayload,
  type Crypto,
  type DomainEvent,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  drainOutbox,
  DrizzleAnalyticsRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  loadDoubleBookings,
  loadStays,
  movesOf,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { rollup } from "./analytics.js";
import { recomputeAhead, recomputeAvailability } from "./availability.js";
import { applyDirectRevision, createHold, type EngineDeps } from "./booking-engine.js";
import { extendHorizons } from "./horizon.js";
import { combineListings, previewCombine, type CombineRequest } from "./combine.js";
import { moveBack, moveStay, placesFor, wayBackIsFree } from "./moves.js";
import {
  issueCredential,
  replanNightly,
  replanOperations,
  revokeEndedCredentials,
} from "./operations.js";
import { recountAvailability } from "./recount.js";
import { deriveAvailability } from "./worker/availability-derive.js";

/**
 * Nothing sold twice (spec 06 §6.2a and §6.2b, spec 08 §8.4b): one place sold in more than one way
 * is counted once, whoever sells it and however many people try in the same second; a double
 * booking a channel made is raised at once with a way out; and a stay that is moved takes
 * everything with it.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2027-05-03T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 5, rules: [] });
const lock = new FakeLockProvider(() => 0.42);
let engine: EngineDeps;
const realPostgres = Boolean(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL);
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const nowMs = () => clock.now().epochMilliseconds;
const opsDeps = () => ({ db: handle.db, clock, crypto, lock, log });

interface Listing {
  property: string;
  type: string;
  plan: string;
  unit: string;
}
const listings: Record<string, Listing> = {};
const at = (name: string): Listing => listings[name]!;

async function listing(name: string, city = "Lisbon", rate = 10_000): Promise<Listing> {
  const made = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 90,
          webhookCredentials: async () => ({ token: `tok-${name}`, secretSealed: "s:x" }),
        },
        { title: name, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!made.ok) throw made.error;
  const l = {
    property: made.value.property.id,
    type: made.value.roomTypes[0]!.id,
    plan: made.value.ratePlans[0]!.id,
    unit: made.value.units[0]!.id,
  };
  await run(async (tx) => {
    await tx.execute(
      sql`update property set state = 'live', address = ${JSON.stringify({ city, street: `${name} street 1` })}::jsonb where id = ${l.property}`,
    );
    await tx.execute(
      sql`update rate_day set values = jsonb_set(values, '{rate}', to_jsonb(${rate}::int)) where rate_plan_id = ${l.plan}`,
    );
  });
  listings[name] = l;
  return l;
}

const madeOf = (whole: string, parts: string[]): CombineRequest => ({
  wholeId: at(whole).type,
  parts: parts.map((p) => ({ partId: at(p).type, units: 1 })),
  by: null,
});
const link = async (whole: string, parts: string[]) => {
  const r = await run((tx) => combineListings({ clock }, tx, ORG, madeOf(whole, parts)));
  if (!r.ok) throw new Error(r.problem);
  return r;
};

const nights = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = LocalDate.parse(from); d.toString() < to; d = d.plusDays(1)) out.push(d.toString());
  return out;
};
const calendar = async (name: string, date: string) => {
  const [r] = await run((tx) =>
    rawRows<{ available: number; taken: number; overbooked: number; state: string }>(
      tx,
      sql`select available, taken, overbooked, sync_state as state from availability_day where room_type_id = ${at(name).type} and date = ${date}`,
    ),
  );
  return r!;
};
const open = async (name: string, date: string) => (await calendar(name, date)).available;

/** A channel books, and the worker does what it does with every booking. */
async function settle(): Promise<DomainEvent[]> {
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 200),
  );
  for (const e of events)
    if (e.type === "booking.revision_applied") {
      await deriveAvailability(handle.db, e, log, nowMs());
      await replanOperations(opsDeps(), e);
    }
  return events;
}
async function ingest(name: string): Promise<void> {
  await ingestProperty(
    {
      provider: fake,
      repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
      clock,
      orgId: ORG,
      log,
    },
    at(name).property,
    { dedupeKey: `t:${String(nowMs())}`, requestId: "t" },
  );
}
async function channelBooks(
  name: string,
  from: string,
  to: string,
  derive = true,
): Promise<{ id: string; remote: string }> {
  clock.advance({ seconds: 1 });
  const rev = fake.emitBooking({
    propertyId: at(name).property,
    roomTypeId: at(name).type,
    ratePlanId: at(name).plan,
    arrivalDate: from,
    departureDate: to,
    days: Object.fromEntries(nights(from, to).map((d) => [d, 10_000])),
  });
  await ingest(name);
  if (derive) await settle();
  const [b] = await run((tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select id from booking where channex_booking_id = ${rev.bookingId}`,
    ),
  );
  return { id: b!.id, remote: rev.bookingId };
}
const channelCancels = async (name: string, b: { remote: string }) => {
  clock.advance({ seconds: 1 });
  fake.cancelBooking(b.remote);
  await ingest(name);
  await settle();
};
const holdFor = (name: string, from: string, to: string) => ({
  propertyId: at(name).property,
  roomTypeId: at(name).type,
  ratePlanId: at(name).plan,
  arrivalDate: from,
  departureDate: to,
  adults: 2,
  children: 0,
  childAges: [],
  extras: [],
  promoCode: null,
  locale: "en",
});
const alerts = () =>
  run(async (tx) =>
    (await new DrizzleAnalyticsRepository(tx, ORG).alerts())
      .filter((a) => a.type === "double_booking" || a.type === "booked_while_closed")
      .map((a) => ({ type: a.type, state: a.state, facts: a.facts, link: a.link })),
  );
const where = async (bookingId: string) => {
  const [r] = await run((tx) =>
    rawRows<{
      property: string;
      type: string;
      plan: string;
      unit: string | null;
      nights: number;
      elsewhere: number;
    }>(
      tx,
      sql`select b.property_id as property, br.room_type_id as type, br.rate_plan_id as plan, br.assigned_unit_id as unit,
            (select count(*)::int from booking_room_day d where d.booking_room_id = br.id) as nights,
            (select count(*)::int from booking_room_day d where d.booking_room_id = br.id and (d.property_id <> b.property_id or d.room_type_id <> br.room_type_id)) as elsewhere
          from booking b join booking_room br on br.booking_id = b.id where b.id = ${bookingId}`,
    ),
  );
  return r!;
};
const move = (bookingId: string, to: string, o: { keepClosed?: boolean } = {}) =>
  run((tx) => moveStay(opsDeps(), tx, ORG, { bookingId, roomTypeId: at(to).type, by: null, ...o }));

beforeAll(async () => {
  handle = await createTestDb();
  engine = {
    db: handle.db,
    clock,
    crypto,
    log,
    mailer: { send: async () => undefined },
    payments: new FakePaymentProvider(),
    lock,
    appUrl: "https://pms.example",
  };
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-inv", country: "PT", defaultCurrency: "EUR" }),
  );
  for (const [name, city, rate] of [
    ["Villa", "Lisbon", 30_000],
    ["Upstairs", "Lisbon", 15_000],
    ["Garden", "Lisbon", 14_000],
    ["Casa Sol", "Lisbon", 10_000],
    ["Casa Lua", "Lisbon", 11_000],
    ["Porto Flat", "Porto", 10_000],
  ] as const)
    await listing(name, city, rate);
  await link("Villa", ["Upstairs", "Garden"]);
});
afterAll(() => handle.close());

describe("one house, three listings (§6.2a)", () => {
  it("closes the villa when a channel sells upstairs, leaves the garden open, and tells the villa's channels", async () => {
    await run((tx) =>
      tx.execute(
        sql`update availability_day set sync_state = 'synced' where property_id = ${at("Villa").property}`,
      ),
    );
    const b = await channelBooks("Upstairs", "2027-05-10", "2027-05-12");
    expect(await open("Upstairs", "2027-05-10")).toBe(0);
    expect(await calendar("Villa", "2027-05-11")).toEqual({
      available: 0,
      taken: 1,
      overbooked: 0,
      state: "pending",
    });
    expect(await open("Garden", "2027-05-10")).toBe(1);
    expect(await open("Villa", "2027-05-12")).toBe(1);
    // a night nothing happened to is not pushed again
    expect((await calendar("Villa", "2027-05-14")).state).toBe("synced");
    const [queued] = await withoutTenant(handle.db, (tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from outbox_event where type = 'ari.changed' and payload ->> 'propertyId' = ${at("Villa").property}`,
      ),
    );
    expect(queued!.n).toBeGreaterThan(0);

    await channelCancels("Upstairs", b);
    expect(await calendar("Villa", "2027-05-11")).toMatchObject({ available: 1, taken: 0 });
  });

  it("closes every part when the villa is sold, also on our own site", async () => {
    await run((tx) => createHold(engine, tx, ORG, holdFor("Villa", "2027-05-14", "2027-05-16")));
    for (const part of ["Upstairs", "Garden"])
      expect(await calendar(part, "2027-05-14")).toMatchObject({ available: 0, taken: 1 });
    await expect(
      run((tx) => createHold(engine, tx, ORG, holdFor("Garden", "2027-05-15", "2027-05-17"))),
    ).rejects.toThrow(/no longer available/);
  });

  it("tells the calendar why a night is gone: who took it, or what closed it", async () => {
    const up = await channelBooks("Upstairs", "2027-07-01", "2027-07-04");
    const garden = await channelBooks("Garden", "2027-07-03", "2027-07-06");
    const next = await channelBooks("Garden", "2027-07-06", "2027-07-07");
    await run(async (tx) => {
      await new DrizzleOperationsRepository(tx, ORG).insertBlock({
        id: Id.next(),
        propertyId: at("Garden").property,
        roomTypeId: at("Garden").type,
        unitId: at("Garden").unit,
        dateFrom: "2027-07-08",
        dateTo: "2027-07-09",
        reason: "maintenance",
        reducesAvailability: true,
      });
      await recomputeAvailability(
        tx,
        ORG,
        at("Garden").type,
        "2027-07-08",
        "2027-07-08",
        nowMs(),
        "b",
      );
    });
    const taken = async (name: string) =>
      (
        await run((tx) =>
          loadStays(tx, {
            dateFrom: "2027-06-28",
            dateTo: "2027-07-12",
            propertyIds: [at(name).property],
          }),
        )
      ).taken.map((x) => ({
        nights: [x.from, x.to],
        places: x.places.map((p) => p.propertyTitle).sort(),
        count: x.count,
        by: x.only && (x.only.reason ?? x.only.bookingId),
      }));
    expect(await taken("Villa")).toEqual([
      // two guests whose nights overlap are one bar, whoever follows them is the next
      { nights: ["2027-07-01", "2027-07-06"], places: ["Garden", "Upstairs"], count: 2, by: null },
      { nights: ["2027-07-06", "2027-07-07"], places: ["Garden"], count: 1, by: next.id },
      { nights: ["2027-07-08", "2027-07-09"], places: ["Garden"], count: 1, by: "maintenance" },
    ]);
    // the flats next to each other take nothing from one another
    expect(await taken("Upstairs")).toEqual([]);
    for (const [name, b] of [
      ["Upstairs", up],
      ["Garden", garden],
      ["Garden", next],
    ] as const)
      await channelCancels(name, b);
    expect((await taken("Villa")).map((x) => x.by)).toEqual(["maintenance"]);
  });

  it("does not sell a night the calendar has not caught up with", async () => {
    // the booking is stored, the worker has not looked at it yet: the calendar still says 1
    await channelBooks("Upstairs", "2027-05-18", "2027-05-20", false);
    expect(await open("Villa", "2027-05-18")).toBe(1);
    await expect(
      run((tx) => createHold(engine, tx, ORG, holdFor("Villa", "2027-05-18", "2027-05-19"))),
    ).rejects.toThrow(/just taken/);
    await settle();
    expect(await open("Villa", "2027-05-18")).toBe(0);
  });

  it("counts what is closed and what is far away when the calendar grows", async () => {
    await run(async (tx) => {
      await tx.execute(
        sql`update unit set status = 'out_of_order' where id = ${at("Porto Flat").unit}`,
      );
      await recomputeAhead(tx, ORG, at("Porto Flat").type, "2027-05-03", nowMs(), "unit");
    });
    // booked for a night the calendar does not have yet
    await channelBooks("Garden", "2027-08-10", "2027-08-12");
    await extendHorizons({ db: handle.db, clock, log, horizonDays: 120 });
    expect(await open("Porto Flat", "2027-05-20")).toBe(0);
    expect(await open("Porto Flat", "2027-08-20")).toBe(0);
    expect(await open("Garden", "2027-08-10")).toBe(0);
    expect(await open("Villa", "2027-08-10")).toBe(0);
    expect(await open("Upstairs", "2027-08-10")).toBe(1);
    await run(async (tx) => {
      await tx.execute(sql`update unit set status = 'clean' where id = ${at("Porto Flat").unit}`);
      await recomputeAhead(tx, ORG, at("Porto Flat").type, "2027-05-03", nowMs(), "unit");
    });
    expect(await open("Porto Flat", "2027-08-20")).toBe(1);
  });

  it("is counted again every night, and a night that was wrong is put right and pushed", async () => {
    expect(await recountAvailability({ db: handle.db, clock, log })).toMatchObject({
      corrected: 0,
    });
    await run((tx) =>
      tx.execute(
        sql`update availability_day set available = 1, taken = 0, sync_state = 'synced' where room_type_id = ${at("Villa").type} and date = '2027-05-18'`,
      ),
    );
    expect(await recountAvailability({ db: handle.db, clock, log })).toMatchObject({
      places: 4,
      corrected: 1,
    });
    expect(await calendar("Villa", "2027-05-18")).toMatchObject({
      available: 0,
      taken: 1,
      state: "pending",
    });
  });

  it("reports the villa as itself when its parts are listings of their own, and no empty rooms where the house was full", async () => {
    await rollup(
      { db: handle.db, clock, crypto, log, mailer: engine.mailer },
      ORG,
      "2027-05-18",
      "2027-05-19",
    );
    const day = await run((tx) =>
      rawRows<{ title: string; available: number; sold: number }>(
        tx,
        sql`select p.title, k.rooms_available as available, k.rooms_sold as sold from agg_daily_kpi k join property p on p.id = k.property_id
            where k.date = '2027-05-18' and p.title in ('Villa', 'Upstairs', 'Garden') order by p.title`,
      ),
    );
    expect(day).toEqual([
      { title: "Garden", available: 1, sold: 0 },
      { title: "Upstairs", available: 1, sold: 1 },
      { title: "Villa", available: 0, sold: 0 },
    ]);
  });
});

describe.skipIf(!realPostgres)("two people, one room, the same second", () => {
  it("sells the last night once, however the guests come in", async () => {
    const same = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        run((tx) => createHold(engine, tx, ORG, holdFor("Casa Sol", "2027-06-01", "2027-06-03"))),
      ),
    );
    expect(same.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await calendar("Casa Sol", "2027-06-01")).toMatchObject({ available: 0, overbooked: 0 });
  });

  it("sells the villa or its upstairs, not both", async () => {
    for (const day of ["05", "08", "11", "14"]) {
      const from = `2027-06-${day}`;
      const to = nights(from, "2027-07-01")[2]!;
      const tried = await Promise.allSettled(
        ["Villa", "Upstairs", "Villa", "Upstairs"].map((name) =>
          run((tx) => createHold(engine, tx, ORG, holdFor(name, from, to))),
        ),
      );
      const sold = tried.flatMap((r, i) =>
        r.status === "fulfilled" ? [i % 2 ? "Upstairs" : "Villa"] : [],
      );
      expect(sold).toHaveLength(1);
      expect(await open("Villa", from)).toBe(0);
      expect(await open("Upstairs", from)).toBe(0);
      expect(await open("Garden", from)).toBe(sold[0] === "Villa" ? 0 : 1);
    }
  });

  it("puts two stays that want the same free flat there one after the other", async () => {
    const a = await channelBooks("Casa Sol", "2027-06-20", "2027-06-23");
    const b = await channelBooks("Garden", "2027-06-21", "2027-06-24");
    const both = await Promise.all([move(a.id, "Casa Lua"), move(b.id, "Casa Lua")]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toMatchObject({ problem: "not_free" });
    expect(await calendar("Casa Lua", "2027-06-21")).toMatchObject({ available: 0, overbooked: 0 });
  });
});

describe("two stays on the same nights (§6.2b)", () => {
  it("raises it the moment the channel's booking lands, says who, and closes it once one has moved", async () => {
    const ana = await channelBooks("Casa Sol", "2027-07-02", "2027-07-05");
    expect(await alerts()).toEqual([]);
    const tom = await channelBooks("Casa Sol", "2027-07-04", "2027-07-07");
    expect(await calendar("Casa Sol", "2027-07-04")).toMatchObject({ available: 0, overbooked: 1 });
    expect(await alerts()).toEqual([
      {
        type: "double_booking",
        state: "open",
        facts: { stays: 2, nights: ["2027-07-04"], bookings: [ana.id, tom.id] },
        // the one who booked last is the one to move
        link: `/reservations/${tom.id}/move`,
      },
    ]);
    const [found] = await run((tx) => loadDoubleBookings(tx, "2027-05-03"));
    expect(found).toMatchObject({ kind: "stays", by: 1, nights: ["2027-07-04"] });
    expect(found!.stays.map((s) => [s.bookingId, s.propertyTitle])).toEqual([
      [ana.id, "Casa Sol"],
      [tom.id, "Casa Sol"],
    ]);
    expect(found!.solvedBy).toHaveLength(2);

    expect(await move(tom.id, "Casa Lua")).toMatchObject({ ok: true });
    expect((await alerts()).map((a) => a.state)).toEqual(["resolved"]);
    expect(await calendar("Casa Sol", "2027-07-04")).toMatchObject({ available: 0, overbooked: 0 });
    // and back: the same problem, on the same day, is said again
    const wayBack = () => run((tx) => wayBackIsFree({ clock }, tx, tom.id));
    expect(await wayBack()).toBe(false);
    expect(
      await run((tx) => moveBack(opsDeps(), tx, ORG, { bookingId: tom.id, by: null })),
    ).toEqual({ ok: false, problem: "not_free", nights: ["2027-07-04"] });
    await channelCancels("Casa Sol", ana);
    expect(await wayBack()).toBe(true);
    expect(
      await run((tx) => moveBack(opsDeps(), tx, ORG, { bookingId: tom.id, by: null })),
    ).toMatchObject({ ok: true });
    await channelBooks("Casa Sol", "2027-07-06", "2027-07-08");
    expect((await alerts()).filter((a) => a.state === "open")).toHaveLength(1);
    await move(tom.id, "Porto Flat");
    expect((await alerts()).filter((a) => a.state === "open")).toEqual([]);
  });

  it("sees the villa and its upstairs sold for the same night on two channels", async () => {
    const villa = await channelBooks("Villa", "2027-07-20", "2027-07-23");
    const up = await channelBooks("Upstairs", "2027-07-22", "2027-07-24");
    const [found] = await run((tx) => loadDoubleBookings(tx, "2027-05-03"));
    expect(found).toMatchObject({ nights: ["2027-07-22"], by: 1 });
    expect(found!.stays.map((s) => s.propertyTitle)).toEqual(["Villa", "Upstairs"]);
    // where could the upstairs guest go? not the garden: the villa's guests have that too
    const { places } = await run((tx) => placesFor({ clock }, tx, { bookingId: up.id }));
    expect(places.map((p) => p.propertyTitle)).not.toContain("Garden");
    expect(places.map((p) => p.propertyTitle)).not.toContain("Villa");
    expect(places.map((p) => p.propertyTitle)).toContain("Casa Sol");
    await move(up.id, places[0]!.propertyTitle);
    expect((await alerts()).filter((a) => a.state === "open")).toEqual([]);
    // the villa's guest could make do with one floor of it, now that the other is only theirs
    const down = await run((tx) => placesFor({ clock }, tx, { bookingId: villa.id }));
    expect(down.places.map((p) => p.propertyTitle)).toEqual(
      expect.arrayContaining(["Upstairs", "Garden"]),
    );
  });

  it("warns when a guest is booked on nights somebody closed", async () => {
    const b = await channelBooks("Porto Flat", "2027-07-14", "2027-07-16");
    const block = Id.next();
    await run(async (tx) => {
      await new DrizzleOperationsRepository(tx, ORG).insertBlock({
        id: block,
        propertyId: at("Porto Flat").property,
        roomTypeId: at("Porto Flat").type,
        unitId: at("Porto Flat").unit,
        dateFrom: "2027-07-15",
        dateTo: "2027-07-18",
        reason: "maintenance",
        reducesAvailability: true,
      });
      await recomputeAvailability(
        tx,
        ORG,
        at("Porto Flat").type,
        "2027-07-15",
        "2027-07-18",
        nowMs(),
        "block",
      );
    });
    expect((await alerts()).filter((a) => a.state === "open")).toEqual([
      {
        type: "booked_while_closed",
        state: "open",
        facts: { stays: 1, nights: ["2027-07-15"], bookings: [b.id] },
        link: `/reservations/${b.id}/move`,
      },
    ]);
    await run(async (tx) => {
      await new DrizzleOperationsRepository(tx, ORG).cancelBlock(block);
      await recomputeAhead(tx, ORG, at("Porto Flat").type, "2027-05-03", nowMs(), "block");
    });
    expect((await alerts()).filter((a) => a.state === "open")).toEqual([]);
  });
});

describe("moving a stay (§8.4b)", () => {
  it("takes the nights, the bill, the conversation, the cleaning and the door code along", async () => {
    const b = await channelBooks("Casa Sol", "2027-07-26", "2027-07-29");
    fake.emitGuestMessage({
      propertyId: at("Casa Sol").property,
      bookingId: b.remote,
      body: "What time can we come?",
    });
    const messages = async () => {
      const { threads } = await fake.listThreads(
        { propertyId: at("Casa Sol").property },
        { dedupeKey: "t", requestId: "t" },
      );
      await run(async (tx) => {
        const repo = new DrizzleMessagingRepository(tx, ORG, crypto);
        for (const t of threads.filter((x) => x.bookingId === b.remote))
          await repo.upsertFromProvider(at("Casa Sol").property, t, clock.now().toString());
      });
      return run((tx) =>
        rawRows<{ property_id: string; n: number }>(
          tx,
          sql`select t.property_id, (select count(*)::int from message m where m.thread_id = t.id) as n from message_thread t where t.booking_id = ${b.id}`,
        ),
      );
    };
    expect(await messages()).toEqual([{ property_id: at("Casa Sol").property, n: 1 }]);
    await run(async (tx) => {
      await tx.insert(schema.folio).values({
        id: Id.next(),
        orgId: ORG,
        propertyId: at("Casa Sol").property,
        bookingId: b.id,
        currency: "EUR",
      });
      await issueCredential(opsDeps(), tx, ORG, {
        propertyId: at("Casa Sol").property,
        bookingId: b.id,
        unitId: at("Casa Sol").unit,
        type: "smart_lock",
        timezone: "Europe/Lisbon",
        arrivalDate: "2027-07-26",
        departureDate: "2027-07-29",
        issuedBy: "test",
      });
    });

    const { places } = await run((tx) => placesFor({ clock }, tx, { bookingId: b.id }));
    // the same town and the nearest price first; what the flat costs there is what it would earn
    expect(places.map((p) => [p.propertyTitle, p.priceMinor])).toEqual([
      ["Casa Lua", 33_000],
      ["Garden", 42_000],
      ["Upstairs", 45_000],
      ["Villa", 90_000],
      ["Porto Flat", 30_000],
    ]);
    const moved = await move(b.id, "Casa Lua");
    expect(moved).toMatchObject({ ok: true, place: { propertyTitle: "Casa Lua" } });
    expect(await where(b.id)).toEqual({
      property: at("Casa Lua").property,
      type: at("Casa Lua").type,
      plan: at("Casa Lua").plan,
      unit: null,
      nights: 3,
      elsewhere: 0,
    });
    expect(await open("Casa Sol", "2027-07-27")).toBe(1);
    expect(await open("Casa Lua", "2027-07-27")).toBe(0);
    const around = () =>
      run((tx) =>
        rawRows<{ kind: string; property_id: string }>(
          tx,
          sql`select 'folio' as kind, property_id from folio where booking_id = ${b.id}
            union all select 'cleaning', property_id from turnover_task where departing_booking_id = ${b.id} and state <> 'cancelled'
            union all select 'code', property_id from access_credential where booking_id = ${b.id} and revoked_at is null order by 1`,
        ),
      );
    const allThere = [
      { kind: "cleaning", property_id: at("Casa Lua").property },
      { kind: "code", property_id: at("Casa Lua").property },
      { kind: "folio", property_id: at("Casa Lua").property },
    ];
    // at once, for whoever looks at the reservation next; the worker finds nothing left to do
    expect(await around()).toEqual(allThere);
    const codes = lock.issued.length;
    await settle();
    expect(await around()).toEqual(allThere);
    expect(lock.issued).toHaveLength(codes);
    expect(lock.revoked.at(-1)).toMatchObject({ unitRef: at("Casa Sol").unit });
    expect(lock.issued.at(-1)).toMatchObject({ unitRef: at("Casa Lua").unit });

    // the channel still writes to the listing it sold: it is the same conversation
    fake.emitGuestMessage({
      propertyId: at("Casa Sol").property,
      bookingId: b.remote,
      body: "Is there parking?",
    });
    expect(await messages()).toEqual([{ property_id: at("Casa Lua").property, n: 2 }]);

    // and when the channel changes the stay, the change happens where the guest is
    clock.advance({ seconds: 1 });
    fake.modifyBooking(b.remote, {
      departureDate: "2027-07-30",
      days: Object.fromEntries(nights("2027-07-26", "2027-07-30").map((d) => [d, 10_000])),
    });
    await ingest("Casa Sol");
    await settle();
    expect(await where(b.id)).toMatchObject({ type: at("Casa Lua").type, nights: 4, elsewhere: 0 });
    expect(await open("Casa Lua", "2027-07-29")).toBe(0);
    expect(await open("Casa Sol", "2027-07-29")).toBe(1);

    const back = await run((tx) => moveBack(opsDeps(), tx, ORG, { bookingId: b.id, by: null }));
    expect(back).toMatchObject({ ok: true });
    expect(await where(b.id)).toMatchObject({
      type: at("Casa Sol").type,
      plan: at("Casa Sol").plan,
      nights: 4,
    });
    const [room] = await run((tx) =>
      rawRows<{ placement: unknown }>(
        tx,
        sql`select placement from booking_room where booking_id = ${b.id}`,
      ),
    );
    expect(room!.placement).toBeNull();
    expect((await run((tx) => movesOf(tx, b.id))).map((m) => [m.from.title, m.to.title])).toEqual([
      ["Casa Lua", "Casa Sol"],
      ["Casa Sol", "Casa Lua"],
    ]);
  });

  it("keeps a broken flat closed behind the guest, and opens it again on the way back", async () => {
    const b = await channelBooks("Casa Lua", "2027-06-26", "2027-06-28");
    await move(b.id, "Porto Flat", { keepClosed: true });
    expect(await open("Casa Lua", "2027-06-26")).toBe(0);
    expect((await alerts()).filter((a) => a.state === "open")).toEqual([]);
    expect(
      await run((tx) => moveBack(opsDeps(), tx, ORG, { bookingId: b.id, by: null })),
    ).toMatchObject({ ok: true });
    expect(await calendar("Casa Lua", "2027-06-26")).toMatchObject({ available: 0, overbooked: 0 });
    await channelCancels("Casa Lua", b);
    expect(await open("Casa Lua", "2027-06-26")).toBe(1);
  });

  it("lets staff change the dates of a stay they moved, where it is now", async () => {
    clock.advance({ seconds: 1 });
    const revision: BookingRevisionPayload = {
      revisionId: Id.next(),
      bookingId: Id.next(),
      systemId: `direct:${String(nowMs())}`,
      propertyId: at("Casa Sol").property,
      status: "new",
      arrivalDate: "2027-06-28",
      departureDate: "2027-06-30",
      currency: "EUR",
      amount: 20_000,
      otaName: "phone",
      otaReservationCode: "P-1",
      insertedAt: clock.now().toString(),
      rooms: [
        {
          roomTypeId: at("Casa Sol").type,
          ratePlanId: at("Casa Sol").plan,
          checkinDate: "2027-06-28",
          checkoutDate: "2027-06-30",
          days: { "2027-06-28": 10_000, "2027-06-29": 10_000 },
          occupancy: { adults: 2, children: 0, infants: 0 },
          guests: [{ name: "Eva", surname: "Costa" }],
        },
      ],
      customer: { name: "Eva", surname: "Costa" },
      services: [],
      taxes: [],
      raw: {},
    };
    const id = await run((tx) => applyDirectRevision({ clock, crypto }, tx, ORG, revision, "test"));
    await move(id, "Casa Lua");
    clock.advance({ seconds: 1 });
    const change = directBookingChange(revision, {
      status: "modified",
      departureDate: "2027-07-01",
      nightly: { "2027-06-28": 10_000, "2027-06-29": 10_000, "2027-06-30": 10_000 },
      nowIso: clock.now().toString(),
      sequence: 2,
    });
    await run((tx) => applyDirectRevision({ clock, crypto }, tx, ORG, change, "test"));
    expect(await where(id)).toMatchObject({ type: at("Casa Lua").type, nights: 3, elsewhere: 0 });
    expect(await open("Casa Lua", "2027-06-30")).toBe(0);
    expect(await open("Casa Sol", "2027-06-30")).toBe(1);
  });

  it("says why a stay cannot go", async () => {
    const b = await channelBooks("Casa Sol", "2027-05-26", "2027-05-28");
    const taken = await channelBooks("Casa Lua", "2027-05-27", "2027-05-29");
    expect(await move(b.id, "Casa Lua")).toEqual({
      ok: false,
      problem: "not_free",
      nights: ["2027-05-27"],
    });
    expect(await move(b.id, "Casa Sol")).toEqual({ ok: false, problem: "same_place" });
    expect(await move(Id.next(), "Casa Lua")).toEqual({ ok: false, problem: "unknown_stay" });
    await run((tx) =>
      tx.execute(sql`update room_type set archived_at = now() where id = ${at("Porto Flat").type}`),
    );
    expect(await move(b.id, "Porto Flat")).toEqual({ ok: false, problem: "unknown_place" });
    await run((tx) =>
      tx.execute(sql`update room_type set archived_at = null where id = ${at("Porto Flat").type}`),
    );
    await channelCancels("Casa Lua", taken);
    expect(await move(taken.id, "Casa Sol")).toEqual({ ok: false, problem: "cancelled" });
    expect((await where(b.id)).type).toBe(at("Casa Sol").type);
  });

  it("cleans the villa in time for a guest who booked only its upstairs", async () => {
    const villa = await channelBooks("Villa", "2027-05-22", "2027-05-24");
    const up = await channelBooks("Upstairs", "2027-05-24", "2027-05-26");
    const tasks = () =>
      run((tx) =>
        rawRows<{ title: string; type: string; same: boolean; next: string | null }>(
          tx,
          sql`select p.title, t.type, t.is_same_day as same, t.arriving_booking_id as next from turnover_task t join property p on p.id = t.property_id
              where t.date = '2027-05-24' and t.state <> 'cancelled'`,
        ),
      );
    expect(await tasks()).toEqual([
      { title: "Villa", type: "changeover", same: true, next: up.id },
    ]);
    await channelCancels("Upstairs", up);
    expect(await tasks()).toEqual([{ title: "Villa", type: "departure", same: false, next: null }]);
    // whoever books any part of the house next says how long the clean can wait
    const nextGuests = () =>
      run(
        async (tx) =>
          (await new DrizzleOperationsRepository(tx, ORG).tasksOn("2027-05-24"))[0]?.nextArrival,
      );
    // from another test, where two stays race for one flat: who of them is still in the house differs
    const far = await nextGuests();
    expect(["2027-06-21", "2027-07-20"]).toContain(far);
    const garden = await channelBooks("Garden", "2027-05-29", "2027-05-30");
    expect(await nextGuests()).toBe("2027-05-29");
    const upLater = await channelBooks("Upstairs", "2027-05-26", "2027-05-28");
    expect(await nextGuests()).toBe("2027-05-26");
    await channelCancels("Upstairs", upLater);
    await channelCancels("Garden", garden);
    expect(await nextGuests()).toBe(far);
    await channelCancels("Villa", villa);
    expect(await tasks()).toEqual([]);
    // the same nights sold again: called off once is not called off for good
    await channelBooks("Villa", "2027-05-22", "2027-05-24");
    expect(await tasks()).toEqual([{ title: "Villa", type: "departure", same: false, next: null }]);
    // and a clean that went missing is back the next morning
    await run((tx) =>
      tx.execute(sql`delete from turnover_task where property_id = ${at("Villa").property}`),
    );
    await replanNightly({ db: handle.db, clock, crypto, lock, log });
    expect(await tasks()).toEqual([{ title: "Villa", type: "departure", same: false, next: null }]);
  });
});

describe("moving a guest who is there already (§8.4b)", () => {
  it("leaves the nights already slept where they were slept: calendar, cleaning, reports, owners, and the old key for a day", async () => {
    const b = await channelBooks("Casa Sol", "2027-05-01", "2027-05-06");
    const code = (name: string) =>
      run((tx) =>
        issueCredential({ db: handle.db, clock, crypto, lock, log }, tx, ORG, {
          propertyId: at(name).property,
          bookingId: b.id,
          unitId: at(name).unit,
          type: "door_code",
          timezone: "Europe/Lisbon",
          arrivalDate: "2027-05-01",
          departureDate: "2027-05-06",
          issuedBy: "test",
        }),
      );
    // a house that lets people sleep in: the code follows its hours
    await run((tx) =>
      tx.execute(
        sql`insert into policy (id, org_id, property_id, title, check_in_time, check_out_time) values (${Id.next()}, ${ORG}, ${at("Casa Sol").property}, 'House', '14:00', '12:00') on conflict do nothing`,
      ),
    );
    expect(await code("Casa Sol")).toMatchObject({
      validFrom: "2027-05-01T12:00:00.000Z",
      validTo: "2027-05-06T12:00:00.000Z",
    });

    // from tonight on: the guest pays 300 for the three nights that are left
    const { nights: left, amountMinor } = await run((tx) =>
      placesFor({ clock }, tx, { bookingId: b.id }),
    );
    expect([left, amountMinor]).toEqual([{ from: "2027-05-03", to: "2027-05-06" }, 30_000]);
    expect(await move(b.id, "Porto Flat")).toMatchObject({ ok: true });
    await settle();
    const slept = () =>
      run((tx) =>
        rawRows<{ title: string; nights: string }>(
          tx,
          sql`select p.title, string_agg(right(d.date::text, 2), ' ' order by d.date) as nights from booking_room_day d
              join booking_room br on br.id = d.booking_room_id join property p on p.id = d.property_id where br.booking_id = ${b.id} group by 1 order by 1`,
        ),
      );
    expect(await slept()).toEqual([
      { title: "Casa Sol", nights: "01 02" },
      { title: "Porto Flat", nights: "03 04 05" },
    ]);
    const bars = await run((tx) =>
      loadStays(tx, {
        dateFrom: "2027-04-25",
        dateTo: "2027-05-07",
        propertyIds: [at("Casa Sol").property, at("Porto Flat").property],
      }),
    );
    expect(bars.stays.map((s) => [s.propertyId === at("Casa Sol").property, s.from, s.to])).toEqual(
      [
        [true, "2027-05-01", "2027-05-03"],
        [false, "2027-05-03", "2027-05-06"],
      ],
    );
    const cleans = await run((tx) =>
      rawRows<{ title: string; date: string }>(
        tx,
        sql`select p.title, t.date::text from turnover_task t join property p on p.id = t.property_id where t.departing_booking_id = ${b.id} and t.state <> 'cancelled' order by 2`,
      ),
    );
    expect(cleans).toEqual([
      { title: "Casa Sol", date: "2027-05-03" },
      { title: "Porto Flat", date: "2027-05-06" },
    ]);
    await rollup(
      { db: handle.db, clock, crypto, log, mailer: engine.mailer },
      ORG,
      "2027-05-01",
      "2027-05-05",
    );
    const sold = await run((tx) =>
      rawRows<{ title: string; nights: number; minor: number }>(
        tx,
        sql`select p.title, sum(k.rooms_sold)::int as nights, sum(k.room_revenue_minor)::int as minor from agg_daily_kpi k join property p on p.id = k.property_id
            where k.date between '2027-05-01' and '2027-05-05' and k.rooms_sold > 0 group by 1 order by 1`,
      ),
    );
    expect(sold).toEqual([
      { title: "Casa Sol", nights: 2, minor: 20_000 },
      { title: "Porto Flat", nights: 3, minor: 30_000 },
    ]);
    const owed = (name: string) =>
      run((tx) =>
        new DrizzleOwnerRepository(tx, ORG, crypto).nightsFor(
          { propertyId: at(name).property, unitIds: null, currency: "EUR" } as never,
          { from: "2027-05-01", to: "2027-06-01" },
        ),
      ).then((n) => n.filter((x) => x.bookingId === b.id).map((x) => x.date.slice(8)));
    expect(await owed("Casa Sol")).toEqual(["01", "02"]);
    expect(await owed("Porto Flat")).toEqual(["03", "04", "05"]);

    // the old door opens until tonight, the new one from now on
    const codes = () =>
      run((tx) => new DrizzleOperationsRepository(tx, ORG).activeCredentials(b.id)).then((all) =>
        all.map((c) => [
          c.propertyId === at("Casa Sol").property ? "Casa Sol" : "Porto Flat",
          c.revokeAfter && new Date(c.revokeAfter).toISOString(),
        ]),
      );
    expect((await codes()).sort()).toEqual([
      ["Casa Sol", "2027-05-03T22:59:00.000Z"],
      ["Porto Flat", null],
    ]);
    const ops = { db: handle.db, clock, crypto, lock, log };
    expect(await revokeEndedCredentials(ops)).toEqual({ revoked: 0 });

    // the channel adds a night: it is added where the guest is, and what is over stays as it was
    clock.advance({ seconds: 1 });
    fake.modifyBooking(b.remote, {
      departureDate: "2027-05-07",
      days: Object.fromEntries(nights("2027-05-01", "2027-05-07").map((d) => [d, 10_000])),
    });
    await ingest("Casa Sol");
    await settle();
    expect(await slept()).toEqual([
      { title: "Casa Sol", nights: "01 02" },
      { title: "Porto Flat", nights: "03 04 05 06" },
    ]);

    // back on the same day: as if nothing had happened
    expect(
      await run((tx) => moveBack(opsDeps(), tx, ORG, { bookingId: b.id, by: null })),
    ).toMatchObject({ ok: true });
    await settle();
    expect(await slept()).toEqual([{ title: "Casa Sol", nights: "01 02 03 04 05 06" }]);
    const [room] = await run((tx) =>
      rawRows<{ here_since: string | null }>(
        tx,
        sql`select here_since from booking_room where booking_id = ${b.id}`,
      ),
    );
    expect(room!.here_since).toBeNull();

    clock.advance({ hours: 15 });
    expect((await revokeEndedCredentials(ops)).revoked).toBeGreaterThan(0);
    expect(await codes()).toEqual([["Casa Sol", null]]);
  });
});

describe("saying which listings are the same rooms (§6.2a)", () => {
  const changed = (r: Awaited<ReturnType<typeof link>>) =>
    Object.fromEntries(
      r.changes
        .filter((c) => c.closes.length + c.opens.length + c.fewer.length + c.more.length > 0)
        .map((c) => [
          c.title,
          Object.fromEntries(
            (["closes", "opens", "fewer", "more"] as const)
              .filter((k) => c[k].length > 0)
              .map((k) => [k, c[k]]),
          ),
        ]),
    );

  beforeAll(async () => {
    for (const name of ["Quinta", "Barn", "Stable"]) await listing(name);
  });

  it("shows what a link would change without changing anything, then does the same", async () => {
    const barn = await channelBooks("Barn", "2027-06-02", "2027-06-04");
    const whole = await channelBooks("Quinta", "2027-06-03", "2027-06-05");
    const asked = madeOf("Quinta", ["Barn", "Stable"]);
    const seen = await run((tx) => previewCombine({ clock }, tx, ORG, asked));
    if (!seen.ok) throw new Error(seen.problem);
    expect(changed(seen)).toEqual({
      Quinta: { closes: ["2027-06-02"] },
      Barn: { closes: ["2027-06-04"] },
      Stable: { closes: ["2027-06-03", "2027-06-04"] },
    });
    // two families were on the way to one house, and nobody could know
    expect(seen.clashes).toHaveLength(1);
    expect(seen.clashes[0]).toMatchObject({ nights: ["2027-06-03"], by: 1 });
    expect(seen.clashes[0]!.stays.map((s) => s.bookingId)).toEqual([barn.id, whole.id]);
    // only looked at
    expect(await open("Stable", "2027-06-03")).toBe(1);
    expect((await alerts()).filter((a) => a.state === "open")).toEqual([]);
    expect(
      await run((tx) =>
        rawRows(tx, sql`select 1 from room_type_part where whole_id = ${at("Quinta").type}`),
      ),
    ).toEqual([]);

    const done = await link("Quinta", ["Barn", "Stable"]);
    expect(done).toEqual(seen);
    expect(await calendar("Stable", "2027-06-03")).toMatchObject({
      available: 0,
      taken: 1,
      state: "pending",
    });
    expect((await alerts()).filter((a) => a.state === "open")).toMatchObject([
      { type: "double_booking", link: `/reservations/${whole.id}/move` },
    ]);
  });

  it("changes what the whole is made of, and lets go of what it is not", async () => {
    const r = await link("Quinta", ["Stable"]);
    // the barn is a house of its own now: its guest and the whole's do not meet
    expect(changed(r)).toEqual({
      Quinta: { opens: ["2027-06-02"] },
      Barn: { opens: ["2027-06-04"] },
    });
    expect(await open("Stable", "2027-06-03")).toBe(0);
    expect((await alerts()).filter((a) => a.state === "open")).toEqual([]);

    expect(changed(await link("Quinta", []))).toEqual({
      Stable: { opens: ["2027-06-03", "2027-06-04"] },
    });
  });

  it("refuses what cannot be, and writes nothing", async () => {
    const tried = (whole: string, parts: string[], units = 1) =>
      run((tx) =>
        combineListings({ clock }, tx, ORG, {
          ...madeOf(whole, []),
          parts: parts.map((p) => ({ partId: at(p).type, units })),
        }),
      );
    await link("Quinta", ["Barn"]);
    expect(await tried("Barn", ["Quinta"])).toEqual({
      ok: false,
      problem: "circle",
      partId: at("Quinta").type,
    });
    expect(await tried("Barn", ["Barn"])).toMatchObject({ problem: "itself" });
    // the house has one stable, not two
    expect(await tried("Quinta", ["Barn", "Stable"], 2)).toMatchObject({ problem: "never" });
    expect(await tried("Quinta", ["Stable", "Stable"])).toMatchObject({ problem: "already" });
    expect(
      await run((tx) =>
        combineListings({ clock }, tx, ORG, {
          ...madeOf("Quinta", []),
          parts: [{ partId: Id.next(), units: 1 }],
        }),
      ),
    ).toMatchObject({ problem: "unknown" });
    expect(
      await run((tx) =>
        rawRows<{ part_id: string }>(
          tx,
          sql`select part_id from room_type_part where whole_id = ${at("Quinta").type}`,
        ),
      ),
    ).toEqual([{ part_id: at("Barn").type }]);
    await link("Quinta", []);
  });
});
