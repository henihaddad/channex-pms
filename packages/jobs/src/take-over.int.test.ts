import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createProperty,
  initialProvisioning,
  type AvailabilityEntry,
  type RemoteListingCalendar,
  type RestrictionEntry,
  type RestrictionValues,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import {
  DrizzleAriStore,
  DrizzleBookingRulesRepository,
  DrizzleChannelRepository,
  DrizzlePricingDefaultsRepository,
  DrizzlePropertyRepository,
  rawRows,
  sql,
} from "@pms/db";
import { availKey, rateKey } from "@pms/sync";
import { reopenProvisioningForPlans, runProvisioning } from "./provisioning.js";
import { calendarOfListing, fillCalendar } from "./take-over.js";
import { Bench } from "./testing/bench.js";

/** Spec 05 §5.3a: a listing that lived elsewhere before, from the first look to its first sale here. */
let bench: Bench;
beforeAll(async () => {
  bench = await Bench.open("moved", 31);
});
afterAll(() => bench.close());

const meta = { dedupeKey: "t", requestId: "t" };
/** What went to Channex since the test began. */
let prices: RestrictionEntry[] = [];
let rooms: AvailabilityEntry[] = [];
let order: string[] = [];
beforeEach(async () => {
  await bench.startAgain();
  [prices, rooms, order] = [[], [], []];
  const { fake } = bench;
  fake.pushRatesAndRestrictions = async (b, m) => {
    prices.push(...b.entries);
    order.push("prices");
    return FakeProvider.prototype.pushRatesAndRestrictions.call(fake, b, m);
  };
  fake.pushAvailability = async (b, m) => {
    rooms.push(...b.entries);
    order.push("rooms");
    return FakeProvider.prototype.pushAvailability.call(fake, b, m);
  };
});

type Seed = Parameters<Bench["fake"]["seedRemoteProperty"]>[0];
interface There {
  id: string;
  /** By title. */
  room: (title: string) => string;
  plan: (title: string) => string;
}
async function there(
  title: string,
  roomTypes: Seed["roomTypes"],
  settings: Seed["settings"] = { state_length: 500 },
): Promise<There> {
  const id = await bench.fake.seedRemoteProperty({
    ...{ title, currency: "EUR", timezone: "Europe/Lisbon", settings, roomTypes },
    address: { city: "Lisboa", country: "PT" },
  });
  const all = await bench.fake.importProperty({ id }, meta);
  // the first of that name
  const by = (list: Array<{ id: string; title: string }>) => (t: string) =>
    list.find((x) => x.title === t)!.id;
  return { id, room: by(all.roomTypes), plan: by(all.ratePlans) };
}
/** The calendar over there, night by night from today. */
function calendar(
  p: There,
  [room, ...plans]: [string, ...string[]],
  nights: number,
  of: (n: number) => { rooms: number } & RestrictionValues,
): void {
  const { ari } = bench.fake.ledger;
  for (let n = 0; n < nights; n += 1) {
    const { rooms: free, ...values } = of(n);
    ari.availability.set(availKey(p.room(room), bench.night(n)), free);
    for (const plan of plans) ari.restrictions.set(rateKey(p.plan(plan), bench.night(n)), values);
  }
}
const stayThere = (
  p: There,
  room: string,
  plan: string,
  from: number,
  to: number,
  ota?: string,
) => {
  const nights = Array.from({ length: to - from }, (_, i) => bench.night(from + i));
  return bench.fake.emitBooking({
    ...{ propertyId: p.id, roomTypeId: p.room(room), ratePlanId: p.plan(plan) },
    ...{ arrivalDate: bench.night(from), departureDate: bench.night(to) },
    days: Object.fromEntries(nights.map((d) => [d, 10_000])),
    ...(ota ? { otaName: ota } : {}),
  });
};

interface Night {
  date: string;
  rate: number | null;
  min_stay: number | null;
  stop: boolean;
  state: string;
  source: string;
  free: number;
}
/** Our own calendar, by the number of the night. */
async function ours(propertyId: string, plan?: string): Promise<Night[]> {
  return bench.inOrg((tx) =>
    rawRows<Night>(
      tx,
      sql`select rd.date::text, (rd.values->>'rate')::int as rate, (rd.values->>'minStay')::int as min_stay,
            coalesce((rd.values->>'stopSell')::boolean, false) as stop, rd.sync_state as state, rd.source, ad.available as free
          from rate_day rd join rate_plan rp on rp.id = rd.rate_plan_id
          join availability_day ad on ad.room_type_id = rp.room_type_id and ad.date = rd.date
          where rd.property_id = ${propertyId} and (${plan ?? null}::uuid is null or rp.id = ${plan ?? null}::uuid)
          order by rd.date`,
    ),
  );
}
const alerts = (propertyId: string) =>
  bench.inOrg((tx) =>
    rawRows<{ type: string; params: unknown }>(
      tx,
      sql`select type, params from alert where property_id = ${propertyId} and state = 'open' order by type`,
    ),
  );
