import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  Id,
  TransientError,
  ValidationError,
  type ConnectivityProvider,
  type Crypto,
  type DomainEvent,
} from "@pms/core";
import { FakeProvider, withIdMap } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  drainOutbox,
  DrizzleChannelRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { activateConnection, pauseConnection, syncMappings, systemRunner } from "./channels.js";
import { askForEarlier, fetchEarlier } from "./earlier-reservations.js";
import { deriveAvailability } from "./worker/availability-derive.js";
import { processBookings } from "./worker/booking-process.js";

/** Spec 07 CH-11: what a channel had already sold when it was connected. */
let handle: DbHandle;
const ORG = Id.next();
const clock = new FakeClock("2026-10-01T09:00:00Z");
const log = createLogger({ level: "silent", service: "test" });
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 5, rules: [] });
const meta = { dedupeKey: "t", requestId: "t" };
const PLACE = Id.next();
const REMOTE = { roomType: Id.next(), plan: Id.next(), suite: Id.next() };
let account: string;
let propertyId: string;
let plan: string;
let suite: string;

type Tx = Parameters<Parameters<typeof asSystem>[2]>[0];
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const runner = () => systemRunner(handle.db, ORG);
const deps = { provider: fake, clock, log };
const repo = <T>(fn: (ch: DrizzleChannelRepository) => Promise<T>) =>
  run((tx) => fn(new DrizzleChannelRepository(tx, ORG)));

/** What was asked for since the last look. */
async function waiting(type = "channel.earlier"): Promise<DomainEvent[]> {
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 200),
  );
  return events.filter((e) => e.type === type);
}
const fetch = (e: DomainEvent, provider: ConnectivityProvider = fake) =>
  fetchEarlier({ db: handle.db, provider, clock, log }, e);
const answering = (op: "loadFutureReservations", error: Error): ConnectivityProvider =>
  new Proxy(fake, {
    get: (target, key): unknown =>
      key === op ? () => Promise.reject(error) : Reflect.get(target, key),
  });
const state = async (id: string) => {
  const c = await repo((ch) => ch.getConnection(id));
  return { state: c?.earlierState, error: c?.earlierError };
};
const problems = async (id: string) =>
  (await repo((ch) => ch.listEvents({ connectionId: id, openOnly: true }))).map((e) => [
    e.type,
    e.severity,
  ]);

async function connect(adapterCode: string, rooms: Array<[string, string]>): Promise<string> {
  const id = Id.next();
  await run(async (tx) => {
    await tx.insert(schema.channelConnection).values({
      id,
      orgId: ORG,
      propertyId,
      adapterCode,
      settings: adapterCode === "AirBNB" ? { managedIn: "channex" } : { hotel_id: id },
      state: "mapped",
      channexChannelId: adapterCode === "AirBNB" ? account : null,
    });
  });
  await map(id, rooms);
  return id;
}
const map = (id: string, rooms: Array<[string, string]>) =>
  repo((ch) =>
    ch.replaceMappings(
      id,
      rooms.map(([room, ratePlanId]) => ({ ratePlanId, roomCode: room, rateCode: room })),
      () => Id.next(),
    ),
  );
/** The listings the shared Airbnb channel holds, with the plan each one sells. */
async function listings(): Promise<Record<string, string>> {
  const held = (await fake.listChannels(PLACE, meta)).find((c) => c.id === account);
  return Object.fromEntries(
    (held?.mappings ?? []).map((m): [string, string] => [m.roomCode ?? "", m.ratePlanId]),
  );
}

