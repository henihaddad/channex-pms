import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import {
  createProperty,
  DEFAULT_PRICING,
  FakeClock,
  Id,
  TransientError,
  ValidationError,
  type ConnectivityProvider,
  type DomainEvent,
  type OtaChannel,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  drainOutbox,
  DrizzleChannelMarkupRepository,
  DrizzleChannelRepository,
  DrizzlePricingDefaultsRepository,
  DrizzlePropertyRepository,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type MarkupLink,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { askMarkup, sendMarkup } from "./channel-markup.js";
import { activateConnection, pauseConnection, syncMappings, systemRunner } from "./channels.js";
import { memoryLease } from "./worker/lease.js";

/** Spec 06 §6.6: what each channel adds to our price, kept by the channel itself. */
let handle: DbHandle;
const ORG = Id.next();
const clock = new FakeClock("2026-10-01T09:00:00Z");
const log = createLogger({ level: "silent", service: "test" });
const fake = new FakeProvider({ seed: 9, rules: [] });
const lease = memoryLease();
const meta = { dedupeKey: "t", requestId: "t" };
const LOFT = "10000001";
const STUDIO = "10000002";
const REMOTE = { loft: "716305c4-561a-4561-a187-7f5b8aeb5920", studio: Id.next() };
let account: string;
let loft: Place;
let studio: Place;

interface Place {
  propertyId: string;
  ratePlanId: string;
  airbnb: string;
}
type Tx = Parameters<Parameters<typeof asSystem>[2]>[0];
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const runner = () => systemRunner(handle.db, ORG);
const deps = (provider: ConnectivityProvider = fake) => ({ provider, clock, log });

const markups = (propertyId: string, markupBps: Partial<Record<OtaChannel, number>>) =>
  run((tx) =>
    new DrizzlePricingDefaultsRepository(tx).save(propertyId, { ...DEFAULT_PRICING, markupBps }),
  );
const link = async (connectionId: string): Promise<MarkupLink> =>
  (await run((tx) => new DrizzleChannelMarkupRepository(tx, ORG).links())).find(
    (l) => l.connectionId === connectionId,
  )!;
/** Each asking has a moment of its own, as it has outside a test. */
const ask = async (connectionId: string, bps: number): Promise<number> => {
  clock.advance({ seconds: 1 });
  const l = await link(connectionId);
  return run((tx) => askMarkup({ clock }, tx, ORG, [l], () => bps, "maya"));
};
async function waiting(): Promise<DomainEvent[]> {
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 100),
  );
  return events.filter((e) => e.type === "channel.markup");
}
const send = (e: DomainEvent, provider: ConnectivityProvider = fake) =>
  sendMarkup({ db: handle.db, provider, clock, log, lease }, e);
/** What each listing (or room) of a remote channel adds, as the channel itself says. */
async function atChannel(channelId: string, property = REMOTE.loft) {
  const held = (await fake.listChannels(property, meta)).find((c) => c.id === channelId);
  return Object.fromEntries(
    (held?.mappings ?? []).map((m): [string, number | null] => [m.roomCode ?? "", m.markupBps]),
  );
}
const refusing = (error: Error): ConnectivityProvider =>
  new Proxy(fake, {
    get: (target, key): unknown =>
      key === "setMarkup" ? () => Promise.reject(error) : Reflect.get(target, key),
  });

async function place(title: string, remote: string, listing: string): Promise<Place> {
  const made = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "user", id: "u" } },
    async (tx) => {
      const r = await createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          webhookCredentials: async () => ({
            token: randomBytes(8).toString("hex"),
            secretSealed: "s",
          }),
        },
        {
          title,
          kind: "single_unit",
          currency: "EUR",
          timezone: "Europe/Lisbon",
          ratePlans: [{ title: "Standard", baseRateMinor: 14000, minStay: 1 }],
        },
      );
      if (!r.ok) throw r.error;
      return r.value.property.id;
    },
  );
  const ratePlanId = await run(async (tx) => {
    await tx.execute(sql`update property set channex_property_id = ${remote} where id = ${made}`);
    const d = await new DrizzlePropertyRepository(tx, ORG).get(made);
    return d!.ratePlans[0]!.id;
  });
  const airbnb = await connect(made, ratePlanId, "AirBNB", listing, {
    managedIn: "channex",
  });
  return { propertyId: made, ratePlanId, airbnb };
}

