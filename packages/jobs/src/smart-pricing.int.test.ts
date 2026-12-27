import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createProperty,
  DEFAULT_SMART_PRICING,
  FakeClock,
  Id,
  LocalDate,
  type SmartPricingSettings,
} from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzlePropertyRepository,
  DrizzleSmartPricingRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { extendHorizons } from "./horizon.js";
import {
  acceptSuggestions,
  computePlan,
  pricingContext,
  refreshPlans,
  replayPlan,
  runSmartPricing,
  smartEarnings,
  smartPricingWatches,
  stopSmartPricing,
} from "./smart-pricing.js";
import { deriveAvailability } from "./worker/availability-derive.js";

/**
 * Smart pricing (spec 06 §6.5c) against a real database: it learns from bookings, suggests,
 * waits for a yes or applies on its own, never touches a price a person set after it was
 * switched on, counts what it earned from bookings, and stops at once, prices back included.
 */
let handle: DbHandle;
const ORG = Id.next();
const USER = Id.next();
const actor = { type: "system" as const, id: "t" };
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-09-01T12:00:00Z");
const TODAY = "2026-09-01";
let propertyId: string;
let ratePlanId: string;
let roomTypeId: string;
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const repo = (tx: Tx) => new DrizzleSmartPricingRepository(tx, ORG);
const rates = async (from: string, to: string) =>
  new Map(
    (await run((tx) => new DrizzlePropertyRepository(tx, ORG).rateCells(ratePlanId, from, to))).map(
      (c) => [c.date, c.values],
    ),
  );
const save = (over: Partial<SmartPricingSettings>) =>
  run((tx) =>
    repo(tx).save(
      { ratePlanId, propertyId },
      { ...DEFAULT_SMART_PRICING, ...over },
      USER,
      clock.now().toString(),
    ),
  );
const row = (date: string) =>
  run(async (tx) => (await repo(tx).suggestions({ from: date, to: date }))[0]);

/** A confirmed stay, as ingestion leaves it. */
async function stay(from: string, nights: number, perNight: number, bookedOn: string) {
  const id = Id.next();
  const roomId = Id.next();
  const to = LocalDate.parse(from).plusDays(nights).toString();
  await run(async (tx) => {
    await tx.insert(schema.booking).values({
      id,
      orgId: ORG,
      propertyId,
      channexBookingId: `cx-${id}`,
      status: "new",
      arrivalDate: from,
      departureDate: to,
      currency: "EUR",
      totalAmountMinor: perNight * nights,
    });
    await tx.insert(schema.bookingRevision).values({
      id: Id.next(),
      orgId: ORG,
      bookingId: id,
      channexRevisionId: `rev-${id}`,
      systemId: `sys-${id}`,
      revisionType: "new",
      rawPayload: {},
      normalised: {},
      insertedAt: `${bookedOn}T10:00:00.000000`,
    });
    await tx.insert(schema.bookingRoom).values({
      id: roomId,
      orgId: ORG,
      bookingId: id,
      roomTypeId,
      checkinDate: from,
      checkoutDate: to,
      occupancy: { adults: 2, children: 0, infants: 0 },
      guestNames: [],
      amountMinor: perNight * nights,
    });
    await tx.insert(schema.bookingRoomDay).values(
      Array.from({ length: nights }, (_, k) => ({
        orgId: ORG,
        bookingRoomId: roomId,
        propertyId,
        roomTypeId,
        date: LocalDate.parse(from).plusDays(k).toString(),
        amountMinor: perNight,
      })),
    );
  });
  return id;
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-smart", country: "PT", defaultCurrency: "EUR" });
  });
  const created = await withTenant(handle.db, { orgId: ORG, actor }, (tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 200,
        webhookCredentials: async () => ({ token: "tsp", secretSealed: "s:x" }),
      },
      {
        title: "Bica Flat",
        kind: "single_unit",
        currency: "EUR",
        timezone: "Europe/Lisbon",
        address: { country: "PT", city: "Lisbon" },
      },
    ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  await extendHorizons({ db: handle.db, clock, log });
  await run((tx) =>
    new DrizzlePropertyRepository(tx, ORG).applyRateCells(
      propertyId,
      Array.from({ length: 180 }, (_, k) => ({
        ratePlanId,
        date: LocalDate.parse(TODAY).plusDays(k).toString(),
        values: { rate: 10_000, minStay: 2 },
      })),
      "manual",
    ),
  );
  // `rate_day.updated_at` is the database's clock; age it so these are the prices from before
  await run((tx) =>
    rawRows(tx, sql`update rate_day set updated_at = '2026-08-01T00:00:00Z' returning 1`),
  );
  // a year of weekends sold high and weekdays half empty
  for (let d = LocalDate.parse("2025-09-05"); d.toString() < TODAY; d = d.plusDays(7)) {
    await stay(d.toString(), 2, 14_000, d.minusDays(30).toString()); // Friday and Saturday
    if (d.day % 2 === 0) await stay(d.plusDays(3).toString(), 2, 9_000, d.minusDays(4).toString()); // Monday, Tuesday
  }
}, 120_000);
afterAll(() => handle.close());