const stays = (propertyId: string) =>
  bench.inOrg((tx) =>
    rawRows<{ arrival: string; status: string }>(
      tx,
      sql`select arrival_date::text as arrival, status from booking where property_id = ${propertyId} order by arrival_date`,
    ),
  );
const stateOf = (propertyId: string) =>
  bench.inOrg((tx) => new DrizzlePropertyRepository(tx, bench.orgId).get(propertyId));
const rulesOf = async (propertyId: string) =>
  (await bench.inOrg((tx) =>
    new DrizzleBookingRulesRepository(tx, bench.orgId).forPlace(propertyId),
  ))!.rules;

describe("a property that is on Channex already", () => {
  it("comes with its prices, closed nights, reservations and channels", async () => {
    const flat = await there("Casa do Largo", [
      { title: "Apartment", countOfRooms: 1, ratePlans: ["Standard"] },
    ]);
    // booked from the 10th to the 13th, closed by hand on the 20th and 21st
    const taken = new Set([10, 11, 12, 20, 21]);
    calendar(flat, ["Apartment", "Standard"], 500, (n) => ({
      ...{ rooms: taken.has(n) ? 0 : 1, rate: 12_000 + n, minStay: n % 7 === 5 ? 3 : 2 },
    }));
    const before = structuredClone(bench.fake.ledger.ari.restrictions);
    // one the program before us has confirmed, and one that nobody has yet
    bench.fake.acknowledgeElsewhere(stayThere(flat, "Apartment", "Standard", 10, 12));
    stayThere(flat, "Apartment", "Standard", 12, 13);
    await bench.fake.createChannel(
      {
        ...{ adapterCode: "BookingCom", propertyId: flat.id, settings: { hotel_id: "77" } },
        mappings: [
          { ratePlanId: flat.plan("Standard"), roomCode: "11", rateCode: "22", markupBps: 1_500 },
        ],
      },
      meta,
    );

    const home = await bench.adopt(flat.id);
    const place = (await stateOf(home.propertyId))!;
    expect(place.property).toMatchObject({
      ...{ title: "Casa do Largo", state: "live", kind: "single_unit", timezone: "Europe/Lisbon" },
    });

    const nights = await ours(home.propertyId);
    expect(nights).toHaveLength(730);
    // the prices and stays it has there
    expect(nights.slice(0, 500).map((n) => n.rate)).toEqual(
      Array.from({ length: 500 }, (_, n) => 12_000 + n),
    );
    expect([nights[4]!.min_stay, nights[5]!.min_stay]).toEqual([2, 3]);
    // a guest is in it on three nights, and two are closed the way the calendar closes them
    expect(nights.flatMap((n, i) => (n.free === 0 ? [i] : []))).toEqual([10, 11, 12]);
    expect(nights.flatMap((n, i) => (n.stop ? [i] : []))).toEqual([20, 21]);
    expect((await stays(home.propertyId)).map((s) => s.arrival)).toEqual([
      bench.night(10),
      bench.night(12),
    ]);
    // a calendar that rolls on does so here: last year's price for the nights nobody had yet
    expect(nights[600]!.rate).toBe(nights[600 - 364]!.rate);
    expect((await rulesOf(home.propertyId)).windowMonths).toBe(16);

    // nothing that is there already went out again: of the first 500 nights only the closed ones
    const sent = prices.flatMap((e) => (e.dateFrom < bench.night(500) ? [e.dateFrom] : []));
    expect(new Set(sent)).toEqual(new Set([bench.night(20), bench.night(21)]));
    for (const n of [0, 5, 10, 499]) {
      const key = rateKey(flat.plan("Standard"), bench.night(n));
      expect(bench.fake.ledger.ari.restrictions.get(key)).toEqual(before.get(key));
    }

    // its channel is known here, with what it adds to the price, and is asked for what it had sold
    const [channel] = await bench.inOrg((tx) =>
      new DrizzleChannelRepository(tx, bench.orgId).listConnections(home.propertyId),
    );
    expect(channel).toMatchObject({ adapterCode: "BookingCom", state: "active" });
    const pricing = await bench.inOrg((tx) =>
      new DrizzlePricingDefaultsRepository(tx).get(home.propertyId),
    );
    expect(pricing.markupBps).toEqual({ booking_com: 1_500 });
    expect(bench.fake.ledger.reservationLoads.map((l) => l.channelId)).toContain(
      channel!.channexChannelId,
    );
    // nobody else gets its bookings first: these are only what it had
    expect(await alerts(home.propertyId)).toEqual([]);
  });

  it("puts a night on sale again when it turns out that a guest had it, and they cancel", async () => {
    const loft = await there("Loft", [{ title: "Loft", countOfRooms: 1, ratePlans: ["Standard"] }]);
    calendar(loft, ["Loft", "Standard"], 500, (n) => ({
      ...{ rooms: n === 8 || n === 9 ? 0 : 1, rate: 9_000, minStay: 1 },
    }));
    const home = await bench.adopt(loft.id);
    expect((await ours(home.propertyId)).slice(7, 10).map((n) => n.stop)).toEqual([
      ...[false, true, true],
    ]);

    const late = stayThere(loft, "Loft", "Standard", 8, 9);
    await bench.fake.flushWebhooks();
    await bench.work();
    const [, eighth, ninth] = (await ours(home.propertyId)).slice(7, 10);
    // the guest's night was full, not closed; the one after it nobody has claimed
    expect([eighth!.free, eighth!.stop, ninth!.free, ninth!.stop]).toEqual([0, false, 1, true]);

    bench.fake.cancelBooking(late.bookingId);
    await bench.fake.flushWebhooks();
    await bench.work();
    const { ari } = bench.fake.ledger;
    expect(ari.availability.get(availKey(loft.room("Loft"), bench.night(8)))).toBe(1);
    expect(ari.restrictions.get(rateKey(loft.plan("Standard"), bench.night(8)))).toMatchObject({
      ...{ rate: 9_000, stopSell: false },
    });
    expect(ari.restrictions.get(rateKey(loft.plan("Standard"), bench.night(9)))).toMatchObject({
      stopSell: true,
    });
  });

  it("goes on by itself here: no plan follows another there, and no night closes by itself", async () => {
    const inn = await there(
      "Pousada",
      [
        {
          ...{ title: "Double", countOfRooms: 3 },
          ratePlans: [
            "Flexible",
            {
              ...{ title: "Non-refundable", parent: "Flexible" },
              follows: { kind: "percent", direction: "decrease", value: 1_000 },
            },
          ],
        },
        // two of one name, and one that nobody has given a rate
        { title: "Suite", countOfRooms: 1, ratePlans: ["Suite rate"] },
        { title: "Suite", countOfRooms: 1, occAdults: 4, ratePlans: [] },
      ],
      { state_length: 500, max_day_advance: 180, cut_off_time: "18:00:00", cut_off_days: 0 },
    );
    calendar(inn, ["Double", "Flexible"], 500, (n) => ({
      // one double is kept back for a fortnight
      ...{ rooms: n < 14 ? 2 : 3, rate: 10_000, minStay: 1 },
    }));
    calendar(inn, ["Double", "Non-refundable"], 500, (n) => ({
      ...{ rooms: n < 14 ? 2 : 3, rate: 9_000, minStay: 1 },
    }));
    calendar(inn, ["Suite", "Suite rate"], 500, () => ({ rooms: 1, rate: 30_000, minStay: 2 }));

    const { propertyId } = await bench.adopt(inn.id);
    const place = (await stateOf(propertyId))!;
    expect(place.property.state).toBe("live");
    expect(place.roomTypes.map((r) => r.title).sort()).toEqual(["Double", "Suite", "Suite 2"]);
    const plan = (title: string) => place.ratePlans.find((p) => p.title === title)!;
    expect(plan("Non-refundable").parentRatePlanId).toBe(plan("Flexible").id);

    // there nothing works by itself any more: our own rules close what the settings closed
    expect(bench.fake.ledger.detachedPlans).toContain(inn.plan("Non-refundable"));
    expect(bench.fake.ledger.propertySettings.filter((s) => s.propertyId === inn.id)).toEqual([
      {
        propertyId: inn.id,
        settings: {
          ...{ state_length: 730, max_day_advance: null, cut_off_time: null, cut_off_days: null },
        },
      },
    ]);
    expect(await rulesOf(propertyId)).toMatchObject({
      ...{ noticeDays: 0, noticeUntil: 18, windowMonths: 6 },
    });

    // two doubles on sale for a fortnight, as there, and the third after it
    const doubles = await ours(propertyId, plan("Flexible").id);
    expect([doubles[3]!.free, doubles[13]!.free, doubles[14]!.free]).toEqual([2, 2, 3]);
    expect(doubles.some((n) => n.stop)).toBe(false);
    // a room nobody has given a rate has nothing on sale, and no price we made up
    const bare = place.roomTypes.find((r) => r.title === "Suite 2")!;
    expect(place.ratePlans.some((p) => p.roomTypeId === bare.id)).toBe(false);
  });

  it("makes no price up for a property without a rate, and says that nothing is on sale", async () => {
    const bare = await there("Cabana", [{ title: "Cabana", countOfRooms: 1, ratePlans: [] }]);
    const { propertyId } = await bench.adopt(bare.id);
    const nights = await ours(propertyId);
    expect(nights).toHaveLength(730);
    expect(nights.every((n) => n.stop && n.rate === null)).toBe(true);
    // the rate it has here is there now, closed
    const { ratePlans } = await bench.fake.importProperty({ id: bare.id }, meta);
    expect(ratePlans).toHaveLength(1);
    const night = rateKey(ratePlans[0]!.id, bench.night(30));
    expect(bench.fake.ledger.ari.restrictions.get(night)).toMatchObject({ stopSell: true });
    expect(await alerts(propertyId)).toEqual([
      { type: "calendar_ended", params: { place: "Cabana" } },
    ]);
  });

  it("closes what comes after a calendar that stopped, and says where", async () => {
    const barn = await there("Celeiro", [
      { title: "Celeiro", countOfRooms: 1, ratePlans: ["Standard"] },
    ]);
    calendar(barn, ["Celeiro", "Standard"], 500, (n) => ({
      ...{ rooms: n < 90 ? 1 : 0, rate: 8_000, minStay: 1 },
    }));
    const { propertyId } = await bench.adopt(barn.id);
    const nights = await ours(propertyId);
    expect(nights.findIndex((n) => n.stop)).toBe(90);
    expect(nights.slice(90).every((n) => n.stop)).toBe(true);
    expect(await alerts(propertyId)).toEqual([
      { type: "calendar_ended", params: { place: "Celeiro", last: bench.night(89) } },
    ]);

    // it is over once somebody opens a later night
    const { ratePlans } = (await stateOf(propertyId))!;
    await bench.inOrg((tx) =>
      new DrizzleAriStore(tx).setRate(
        ...([propertyId, bench.orgId, ratePlans[0]!.id, bench.night(120)] as const),
        { stopSell: false },
        "manual",
      ),
    );
    await bench.runOnTime("alerts.compute");
    expect(await alerts(propertyId)).toEqual([]);
  });

  it("opens the prices and the closed nights before the rooms", async () => {
    const hut = await there("Cabana do Rio", [
      { title: "Cabana do Rio", countOfRooms: 1, ratePlans: ["Standard"] },
    ]);
    calendar(hut, ["Cabana do Rio", "Standard"], 500, () => ({
      ...{ rooms: 1, rate: 8_000, minStay: 1 },
    }));
    await bench.adopt(hut.id);
    expect(order[0]).toBe("prices");
  });

  it("is taken over once: a rate added later is set up like anywhere else", async () => {
    const nook = await there("Recanto", [
      { title: "Recanto", countOfRooms: 1, ratePlans: ["Standard"] },
    ]);
    calendar(nook, ["Recanto", "Standard"], 500, () => ({ rooms: 1, rate: 7_000, minStay: 1 }));
    const { propertyId, room } = await bench.adopt(nook.id);
    // changed here since: what Channex still had then is not asked for again
    await bench.inOrg(async (tx) => {
      const place = (await new DrizzlePropertyRepository(tx, bench.orgId).get(propertyId))!;
      await new DrizzleAriStore(tx).setRate(
        ...([propertyId, bench.orgId, place.ratePlans[0]!.id, bench.night(40)] as const),
        { rate: 9_900 },
        "manual",
      );
      await tx.execute(
        sql`insert into rate_plan (id, org_id, property_id, room_type_id, title, currency)
            values (gen_random_uuid(), ${bench.orgId}, ${propertyId}, ${room}, 'Weekly', 'EUR')`,
      );
      await reopenProvisioningForPlans(tx, bench.orgId, propertyId);
    });
    const settings = bench.fake.ledger.propertySettings.length;
    await runProvisioning(
      { ...bench.worker, callbackBase: "https://pms.example" },
      { orgId: bench.orgId, propertyId },
    );
    await bench.work();
    const place = (await stateOf(propertyId))!;
    expect(place.property.state).toBe("live");
    expect(place.ratePlans.find((p) => p.title === "Weekly")!.channexRatePlanId).toBeTruthy();
    const standard = place.ratePlans.find((p) => p.title === "Standard")!.id;
    expect((await ours(propertyId, standard))[40]!.rate).toBe(9_900);
    expect(bench.fake.ledger.propertySettings).toHaveLength(settings);
  });

  it("starts again where it broke off, and leaves nothing half done", async () => {
    const mill = await there("Moinho", [
      { title: "Moinho", countOfRooms: 1, ratePlans: ["Standard"] },
    ]);
    calendar(mill, ["Moinho", "Standard"], 500, () => ({ rooms: 1, rate: 11_000, minStay: 1 }));
    // Channex answers for the nights, and not for the channels
    const { fake } = bench;
    const once = fake.listChannels.bind(fake);
    fake.listChannels = async () => {
      fake.listChannels = once;
      throw new Error("channex is away");
    };
    await expect(bench.adopt(mill.id)).rejects.toThrow("away");
    const [row] = await bench.inOrg((tx) =>
      rawRows<{ id: string; nights: number }>(
        tx,
        sql`select p.id, (select count(*)::int from rate_day rd where rd.property_id = p.id) as nights
            from property p where p.title = 'Moinho'`,
      ),
    );
    expect(row!.nights).toBe(0);
    await bench.settle(row!.id);
    expect((await stateOf(row!.id))!.property.state).toBe("live");
    expect((await ours(row!.id))[100]!.rate).toBe(11_000);
  });
});