beforeAll(async () => {
  handle = await createTestDb();
  await handle.db.insert(schema.organization).values({
    id: ORG,
    name: "Before Org",
    slug: "before",
    country: "PT",
    defaultCurrency: "EUR",
  });
  const made = await withTenant(handle.db, { orgId: ORG, actor: { type: "user", id: "u" } }, (tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 90,
        webhookCredentials: async () => ({ token: "tok-before", secretSealed: "s" }),
      },
      {
        title: "Casa do Poço",
        kind: "single_unit",
        currency: "EUR",
        timezone: "Europe/Lisbon",
        ratePlans: [
          { title: "Standard", baseRateMinor: 9000, minStay: 1 },
          { title: "Suite", baseRateMinor: 12000, minStay: 1 },
        ],
      },
    ),
  );
  if (!made.ok) throw made.error;
  propertyId = made.value.property.id;
  plan = made.value.ratePlans[0]!.id;
  suite = made.value.ratePlans[1]!.id;
  await run(async (tx) => {
    await tx.execute(
      sql`update property set channex_property_id = ${PLACE}, state = 'live' where id = ${propertyId}`,
    );
    await tx.execute(
      sql`update room_type set channex_room_type_id = ${REMOTE.roomType} where property_id = ${propertyId}`,
    );
    await tx.execute(
      sql`update rate_plan set channex_rate_plan_id = ${REMOTE.plan} where id = ${plan}`,
    );
    await tx.execute(
      sql`update rate_plan set channex_rate_plan_id = ${REMOTE.suite} where id = ${suite}`,
    );
  });
  const url = await fake.createAirbnbConnectionLink(
    {
      propertyIds: [PLACE],
      redirectUri: "https://app.example/cb",
      failureRedirectUri: "https://app.example/cb",
      token: "tok",
      title: "Airbnb",
    },
    meta,
  );
  account = new URL(url.url).searchParams.get("channel_id")!;
});
beforeEach(async () => {
  clock.advance({ seconds: 1 });
  await waiting();
});
afterAll(() => handle.close());