describe("off is the default", () => {
  it("does nothing for a host who never asked, and lists the place all the same", async () => {
    expect(await runSmartPricing({ db: handle.db, clock, log })).toEqual([]);
    expect(await smartPricingWatches(handle.db, ORG, propertyId)).toBe(false);
    const [plan] = await run((tx) => repo(tx).plans());
    expect(plan).toMatchObject({
      ratePlanId,
      propertyTitle: "Bica Flat",
      city: "Lisbon",
      country: "PT",
      version: 0,
      settings: { mode: "off" },
    });
  });
});

describe("suggesting", () => {
  it("prices weekends above weekdays from the host's own bookings, and writes nothing", async () => {
    await save({ mode: "suggest", minMinor: 6_000 });
    const [r] = await runSmartPricing({ db: handle.db, clock, log });
    expect(r).toMatchObject({ mode: "suggest", applied: 0 });
    expect(r!.suggested).toBeGreaterThan(50);
    const sat = await row("2026-11-14");
    const tue = await row("2026-11-10");
    expect(sat).toMatchObject({ state: "open", currentMinor: 10_000 });
    expect(sat!.priceMinor).toBeGreaterThan(tue!.priceMinor);
    expect(sat!.steps.map((s) => s.factor)).toContain("weekday");
    expect((await rates("2026-11-14", "2026-11-14")).get("2026-11-14")?.rate).toBe(10_000);
  });

  it("raises one tip for the property, not one per night", async () => {
    const alerts = await run((tx) =>
      rawRows<{ type: string; link: string; severity: string }>(
        tx,
        sql`select type, link, severity from alert where org_id = ${ORG}`,
      ),
    );
    expect(alerts).toEqual([
      {
        type: "price_tips",
        link: `/calendar/pricing?propertyId=${propertyId}`,
        severity: "info",
      },
    ]);
  });

  it("applies the nights a person says yes to, through the ARI path, with an undo", async () => {
    const before = await row("2026-11-14");
    const got = await run((tx) =>
      acceptSuggestions(
        tx,
        ORG,
        clock,
        { from: TODAY, ratePlanIds: [ratePlanId], dates: ["2026-11-14"] },
        USER,
      ),
    );
    expect(got.nights).toBe(1);
    expect((await rates("2026-11-14", "2026-11-14")).get("2026-11-14")?.rate).toBe(
      before!.priceMinor,
    );
    expect(await row("2026-11-14")).toMatchObject({
      state: "applied",
      baselineMinor: 10_000,
      applied: [{ minor: before!.priceMinor, by: USER }],
    });
    const op = await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).getBulkOperation(got.undo[0]!.id),
    );
    expect(op?.inverse).toEqual([{ ratePlanId, date: "2026-11-14", values: { rate: 10_000 } }]);
    const outbox = await run((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from outbox_event where type = 'ari.changed'`,
      ),
    );
    expect(outbox[0]!.n).toBeGreaterThan(0);
  });

  it("does not apply a suggestion whose price has moved since", async () => {
    await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        propertyId,
        [{ ratePlanId, date: "2026-11-21", values: { rate: 15_500 } }],
        "manual",
      ),
    );
    const got = await run((tx) =>
      acceptSuggestions(
        tx,
        ORG,
        clock,
        { from: TODAY, ratePlanIds: [ratePlanId], dates: ["2026-11-21"] },
        USER,
      ),
    );
    expect(got.nights).toBe(0);
    expect((await rates("2026-11-21", "2026-11-21")).get("2026-11-21")?.rate).toBe(15_500);
  });

  it("leaves that night to the person from then on (YR-5), and stays quiet about a dismissed one", async () => {
    await run((tx) => repo(tx).dismiss(ratePlanId, ["2026-11-28"]));
    await run((tx) => refreshPlans(tx, ORG, clock));
    expect(await row("2026-11-21")).toMatchObject({ state: "hand", currentMinor: 15_500 });
    expect(await row("2026-11-28")).toMatchObject({ state: "dismissed" });
  });

  it("takes an accepted price back on undo: a suggestion again, never something we earned", async () => {
    const date = "2026-12-05";
    const got = await run((tx) =>
      acceptSuggestions(
        tx,
        ORG,
        clock,
        { from: TODAY, ratePlanIds: [ratePlanId], dates: [date] },
        USER,
      ),
    );
    const properties = (tx: Tx) => new DrizzlePropertyRepository(tx, ORG);
    const op = await run((tx) => properties(tx).getBulkOperation(got.undo[0]!.id));
    // the two writes the console's Undo makes
    await run(async (tx) => {
      await properties(tx).applyRateCells(propertyId, op!.inverse, "smart_pricing_undo", USER);
      await repo(tx).reopen(ratePlanId, [date]);
    });
    const back = { state: "open", currentMinor: 10_000, baselineMinor: null, applied: [] };
    expect(await row(date)).toMatchObject(back);
    // the undo is not a price set by hand: the night stays smart pricing's to suggest on
    await run((tx) => refreshPlans(tx, ORG, clock));
    expect(await row(date)).toMatchObject(back);
  });

  it("prices a night again once the person hands it back", async () => {
    await run((tx) => repo(tx).release(ratePlanId, ["2026-11-21"]));
    await run((tx) => refreshPlans(tx, ORG, clock));
    // smart pricing's again; it happens to agree with €155 for that Saturday
    expect(await row("2026-11-21")).toMatchObject({ state: "steady", currentMinor: 15_500 });
    // and theirs once more as soon as they price it
    await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        propertyId,
        [{ ratePlanId, date: "2026-11-21", values: { rate: 15_500 } }],
        "manual",
      ),
    );
    await run((tx) => refreshPlans(tx, ORG, clock));
    expect(await row("2026-11-21")).toMatchObject({ state: "hand" });
  });
});

describe("autopilot", () => {
  it("applies on its own, inside the limits, and says which settings did it (YR-7)", async () => {
    await save({ mode: "autopilot", minMinor: 9_000, maxMinor: 13_000, maxStepBps: 1_000 });
    const [r] = await run((tx) => refreshPlans(tx, ORG, clock));
    expect(r!.applied).toBeGreaterThan(50);
    for (const [date, v] of await rates("2026-09-10", "2026-12-31")) {
      if (date === "2026-11-21") expect(v.rate).toBe(15_500);
      else if (date !== "2026-11-14") {
        expect(v.rate).toBeGreaterThanOrEqual(9_000);
        // one step at a time: never more than 10 % away from where it was
        expect(v.rate).toBeLessThanOrEqual(11_000);
      }
    }
    const [op] = await run((tx) =>
      rawRows<{ input: { how: string; settingsVersion: number }; n: number }>(
        tx,
        sql`select input, cell_count as n from bulk_operation where input->>'how' = 'autopilot'`,
      ),
    );
    expect(op!.input).toMatchObject({ how: "autopilot", settingsVersion: 2 });
    expect(op!.n).toBe(r!.applied);
  });

  it("does not count its own prices as a person's on the next run", async () => {
    clock.advance({ hours: 24 });
    const [r] = await run((tx) => refreshPlans(tx, ORG, clock));
    expect(r!.applied).toBeGreaterThan(0);
    const hand = await run((tx) =>
      repo(tx).suggestions({ from: "2026-09-02", ratePlanIds: [ratePlanId], states: ["hand"] }),
    );
    expect(hand.map((h) => h.date)).toEqual(["2026-11-21"]);
  });

  it("counts what it earned from the bookings that came at its prices", async () => {
    const target = await run(async (tx) =>
      (await repo(tx).suggestions({ from: "2026-10-01", states: ["applied"] })).find(
        (s) => s.applied.at(-1)!.minor > (s.baselineMinor ?? 0),
      ),
    );
    clock.advance({ hours: 24 });
    await stay(target!.date, 1, target!.applied.at(-1)!.minor, "2026-09-03");
    const e = (await run((tx) => smartEarnings(tx, ORG))).get(ratePlanId);
    expect(e).toMatchObject({
      nights: 1,
      aboveNights: 1,
      netMinor: target!.applied.at(-1)!.minor - target!.baselineMinor!,
    });
    // the sold night keeps its story: the next run does not erase what was applied
    await run((tx) => refreshPlans(tx, ORG, clock));
    expect((await run((tx) => smartEarnings(tx, ORG))).get(ratePlanId)?.nights).toBe(1);
  });

  it("stops at once and puts the old prices back on every free night it changed (YR-6)", async () => {
    const got = await run((tx) =>
      stopSmartPricing(tx, ORG, clock, { propertyId, restore: true }, USER),
    );
    expect(got.plans).toBe(1);
    expect(got.restored).toBeGreaterThan(50);
    const now = await rates("2026-09-10", "2026-12-31");
    expect(now.get("2026-11-21")?.rate).toBe(15_500);
    expect(now.get("2026-11-14")?.rate).toBe(10_000);
    expect(now.get("2026-12-01")).toMatchObject({ rate: 10_000, minStay: 2 });
    expect(await smartPricingWatches(handle.db, ORG, propertyId)).toBe(false);
    expect(await run((tx) => refreshPlans(tx, ORG, clock))).toEqual([]);
  });
});

describe("before switching it on", () => {
  it("previews unsaved settings and replays the last 90 nights without writing", async () => {
    const got = await run(async (tx) => {
      const ctx = await pricingContext(tx, ORG, TODAY);
      const [plan] = await repo(tx).plans();
      const settings = { ...DEFAULT_SMART_PRICING, mode: "suggest" as const, minMinor: 8_000 };
      return {
        preview: await computePlan(tx, ORG, ctx, plan!, settings, {
          today: TODAY,
          nowIso: `${TODAY}T12:00:00Z`,
        }),
        replayed: await replayPlan(tx, ORG, ctx, plan!, settings, TODAY),
      };
    });
    expect(got.preview!.plan.baseFrom).toBe("paid");
    expect(got.preview!.model.basis).toBe("own");
    expect(got.replayed!.soldNights).toBeGreaterThan(20);
    expect(got.replayed!.carefulMinor).toBeLessThanOrEqual(got.replayed!.hopefulMinor);
    const stored = await run((tx) =>
      rawRows(tx, sql`select 1 from price_suggestion where state <> 'applied'`),
    );
    expect(stored).toEqual([]);
  });
});

describe("availability after a booking", () => {
  it("keeps the host's blocked nights off sale when a stay over them is cancelled (INV-2)", async () => {
    await run((tx) =>
      tx.insert(schema.unitBlock).values({
        id: Id.next(),
        orgId: ORG,
        propertyId,
        roomTypeId,
        dateFrom: "2026-10-05",
        dateTo: "2026-10-07",
        reason: "owner_stay",
      }),
    );
    const nights = ["2026-10-05", "2026-10-06", "2026-10-07"].map((date) => ({ roomTypeId, date }));
    await deriveAvailability(
      handle.db,
      {
        id: Id.next(),
        type: "booking.revision_applied",
        orgId: ORG,
        aggregate: { kind: "booking", id: Id.next() },
        payload: { propertyId, diff: { nightsAdded: [], nightsRemoved: nights } },
        occurredAt: clock.now().toString(),
        dedupeKey: "derive-blocks",
      },
      log,
      Date.parse(clock.now().toString()),
    );
    const left = await run((tx) =>
      rawRows<{ date: string; available: number }>(
        tx,
        sql`select date::text, available from availability_day where room_type_id = ${roomTypeId} and date between '2026-10-05' and '2026-10-07' order by date`,
      ),
    );
    expect(left).toEqual([
      { date: "2026-10-05", available: 0 },
      { date: "2026-10-06", available: 0 },
      { date: "2026-10-07", available: 1 },
    ]);
  });
});