describe("a listing read from Airbnb", () => {
  it("has the calendar it has there, and nothing of it is made up", async () => {
    const days: RemoteListingCalendar["days"] = Array.from({ length: 366 }, (_, n) => ({
      date: bench.night(n),
      // Airbnb closes a night for a guest and for the host in the same way
      available: n !== 6 && n !== 7,
      price: n === 30 ? null : 85.5,
      minNights: 2,
      maxNights: 28,
    }));
    const propertyId = await bench.inOrg(async (tx) => {
      const repo = new DrizzlePropertyRepository(tx, bench.orgId);
      const made = await createProperty(
        {
          ...{ repo, clock: bench.clock, orgId: bench.orgId, horizonDays: 0 },
          webhookCredentials: async () => ({
            token: "airbnb-token",
            secretSealed: await bench.crypto.seal("secret"),
          }),
        },
        {
          ...{ title: "Studio", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
          ratePlans: [{ title: "Standard", baseRateMinor: 0 }],
        },
      );
      if (!made.ok) throw made.error;
      const { property, roomTypes, ratePlans } = made.value;
      await repo.saveProvisioning(property.id, initialProvisioning());
      await fillCalendar(
        ...([tx, bench.orgId, property.id, bench.nowMs()] as const),
        calendarOfListing(
          { currency: "EUR", days },
          { aheadDays: null, noticeDays: 1, noticeUntil: null, gapNights: 1 },
          { roomTypeId: roomTypes[0]!.id, ratePlanId: ratePlans[0]!.id },
        ),
      );
      return property.id;
    });
    const home = await bench.settle(propertyId);
    const nights = await ours(propertyId);
    expect(nights[5]).toMatchObject({ rate: 8_550, min_stay: 2, stop: false });
    // closed there, or without a price: closed here
    expect(nights.slice(0, 366).flatMap((n, i) => (n.stop ? [i] : []))).toEqual([6, 7, 30]);
    expect(nights[364 + 6]).toMatchObject({ rate: 8_550, stop: false });
    // how late, how far ahead and how close together guests may book, as its settings have it
    expect(await rulesOf(propertyId)).toMatchObject({
      ...{ noticeDays: 1, gapNights: 1, windowMonths: 12 },
    });
    // all of it is new to Channex
    const { ari } = bench.fake.ledger;
    expect(ari.restrictions.get(rateKey(home.remote.plan, bench.night(5)))).toMatchObject({
      ...{ rate: 8_550, stopSell: false },
    });
    expect(ari.restrictions.get(rateKey(home.remote.plan, bench.night(6)))).toMatchObject({
      stopSell: true,
    });
    expect(await alerts(propertyId)).toEqual([]);
  });
});
