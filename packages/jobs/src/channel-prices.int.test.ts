import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Id, markupStanding, ValidationError, type OtaChannel } from "@pms/core";
import {
  DrizzleChannelPriceRepository,
  DrizzleChannelRepository,
  DrizzlePricingDefaultsRepository,
} from "@pms/db";
import { takesPrices } from "./channel-markup.js";
import { pushChannelPrices } from "./channel-prices.js";
import { activateConnection, pauseConnection, syncMappings, systemRunner } from "./channels.js";
import { openTestHouse, type Listing } from "./house.fixtures.js";
import { memoryLease } from "./worker/lease.js";

/** Prices on each channel (spec 06 §6.6a): what the host adds is what the channel has. */
let h: Awaited<ReturnType<typeof openTestHouse>>;

beforeAll(async () => {
  h = await openTestHouse("channel-prices");
});
afterAll(() => h.close());
afterEach(() => {
  vi.restoreAllMocks();
  h.fake.plan.rules.splice(0);
});

const cd = () => ({
  db: h.handle.db,
  provider: h.fake,
  clock: h.clock,
  log: h.log,
  sleep: () => Promise.resolve(),
});
const runner = () => systemRunner(h.handle.db, h.ORG);
const push = () => pushChannelPrices(cd(), h.ORG);

const wants = (listing: Listing, channel: OtaChannel, bps: number) =>
  h.run((tx) =>
    new DrizzleChannelPriceRepository(tx, h.ORG).setMarkups([
      { propertyId: listing.propertyId, channel, bps },
    ]),
  );

async function connect(
  listing: Listing,
  adapterCode: string,
  o: { channelId?: string; settings?: Record<string, unknown>; code?: string } = {},
): Promise<string> {
  const id = Id.next();
  const code = o.code ?? "R1";
  await h.run(async (tx) => {
    const ch = new DrizzleChannelRepository(tx, h.ORG);
    await ch.insertConnection({
      id,
      propertyId: listing.propertyId,
      adapterCode,
      settings: o.settings ?? { hotel_id: "1" },
    });
    await ch.updateConnection(id, {
      state: "mapped",
      ...(o.channelId ? { channexChannelId: o.channelId } : {}),
    });
    await ch.replaceMappings(
      id,
      [{ ratePlanId: listing.ratePlanId, roomCode: code, rateCode: code, occupancy: 2 }],
      () => Id.next(),
    );
  });
  return id;
}
const activate = (id: string) => activateConnection(cd(), h.ORG, id, runner());
const connection = async (id: string) =>
  (await h.run((tx) => new DrizzleChannelPriceRepository(tx, h.ORG).connections())).find(
    (c) => c.id === id,
  )!;
/** What the provider adds on this connection, per rate plan. */
const onChannel = async (id: string) => h.fake.markupsOf((await connection(id)).channexChannelId!);
const events = (id: string) =>
  h.run((tx) =>
    new DrizzleChannelRepository(tx, h.ORG).listEvents({ connectionId: id, openOnly: true }),
  );

