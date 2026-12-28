import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  type StayFee,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  drainOutbox,
  DrizzleChannelRepository,
  DrizzlePricingDefaultsRepository,
  DrizzlePropertyRepository,
  DrizzleStayChargesRepository,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type ListingLink,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { askListingFees, sendListingFees } from "./listing-fees.js";

/** Spec 10 §10.2b: the fees and discounts of a property, charged the same on its Airbnb listing. */
let handle: DbHandle;
const ORG = Id.next();
const clock = new FakeClock("2026-10-01T09:00:00Z");
const log = createLogger({ level: "silent", service: "test" });
const fake = new FakeProvider({ seed: 7, rules: [] });
const LISTING = "10000001";
const REMOTE = "716305c4-561a-4561-a187-7f5b8aeb5920";
let propertyId: string;
let connectionId: string;
const run = <T>(fn: (tx: Parameters<Parameters<typeof asSystem>[2]>[0]) => Promise<T>) =>
  asSystem(handle.db, ORG, fn);

const fee = (over: Partial<StayFee> & Pick<StayFee, "kind">): StayFee => ({
  id: over.kind,
  name: null,
  amountMinor: 6000,
  per: "stay",
  includedGuests: null,
  minNights: null,
  maxNights: null,
  ...over,
});
const charge = (fees: StayFee[]) =>
  run((tx) =>
    new DrizzlePricingDefaultsRepository(tx).save(propertyId, {
      ...DEFAULT_PRICING,
      discounts: { ...DEFAULT_PRICING.discounts, weeklyBps: 1250 },
      fees,
    }),
  );
const link = async (): Promise<ListingLink> => {
  const [l] = await run((tx) => new DrizzleStayChargesRepository(tx, ORG).links([propertyId]));
  return l!;
};
/** Ask, then handle what was asked for as the worker does. */
async function ask(): Promise<number> {
  const l = await link();
  return run((tx) => askListingFees({ clock }, tx, ORG, [l], "maya"));
}
async function waiting(): Promise<DomainEvent[]> {
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 100),
  );
  return events.filter((e) => e.type === "listing.fees");
}
const send = (e: DomainEvent, provider: ConnectivityProvider = fake) =>
  sendListingFees({ db: handle.db, provider, clock, log }, e);
async function work() {
  const said = [];
  for (const e of await waiting()) said.push(await send(e));
  return said;
}
const refusing = (error: Error): ConnectivityProvider =>
  new Proxy(fake, {
    get: (target, key): unknown =>
      key === "setListingPricing" ? () => Promise.reject(error) : Reflect.get(target, key),
  });