async function connect(
  propertyId: string,
  ratePlanId: string,
  adapterCode: string,
  room: string,
  settings: Record<string, unknown>,
): Promise<string> {
  const id = Id.next();
  await run(async (tx) => {
    await tx.insert(schema.channelConnection).values({
      id,
      orgId: ORG,
      propertyId,
      adapterCode,
      settings,
      state: "mapped",
      channexChannelId: adapterCode === "AirBNB" ? account : null,
    });
    await new DrizzleChannelRepository(tx, ORG).replaceMappings(
      id,
      [{ ratePlanId, roomCode: room, rateCode: adapterCode === "AirBNB" ? room : "RP1" }],
      () => Id.next(),
    );
  });
  return id;
}

beforeAll(async () => {
  handle = await createTestDb();
  await handle.db
    .insert(schema.organization)
    .values({ id: ORG, name: "Markup Org", slug: "markup", country: "PT", defaultCurrency: "EUR" });
  const url = await fake.createAirbnbConnectionLink(
    {
      propertyIds: [REMOTE.loft, REMOTE.studio],
      redirectUri: "https://app.example/cb",
      failureRedirectUri: "https://app.example/cb",
      token: "tok",
      title: "Airbnb",
    },
    meta,
  );
  account = new URL(url.url).searchParams.get("channel_id")!;
  loft = await place("Loft by the River", REMOTE.loft, LOFT);
  studio = await place("Garden Studio", REMOTE.studio, STUDIO);
});
beforeEach(async () => {
  await waiting();
});
afterAll(async () => {
  await handle.close();
});

describe("a channel's markup (spec 06 §6.6)", () => {
  it("goes along with the first prices when a listing is switched on", async () => {
    await markups(loft.propertyId, { airbnb: 1840, booking_com: 1770 });
    await activateConnection(deps(), ORG, loft.airbnb, runner());
    await activateConnection(deps(), ORG, studio.airbnb, runner());
    expect(await atChannel(account)).toEqual({ [LOFT]: 1840, [STUDIO]: 0 });
    expect((await link(loft.airbnb)).asked).toEqual({
      bps: 1840,
      takenBps: 1840,
      state: "same",
      error: null,
    });
    // nothing is left to send
    expect(await waiting()).toEqual([]);
  });

  it("changes one listing of a shared Airbnb account and leaves the others alone", async () => {
    await ask(loft.airbnb, 2000);
    expect((await link(loft.airbnb)).asked).toMatchObject({ state: "sending", takenBps: 1840 });
    const [event] = await waiting();
    expect(await send(event!)).toEqual({ sent: 1, refused: 0 });
    expect(await atChannel(account)).toEqual({ [LOFT]: 2000, [STUDIO]: 0 });
    expect((await link(loft.airbnb)).asked).toMatchObject({ state: "same", takenBps: 2000 });
  });

  it("sends the markups of several properties on one account in a single request", async () => {
    let requests = 0;
    const counting = new Proxy(fake, {
      get: (target, key): unknown => {
        const value: unknown = Reflect.get(target, key);
        if (key !== "setMarkup") return value;
        return (...args: Parameters<FakeProvider["setMarkup"]>) => {
          requests++;
          return target.setMarkup(...args);
        };
      },
    });
    await ask(loft.airbnb, 1500);
    await ask(studio.airbnb, 1200);
    const said = [];
    for (const e of await waiting()) said.push(await send(e, counting));
    expect(said).toEqual([
      { sent: 2, refused: 0 },
      { sent: 0, refused: 0 },
    ]);
    expect(requests).toBe(1);
    expect(await atChannel(account)).toEqual({ [LOFT]: 1500, [STUDIO]: 1200 });
  });

  it("puts back a listing that was mapped while the set was being written", async () => {
    const forgetful = new Proxy(fake, {
      get: (target, key): unknown => {
        const value: unknown = Reflect.get(target, key);
        if (key !== "setMarkup") return value;
        return async (...args: Parameters<FakeProvider["setMarkup"]>) => {
          const held = await target.setMarkup(...args);
          const gone = held.find((m) => m.listingId === STUDIO)!;
          await target.removeMapping({ id: account }, gone.id!, meta);
          return held.filter((m) => m !== gone);
        };
      },
    });
    await ask(loft.airbnb, 1600);
    const [event] = await waiting();
    await send(event!, forgetful);
    expect(await atChannel(account)).toEqual({ [LOFT]: 1600, [STUDIO]: 1200 });
  });

  it("keeps the markup through a pause, when Airbnb's mapping is made anew", async () => {
    await markups(loft.propertyId, { airbnb: 1600 });
    await pauseConnection(deps(), ORG, loft.airbnb, true, runner());
    expect(await atChannel(account)).toEqual({ [STUDIO]: 1200 });
    // while it is paused there is nothing to put a rule on: the new figure waits for its return
    expect((await link(loft.airbnb)).reachable).toBe(false);
    expect(await ask(loft.airbnb, 1700)).toBe(0);
    expect(await waiting()).toEqual([]);
    await markups(loft.propertyId, { airbnb: 1700 });
    await pauseConnection(deps(), ORG, loft.airbnb, false, runner());
    expect(await atChannel(account)).toEqual({ [LOFT]: 1700, [STUDIO]: 1200 });
    expect((await link(loft.airbnb)).asked).toMatchObject({ state: "same", takenBps: 1700 });
  });

  it("says what the channel answered and keeps what it still adds", async () => {
    await ask(loft.airbnb, 2500);
    const [event] = await waiting();
    const said = await send(
      event!,
      refusing(new ValidationError("channels.update: listing is not synced")),
    );
    expect(said).toEqual({ sent: 0, refused: 1 });
    expect((await link(loft.airbnb)).asked).toEqual({
      bps: 2500,
      takenBps: 1700,
      state: "refused",
      error: "listing is not synced",
    });
  });

  it("tries again while the channel is away, and says so after half an hour", async () => {
    await ask(loft.airbnb, 2500);
    const [event] = await waiting();
    const away = refusing(new TransientError("channels.update: 503"));
    await expect(send(event!, away)).rejects.toThrow("503");
    expect((await link(loft.airbnb)).asked).toMatchObject({ state: "sending" });
    clock.advance({ minutes: 31 });
    expect(await send(event!, away)).toEqual({ sent: 0, refused: 1 });
    expect((await link(loft.airbnb)).asked).toMatchObject({
      state: "refused",
      error: "unreachable",
    });
  });

  it("never sends two changes of one connection at once", async () => {
    await ask(loft.airbnb, 1000);
    const [event] = await waiting();
    await lease.acquire(`channel.mappings:${account}`, 60_000);
    await expect(send(event!)).rejects.toThrow("being changed");
    await lease.release(`channel.mappings:${account}`);
    expect(await send(event!)).toEqual({ sent: 1, refused: 0 });
  });
});