describe("a markup reaches its channel (spec 06 §6.6a)", () => {
  it("a new connection starts with it, and nothing is left to send", async () => {
    const loft = await h.newListing();
    await wants(loft, "booking_com", 1_835);
    const id = await connect(loft, "BookingCom");
    expect((await activate(id)).activated).toBe(true);
    expect(await onChannel(id)).toEqual({ [loft.ratePlanId]: 1_835 });
    expect(await connection(id)).toMatchObject({ wantedBps: 1_835, sentBps: 1_835, problem: null });
    const before = h.fake.ledger.channelMarkups.length;
    expect(await push()).toEqual({ sent: 0, failed: 0 });
    expect(h.fake.ledger.channelMarkups).toHaveLength(before);
  });

  it("a change is sent once, and taking it away is sent too", async () => {
    const loft = await h.newListing();
    const id = await connect(loft, "BookingCom");
    await activate(id);
    expect(await connection(id)).toMatchObject({ wantedBps: 0, sentBps: 0 });

    await wants(loft, "booking_com", 1_200);
    expect(await push()).toEqual({ sent: 1, failed: 0 });
    expect(await onChannel(id)).toEqual({ [loft.ratePlanId]: 1_200 });
    expect(await push()).toEqual({ sent: 0, failed: 0 });

    h.clock.advance("PT1H");
    await wants(loft, "booking_com", 0);
    expect(await push()).toEqual({ sent: 1, failed: 0 });
    expect(await onChannel(id)).toEqual({ [loft.ratePlanId]: 0 });
    expect(await connection(id)).toMatchObject({
      sentBps: 0,
      sentAt: h.clock.now().toString(),
    });
  });

  it("a number saved before prices were sent from here waits for the host's word", async () => {
    const loft = await h.newListing();
    const spec = { propertyId: loft.propertyId, adapterCode: "BookingCom", settings: {} };
    const made = await h.fake.createChannel(
      { ...spec, mappings: [{ ratePlanId: loft.ratePlanId, roomCode: "R1", rateCode: "R1" }] },
      { dedupeKey: "old", requestId: "old" },
    );
    const id = await connect(loft, "BookingCom", { channelId: made.id });
    await h.run(async (tx) => {
      await new DrizzleChannelRepository(tx, h.ORG).updateConnection(id, { state: "active" });
      const pricing = new DrizzlePricingDefaultsRepository(tx);
      await pricing.save(loft.propertyId, {
        ...(await pricing.get(loft.propertyId)),
        markupBps: { booking_com: 1_200 },
      });
    });
    // it may stand in the channel's own extranet by now: sent on top, the fee would count twice
    expect(await push()).toEqual({ sent: 0, failed: 0 });
    const before = await connection(id);
    expect(before).toMatchObject({ wantedBps: 1_200, sentBps: null, sentAt: null });
    expect(markupStanding(before, before.problem, takesPrices(before))).toBe("unconfirmed");
    const update = vi.spyOn(h.fake, "updateChannel");
    await syncMappings(cd(), h.ORG, id, runner());
    expect(update.mock.calls[0]![1].mappings![0]).not.toHaveProperty("markupBps");
    // the host sends it from the page
    await wants(loft, "booking_com", 1_200);
    expect(await push()).toEqual({ sent: 1, failed: 0 });
    expect(await onChannel(id)).toEqual({ [loft.ratePlanId]: 1_200 });
  });

  it("does not send to a channel that is not sold on yet, but does to a paused one", async () => {
    const loft = await h.newListing();
    const id = await connect(loft, "BookingCom");
    await wants(loft, "booking_com", 900);
    expect(await push()).toEqual({ sent: 0, failed: 0 });
    await activate(id);
    await pauseConnection(cd(), h.ORG, id, true, runner());
    await wants(loft, "booking_com", 1_100);
    expect(await push()).toEqual({ sent: 1, failed: 0 });
    expect(await onChannel(id)).toEqual({ [loft.ratePlanId]: 1_100 });
  });

  it("replaced mappings keep the markup", async () => {
    const loft = await h.newListing();
    await wants(loft, "booking_com", 1_500);
    const id = await connect(loft, "BookingCom");
    await activate(id);
    await h.run((tx) =>
      new DrizzleChannelRepository(tx, h.ORG).replaceMappings(
        id,
        [{ ratePlanId: loft.ratePlanId, roomCode: "R9", rateCode: "R9", occupancy: 2 }],
        () => Id.next(),
      ),
    );
    const update = vi.spyOn(h.fake, "updateChannel");
    expect(await syncMappings(cd(), h.ORG, id, runner())).toEqual({ pushed: true });
    expect(update.mock.calls[0]![1].mappings).toEqual([
      expect.objectContaining({ roomCode: "R9", markupBps: 1_500 }),
    ]);
  });
});

describe("one Airbnb account, many listings", () => {
  it("sends the listings of one account in one call, each with its own markup", async () => {
    const [a, b] = [await h.newListing(), await h.newListing()];
    const link = await h.fake.createAirbnbConnectionLink(
      {
        propertyIds: [a.propertyId, b.propertyId],
        redirectUri: "https://pms.example/back",
        failureRedirectUri: "https://pms.example/failed",
        token: "t",
        title: "Ana's Airbnb",
      },
      { dedupeKey: "l", requestId: "l" },
    );
    const channelId = new URL(link.url).searchParams.get("channel_id")!;
    const settings = { managedIn: "channex" };
    const ids = [
      await connect(a, "AirBNB", { channelId, settings, code: "A1" }),
      await connect(b, "AirBNB", { channelId, settings, code: "B1" }),
    ];
    await wants(a, "airbnb", 1_000);
    for (const id of ids) expect((await activate(id)).activated).toBe(true);
    // made with its markup, so nothing has to follow
    expect(await onChannel(ids[0]!)).toEqual({ [a.ratePlanId]: 1_000, [b.ratePlanId]: 0 });

    await wants(a, "airbnb", 1_835);
    await wants(b, "airbnb", 500);
    const before = h.fake.ledger.channelMarkups.length;
    expect(await push()).toEqual({ sent: 2, failed: 0 });
    expect(h.fake.ledger.channelMarkups).toHaveLength(before + 1);
    expect(await onChannel(ids[0]!)).toEqual({ [a.ratePlanId]: 1_835, [b.ratePlanId]: 500 });

    // a paused listing has no mapping: its price waits, and comes with it when it is back
    await pauseConnection(cd(), h.ORG, ids[1]!, true, runner());
    await wants(b, "airbnb", 700);
    expect(await push()).toEqual({ sent: 0, failed: 0 });
    expect(await connection(ids[1]!)).toMatchObject({ wantedBps: 700, sentBps: 500 });
    await pauseConnection(cd(), h.ORG, ids[1]!, false, runner());
    expect(await onChannel(ids[1]!)).toEqual({ [a.ratePlanId]: 1_835, [b.ratePlanId]: 700 });
    expect(await connection(ids[1]!)).toMatchObject({ wantedBps: 700, sentBps: 700 });
  });
});