beforeAll(async () => {
  handle = await createTestDb();
  await handle.db
    .insert(schema.organization)
    .values({ id: ORG, name: "Fees Org", slug: "fees", country: "PT", defaultCurrency: "EUR" });
  propertyId = await withTenant(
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
          title: "Loft by the River",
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
  const url = await fake.createAirbnbConnectionLink(
    {
      propertyIds: [REMOTE],
      redirectUri: "https://app.example/cb",
      failureRedirectUri: "https://app.example/cb",
      token: "tok",
      title: "Airbnb",
    },
    { dedupeKey: "t", requestId: "t" },
  );
  const channelId = new URL(url.url).searchParams.get("channel_id")!;
  await fake.mapListing(
    { id: channelId },
    { ratePlanId: "remote-plan", listingId: LISTING },
    { dedupeKey: "t", requestId: "t" },
  );
  connectionId = Id.next();
  await run(async (tx) => {
    await tx.execute(
      sql`update property set channex_property_id = ${REMOTE} where id = ${propertyId}`,
    );
    const ch = new DrizzleChannelRepository(tx, ORG);
    await ch.insertConnection({
      id: connectionId,
      propertyId,
      adapterCode: "AirBNB",
      settings: { managedIn: "channex" },
    });
    await ch.updateConnection(connectionId, { channexChannelId: channelId, state: "mapped" });
    const plan = (await new DrizzlePropertyRepository(tx, ORG).get(propertyId))!.ratePlans[0]!;
    await ch.replaceMappings(
      connectionId,
      [{ ratePlanId: plan.id, roomCode: LISTING, rateCode: LISTING }],
      () => Id.next(),
    );
  });
});
afterAll(async () => handle.close());

describe("the same fees on Airbnb", () => {
  it("waits until the listing is switched on", async () => {
    await charge([fee({ kind: "cleaning" })]);
    expect(await link()).toMatchObject({ active: false, listingIds: [LISTING], follows: null });
    expect(await ask()).toBe(0);
    await run((tx) =>
      new DrizzleChannelRepository(tx, ORG).updateConnection(connectionId, {
        isActive: true,
        state: "active",
      }),
    );
  });

  it("sends the fees and discounts, and says that they are the same", async () => {
    expect(await ask()).toBe(1);
    expect((await link()).follows).toMatchObject({ state: "sending", error: null });
    expect(await work()).toEqual([{ state: "same", sent: 1 }]);
    expect(fake.listingPricing.get(LISTING)).toMatchObject({
      defaultDailyPrice: 140,
      pricePerExtraPerson: 0,
      fees: [{ type: "PASS_THROUGH_CLEANING_FEE", amount: 60 }],
      rules: [{ type: "STAYED_AT_LEAST_X_DAYS", days: 7, percent: 12.5 }],
    });
    expect((await link()).follows).toMatchObject({ state: "same", error: null });
  });

  it("sends nothing when Airbnb already charges the same", async () => {
    clock.advance({ minutes: 1 });
    await ask();
    expect(await work()).toEqual([{ state: "same", sent: 0 }]);
  });

  it("takes only the last of two quick saves", async () => {
    clock.advance({ minutes: 1 });
    await charge([fee({ kind: "cleaning", amountMinor: 7000 })]);
    await ask();
    clock.advance({ minutes: 1 });
    await charge([fee({ kind: "cleaning", amountMinor: 7500 })]);
    await ask();
    expect(await work()).toEqual([{ state: "gone" }, { state: "same", sent: 1 }]);
    expect(fake.listingPricing.get(LISTING)?.fees[0]).toMatchObject({ amount: 75 });
  });

  it("keeps what Airbnb said when it refuses, and tries again while it cannot be reached", async () => {
    clock.advance({ minutes: 1 });
    await charge([fee({ kind: "extra_guest", amountMinor: 200, per: "night", includedGuests: 2 })]);
    await ask();
    expect(await work()).toEqual([
      {
        state: "refused",
        sent: 0,
        error: "price_per_extra_person must be at least 5",
      },
    ]);
    expect((await link()).follows).toMatchObject({
      state: "refused",
      error: "price_per_extra_person must be at least 5",
    });

    clock.advance({ minutes: 1 });
    await charge([fee({ kind: "pet", amountMinor: 1500 })]);
    await ask();
    const [e] = await waiting();
    await expect(send(e!, refusing(new TransientError("503")))).rejects.toThrow("503");
    expect((await link()).follows?.state).toBe("sending");
    clock.advance({ minutes: 31 });
    expect(await send(e!, refusing(new TransientError("503")))).toMatchObject({
      state: "refused",
      error: "unreachable",
    });
    // asked again since: what the first sending hears no longer counts
    await ask();
    expect(await send(e!, refusing(new ValidationError("no")))).toEqual({ state: "gone" });
  });

  it("leaves Airbnb alone once the host takes it over again", async () => {
    await run((tx) => new DrizzleStayChargesRepository(tx, ORG).leave([connectionId]));
    expect(await work()).toEqual([{ state: "gone" }]);
    expect((await link()).follows).toBeNull();
  });

  it("reads every place with its charges and its middle price", async () => {
    const [p] = await run((tx) =>
      new DrizzleStayChargesRepository(tx, ORG).places(clock.today("Europe/Lisbon").toString()),
    );
    expect(p).toMatchObject({
      propertyId,
      title: "Loft by the River",
      currency: "EUR",
      nightMinor: 14000,
      bookable: false,
      taxes: { vatBps: 0, cityTaxMaxNights: null },
      pricing: { discounts: { weeklyBps: 1250 }, fees: [{ kind: "pet", amountMinor: 1500 }] },
    });
  });
});