describe("a hotel channel (spec 06 §6.6)", () => {
  let booking: string;
  it("is created with the markup, and keeps it when its rooms are mapped again", async () => {
    booking = await connect(loft.propertyId, loft.ratePlanId, "BookingCom", "R1", {
      hotel_id: "1",
    });
    await markups(loft.propertyId, { booking_com: 1770 });
    await activateConnection(deps(), ORG, booking, runner());
    const { channelId } = await link(booking);
    expect(await atChannel(channelId!)).toEqual({ R1: 1770 });
    await syncMappings(deps(), ORG, booking, runner());
    expect(await atChannel(channelId!)).toEqual({ R1: 1770 });
    await ask(booking, 0);
    const [event] = await waiting();
    await send(event!);
    expect(await atChannel(channelId!)).toEqual({ R1: 0 });
  });

  it("gets no markup by surprise: one set before we could send it waits to be asked for", async () => {
    const { channelId } = await link(booking);
    await run((tx) => tx.execute(sql`delete from channel_markup where connection_id = ${booking}`));
    await markups(loft.propertyId, { booking_com: 1770 });
    // the host may have raised the prices in the extranet already
    await syncMappings(deps(), ORG, booking, runner());
    expect(await atChannel(channelId!)).toEqual({ R1: 0 });
    expect((await link(booking)).asked).toBeNull();
  });
});

describe("what a channel keeps", () => {
  it("adds up the commissions the channel reported since a day", async () => {
    const row = (id: string, ota: string, paid: number, kept: number | null, status = "new") => ({
      id,
      orgId: ORG,
      propertyId: loft.propertyId,
      channexBookingId: id,
      otaName: ota,
      status,
      arrivalDate: "2026-10-10",
      departureDate: "2026-10-12",
      currency: "EUR",
      totalAmountMinor: paid,
      otaCommissionMinor: kept,
    });
    await run(async (tx) => {
      await tx.insert(schema.booking).values([
        row(Id.next(), "Booking.com", 20_000, 3000),
        // the same channel under its other name
        row(Id.next(), "BookingCom", 10_000, 1500),
        // cancelled, or without a word about the commission: no evidence
        row(Id.next(), "Booking.com", 90_000, 1, "cancelled"),
        row(Id.next(), "AirBNB", 10_000, null),
      ]);
    });
    const sales = await run((tx) =>
      new DrizzleChannelMarkupRepository(tx, ORG).sales("2020-01-01"),
    );
    expect(sales).toEqual([
      {
        propertyId: loft.propertyId,
        channel: "booking_com",
        bookings: 2,
        paidMinor: 30_000,
        keptMinor: 4500,
      },
    ]);
  });
});