describe("when a channel does not take it", () => {
  async function selling(): Promise<{ listing: Listing; id: string }> {
    const listing = await h.newListing();
    const id = await connect(listing, "BookingCom");
    await activate(id);
    return { listing, id };
  }

  it("an outage is tried again by itself", async () => {
    const { listing, id } = await selling();
    await wants(listing, "booking_com", 1_000);
    h.fake.plan.rules.push({ op: "channels.markup", fault: "outage", times: 1 });
    expect(await push()).toEqual({ sent: 0, failed: 1 });
    expect((await connection(id)).problem).toMatchObject({ kind: "unreachable", wantedBps: 1_000 });
    expect(await events(id)).toHaveLength(0);
    expect(await push()).toEqual({ sent: 1, failed: 0 });
    expect(await connection(id)).toMatchObject({ sentBps: 1_000, problem: null });
  });

  it("a refusal is told once and not repeated, until the value changes", async () => {
    const { listing, id } = await selling();
    await wants(listing, "booking_com", 1_000);
    const refuse = vi
      .spyOn(h.fake, "setChannelMarkups")
      .mockRejectedValue(new ValidationError("derived_option is not supported"));
    expect(await push()).toEqual({ sent: 0, failed: 1 });
    expect(await push()).toEqual({ sent: 0, failed: 0 });
    expect(refuse).toHaveBeenCalledTimes(1);
    expect(await connection(id)).toMatchObject({
      sentBps: 0,
      problem: { kind: "refused", message: "derived_option is not supported", wantedBps: 1_000 },
    });
    const [told] = await events(id);
    expect(told).toMatchObject({ type: "markup_refused", severity: "p2" });
    expect(told!.message).toContain("derived_option is not supported");

    await wants(listing, "booking_com", 1_100);
    expect(await push()).toEqual({ sent: 0, failed: 1 });
    expect(await events(id)).toHaveLength(1);
    refuse.mockRestore();
    // "try again" forgets the refusal
    await h.run((tx) => new DrizzleChannelPriceRepository(tx, h.ORG).markProblem(id, null));
    expect(await push()).toEqual({ sent: 1, failed: 0 });
    expect(await onChannel(id)).toEqual({ [listing.ratePlanId]: 1_100 });
  });

  it("a rate plan the channel does not list yet is named and tried again", async () => {
    const { listing, id } = await selling();
    await wants(listing, "booking_com", 800);
    vi.spyOn(h.fake, "setChannelMarkups").mockResolvedValueOnce({ missing: [listing.ratePlanId] });
    expect(await push()).toEqual({ sent: 0, failed: 1 });
    expect((await connection(id)).problem?.kind).toBe("not_mapped");
    expect(await push()).toEqual({ sent: 1, failed: 0 });
  });

  it("a change made while the call is on its way is not lost", async () => {
    const { listing, id } = await selling();
    await wants(listing, "booking_com", 800);
    const real = h.fake.setChannelMarkups.bind(h.fake);
    vi.spyOn(h.fake, "setChannelMarkups").mockImplementationOnce(async (...args) => {
      const r = await real(...args);
      await wants(listing, "booking_com", 950);
      return r;
    });
    await push();
    expect(await connection(id)).toMatchObject({ wantedBps: 950, sentBps: 800 });
    await push();
    expect(await onChannel(id)).toEqual({ [listing.ratePlanId]: 950 });
  });

  it("two writers of one channel wait for each other", async () => {
    const { listing, id } = await selling();
    await wants(listing, "booking_com", 600);
    const lease = memoryLease();
    const key = `channel:${(await connection(id)).channexChannelId!}`;
    await lease.acquire(key, 60_000);
    expect(await pushChannelPrices({ ...cd(), lease }, h.ORG)).toEqual({ sent: 0, failed: 0 });
    await lease.release(key);
    expect(await pushChannelPrices({ ...cd(), lease }, h.ORG)).toEqual({ sent: 1, failed: 0 });
    expect(await lease.acquire(key, 1)).toBe(true);
  });
});