describe("reservations a channel already had (spec 07 CH-11)", () => {
  it("are asked for when Booking.com goes live, and close their nights everywhere", async () => {
    const id = await connect("BookingCom", [["R1", plan]]);
    // created on the provider's side first, so that it can hold a stay from before
    const ref = await fake.createChannel(
      { adapterCode: "BookingCom", propertyId: PLACE, settings: {}, mappings: [] },
      meta,
    );
    await repo((ch) => ch.updateConnection(id, { channexChannelId: ref.id }));
    fake.soldBefore(ref.id, {
      propertyId: PLACE,
      roomTypeId: REMOTE.roomType,
      ratePlanId: REMOTE.plan,
      arrivalDate: "2026-11-05",
      departureDate: "2026-11-07",
      days: { "2026-11-05": 9000, "2026-11-06": 9000 },
    });
    expect((await activateConnection(deps, ORG, id, runner())).activated).toBe(true);
    expect(await state(id)).toEqual({ state: "waiting", error: null });

    const [event, ...more] = await waiting();
    expect(more).toEqual([]);
    expect(await fetch(event!)).toEqual({ state: "asked" });
    expect(fake.ledger.reservationLoads.at(-1)).toEqual({ channelId: ref.id, listingId: null });
    expect(await state(id)).toEqual({ state: "asked", error: null });
    expect(await problems(id)).toEqual([]);

    const idMap = await run((tx) => new DrizzlePropertyRepository(tx, ORG).idMap(propertyId));
    await processBookings(
      { db: handle.db, provider: withIdMap(fake, idMap), clock, crypto, log },
      { orgId: ORG, propertyId, reason: "webhook" },
      "earlier",
    );
    for (const e of await waiting("booking.revision_applied"))
      await deriveAvailability(handle.db, e, log, clock.now().epochMilliseconds);
    const nights = await run((tx) =>
      rawRows<{ date: string; free: number }>(
        tx,
        sql`select date::text as date, available as free from availability_day
            where property_id = ${propertyId} and date between '2026-11-04' and '2026-11-07' order by date`,
      ),
    );
    expect(nights.map((n) => n.free)).toEqual([1, 0, 0, 1]);

    // what was sold there during a pause never reached us either
    await pauseConnection(deps, ORG, id, true, runner());
    expect(await waiting()).toEqual([]);
    clock.advance({ seconds: 1 });
    await pauseConnection(deps, ORG, id, false, runner());
    const [again] = await waiting();
    expect(await fetch(again!)).toEqual({ state: "asked" });
    // paused before the queue got to it: it is asked when it comes back
    await pauseConnection(deps, ORG, id, true, runner());
    expect(await fetch(again!)).toEqual({ state: "gone" });
  });

  it("have to be blocked by hand where a channel never hands them over, and the host is told", async () => {
    const id = await connect("Agoda", [["A1", plan]]);
    await activateConnection(deps, ORG, id, runner());
    const asked = fake.ledger.reservationLoads.length;
    const [event] = await waiting();
    expect(await fetch(event!)).toEqual({ state: "by_hand" });
    expect(fake.ledger.reservationLoads).toHaveLength(asked);
    expect(await problems(id)).toEqual([["reservations_by_hand", "p2"]]);
    const [e] = await repo((ch) => ch.listEvents({ connectionId: id, openOnly: true }));
    expect(e?.message).toContain("Agoda does not hand over reservations");
    // saying it twice helps nobody
    clock.advance({ seconds: 1 });
    await run((tx) => askForEarlier(deps, tx, ORG, id));
    await fetch((await waiting())[0]!);
    expect(await problems(id)).toHaveLength(1);

    // people compare prices on Google and book with us: nothing can be missing
    const google = await connect("GoogleHotelARI", [["G1", plan]]);
    await activateConnection(deps, ORG, google, runner());
    expect(await fetch((await waiting())[0]!)).toEqual({ state: "by_hand" });
    expect(await problems(google)).toEqual([]);
  });

  it("are asked for again while the channel does not answer, and a refusal is said until it works", async () => {
    const id = await connect("Expedia", [["E1", plan]]);
    await activateConnection(deps, ORG, id, runner());
    const [event] = await waiting();
    const down = answering("loadFutureReservations", new TransientError("channels.x: 503"));
    await expect(fetch(event!, down)).rejects.toThrow(/503/);
    expect(await state(id)).toEqual({ state: "waiting", error: null });
    clock.advance({ minutes: 31 });
    expect(await fetch(event!, down)).toEqual({ state: "refused", error: "unreachable" });
    expect(await problems(id)).toEqual([["reservations_refused", "p1"]]);

    await run((tx) => askForEarlier(deps, tx, ORG, id));
    const [again] = await waiting();
    const no = answering(
      "loadFutureReservations",
      new ValidationError("channels.load_future_reservations: hotel is closed", {}),
    );
    expect(await fetch(again!, no)).toEqual({ state: "refused", error: "hotel is closed" });
    expect(await problems(id)).toHaveLength(1);
    // it did after all: the warning goes by itself
    expect(await fetch(again!)).toEqual({ state: "asked" });
    expect(await problems(id)).toEqual([]);
  });

  it("follow the listings of a live Airbnb connection, which are linked and unlinked with a save", async () => {
    const id = await connect("AirBNB", [["1001", plan]]);
    await activateConnection(deps, ORG, id, runner());
    await fetch((await waiting())[0]!);
    expect(fake.ledger.reservationLoads.at(-1)).toEqual({ channelId: account, listingId: "1001" });
    expect(await listings()).toEqual({ "1001": REMOTE.plan });

    const save = async (rooms: Array<[string, string]>) => {
      const before = await repo((ch) => ch.listMappings(id));
      await map(id, rooms);
      clock.advance({ seconds: 1 });
      return syncMappings(deps, ORG, id, runner(), before);
    };
    // a second listing: linked at Airbnb, and only its own reservations are asked for
    expect(
      await save([
        ["1001", plan],
        ["1002", suite],
      ]),
    ).toEqual({ pushed: true });
    expect(await listings()).toEqual({ "1001": REMOTE.plan, "1002": REMOTE.suite });
    const [event, ...more] = await waiting();
    expect(more).toEqual([]);
    expect(event?.payload).toEqual({ listingIds: ["1002"] });
    const asked = fake.ledger.reservationLoads.length;
    await fetch(event!);
    expect(fake.ledger.reservationLoads.slice(asked)).toEqual([
      { channelId: account, listingId: "1002" },
    ]);
    // the first one taken off, the second one on another plan: nothing new to ask for
    await save([["1002", plan]]);
    expect(await listings()).toEqual({ "1002": REMOTE.plan });
    expect(await waiting()).toEqual([]);
  });
});
