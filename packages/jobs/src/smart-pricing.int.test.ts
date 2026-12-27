import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createProperty,
  DEFAULT_SMART_PRICING,
  FakeClock,
  Id,
  type SmartPricingSettings,
} from "@pms/core";
import {
  asSystem,
  DrizzlePropertyRepository,
  DrizzleRateImportRepository,
  DrizzleSmartPricingRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type SmartPricingPlan,
} from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { createLogger } from "@pms/runtime";
import {
  learnSmartPricing,
  proposeSmartPrices,
  runAllSmartPricing,
  runSmartPricing,
  smartLookBack,
} from "./smart-pricing.js";

let handle: DbHandle;
const ORG = Id.next();
const actor = { type: "system" as const, id: "t" };
const clock = new FakeClock("2026-09-01T12:00:00Z");
const TODAY = "2026-09-01";
const crypto = { sha256Hex: (x: string) => createHash("sha256").update(x).digest("hex") };
const deps = () => ({
  db: handle.db,
  clock,
  crypto,
  log: createLogger({ level: "silent", service: "test" }),
});
let propertyId: string;
let planId: string;

const settings: SmartPricingSettings = {
  ...DEFAULT_SMART_PRICING,
  mode: "automatic",
  baseMinor: 12_000,
  minMinor: 7_000,
  maxMinor: 40_000,
  gap: { offBps: 1_500, maxNights: 3, fitMinStay: true },
};

const inOrg = <T>(fn: Parameters<typeof asSystem<T>>[2]): Promise<T> =>
  asSystem(handle.db, ORG, fn);
const plan = (): Promise<SmartPricingPlan> =>
  inOrg(async (tx) => (await new DrizzleSmartPricingRepository(tx, ORG).plans())[0]!);
const cells = () =>
  inOrg((tx) =>
    rawRows<{ date: string; rate: number; min_stay: number | null; source: string }>(
      tx,
      sql`select date::text as date, (values->>'rate')::int as rate, (values->>'minStay')::int as min_stay, source
        from rate_day where rate_plan_id = ${planId} order by date`,
    ),
  );
const cell = async (date: string) => (await cells()).find((c) => c.date === date)!;

/** A stay on this listing, through the ordinary booking tables. */
async function book(arrival: string, departure: string, status = "new"): Promise<string> {
  const id = Id.next();
  await inOrg(async (tx) => {
    const [rt] = await rawRows<{ id: string }>(
      tx,
      sql`select id from room_type where property_id = ${propertyId}`,
    );
    const room = Id.next();
    await tx.execute(
      sql`insert into booking (id, org_id, property_id, channex_booking_id, ota_name, status, arrival_date, departure_date, currency, total_amount_minor, created_at)
        values (${id}, ${ORG}, ${propertyId}, ${id}, 'Airbnb', ${status}, ${arrival}, ${departure}, 'EUR', 30000, '2026-07-01T10:00:00Z')`,
    );
    await tx.execute(
      sql`insert into booking_room (id, org_id, booking_id, room_type_id, rate_plan_id, checkin_date, checkout_date, occupancy, guest_names, amount_minor)
        values (${room}, ${ORG}, ${id}, ${rt!.id}, ${planId}, ${arrival}, ${departure}, '{"adults":2,"children":0,"infants":0}', '[]', 30000)`,
    );
    await tx.execute(
      sql`insert into booking_room_day (org_id, booking_room_id, property_id, room_type_id, date, amount_minor)
        select ${ORG}, ${room}, ${propertyId}, ${rt!.id}, d::date, 10000 from generate_series(${arrival}::date, ${departure}::date - 1, interval '1 day') d`,
    );
  });
  return id;
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-smart", country: "PT", defaultCurrency: "EUR" }),
  );
  const created = await withTenant(handle.db, { orgId: ORG, actor }, (tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 60,
        webhookCredentials: async () => ({
          token: randomBytes(8).toString("hex"),
          secretSealed: "s:x",
        }),
      },
      { title: "Alfama Studio", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  planId = (await plan()).ratePlanId;
});
afterAll(() => handle.close());

describe("smart pricing (spec 06 §6.5)", () => {
  it("does nothing until someone turns it on", async () => {
    expect(await plan()).toMatchObject({ configured: false, settings: { mode: "off" } });
    expect(await runAllSmartPricing(deps())).toEqual([]);
  });

  it("only counts suggestions while it suggests", async () => {
    await inOrg((tx) =>
      new DrizzleSmartPricingRepository(tx, ORG).save({
        ratePlanId: planId,
        propertyId,
        settings: { ...settings, mode: "suggest" },
        nowIso: clock.now().toString(),
      }),
    );
    const [run] = await runAllSmartPricing(deps());
    expect(run).toMatchObject({ mode: "suggest", kept: 0, refused: 0 });
    expect(run!.changed).toBeGreaterThan(50);
    expect(run!.changed).toBeLessThanOrEqual(60); // the calendar is 60 nights long
    expect((await cells()).every((c) => c.source === "seed")).toBe(true);
    expect((await plan()).lastRun).toMatchObject({ changed: run!.changed });
  });

  it("writes prices in automatic mode, explains each one, and can undo the lot", async () => {
    const before = await cells();
    await inOrg((tx) =>
      new DrizzleSmartPricingRepository(tx, ORG).save({
        ratePlanId: planId,
        propertyId,
        settings,
        nowIso: clock.now().toString(),
      }),
    );
    const [run] = await runSmartPricing(deps(), ORG, propertyId);
    expect(run!.operationId).toBeTruthy();
    // Friday 2 October 2026: 120 + 10 % for the weekday
    expect(await cell("2026-10-02")).toMatchObject({ rate: 13_200, source: "smart_pricing" });
    const [why] = await inOrg((tx) =>
      new DrizzleSmartPricingRepository(tx, ORG).explanations([planId], "2026-10-02", "2026-10-02"),
    );
    expect(why).toMatchObject({ priceMinor: 13_200, settingsVersion: 2 });
    expect(why!.factors.map((f) => f.key)).toEqual(["base", "weekday"]);
    // the push to the channels is queued and the change is in the activity log
    const [queued] = await inOrg((tx) =>
      rawRows<{ n: number; audit: number }>(
        tx,
        sql`select (select count(*)::int from outbox_event where type = 'ari.changed' and payload->>'source' = 'smart_pricing') as n,
          (select count(*)::int from audit_log where action = 'rate.smart_pricing') as audit`,
      ),
    );
    expect(queued).toEqual({ n: 1, audit: 1 });
    // a second run on the same day has nothing left to do
    expect((await runSmartPricing(deps(), ORG, propertyId))[0]).toMatchObject({ changed: 0 });
    // the operation holds every previous value
    const op = await inOrg((tx) =>
      new DrizzlePropertyRepository(tx, ORG).getBulkOperation(run!.operationId!),
    );
    expect(op!.inverse).toHaveLength(run!.changed);
    expect(op!.inverse[0]!.values.rate).toBe(before[0]!.rate);
  });

  it("keeps a price typed by hand", async () => {
    await inOrg((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        propertyId,
        [{ ratePlanId: planId, date: "2026-10-03", values: { rate: 25_000 } }],
        "ui",
      ),
    );
    // the test clock is behind the database's own clock, so the edit is after the takeover
    const [run] = await runSmartPricing(deps(), ORG, propertyId);
    expect(run).toMatchObject({ kept: 1 });
    expect(await cell("2026-10-03")).toMatchObject({ rate: 25_000, source: "ui" });
    const p = await plan();
    const back = await inOrg((tx) =>
      proposeSmartPrices(tx, ORG, p, {
        nowIso: clock.now().toString(),
        today: TODAY,
        handBack: new Set(["2026-10-03"]),
        only: new Set(["2026-10-03"]),
      }),
    );
    expect(back.result.changes).toEqual([
      { ratePlanId: planId, date: "2026-10-03", values: { rate: 13_200 } },
    ]);
  });

  it("fits a hole between two bookings and puts the minimum stay back when one cancels", async () => {
    await inOrg((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        propertyId,
        ["2026-10-12", "2026-10-13"].map((date) => ({
          ratePlanId: planId,
          date,
          values: { minStay: 4 },
        })),
        "smart_pricing",
      ),
    );
    await book("2026-10-08", "2026-10-12");
    const next = await book("2026-10-14", "2026-10-18");
    await runSmartPricing(deps(), ORG, propertyId);
    expect(await cell("2026-10-12")).toMatchObject({ min_stay: 2, rate: 10_200 });
    await inOrg((tx) =>
      tx.execute(sql`update booking set status = 'cancelled' where id = ${next}`),
    );
    await runSmartPricing(deps(), ORG, propertyId);
    expect(await cell("2026-10-12")).toMatchObject({ min_stay: 4, rate: 12_000 });
  });

  it("obeys the property's guard rails and its automation switch", async () => {
    await inOrg(async (tx) => {
      const rails = new DrizzleRateImportRepository(tx, ORG);
      await rails.save(propertyId, {
        ...(await rails.get(propertyId)),
        guardRails: { floorMinor: 12_500, ceilingMinor: null, maxChangeBps: null },
      });
      await new DrizzleSmartPricingRepository(tx, ORG).save({
        ratePlanId: planId,
        propertyId,
        settings: { ...settings, baseMinor: 11_000 },
        nowIso: clock.now().toString(),
      });
    });
    const [run] = await runSmartPricing(deps(), ORG, propertyId);
    expect(run).toMatchObject({ changed: 0 });
    expect(run!.refused).toBeGreaterThan(20);
    await inOrg((tx) =>
      tx.execute(
        sql`update property set settings = settings || '{"automation_kill_switch": true}' where id = ${propertyId}`,
      ),
    );
    await inOrg(async (tx) => {
      const rails = new DrizzleRateImportRepository(tx, ORG);
      await rails.save(propertyId, {
        ...(await rails.get(propertyId)),
        guardRails: { floorMinor: null, ceilingMinor: null, maxChangeBps: null },
      });
    });
    const [paused] = await runSmartPricing(deps(), ORG, propertyId);
    expect(paused).toMatchObject({ error: "paused" });
    expect(await cell("2026-10-02")).toMatchObject({ rate: 13_200 });
  });

  it("stands down when a rate import starts to run the same property by itself", async () => {
    await inOrg(async (tx) => {
      await tx.execute(
        sql`update property set settings = settings - 'automation_kill_switch' where id = ${propertyId}`,
      );
      const imports = new DrizzleRateImportRepository(tx, ORG);
      await imports.save(propertyId, {
        ...(await imports.get(propertyId)),
        enabled: true,
        autoApply: true,
      });
    });
    const [run] = await runSmartPricing(deps(), ORG, propertyId);
    expect(run).toMatchObject({ error: "rate_import" });
    expect(run!.changed).toBeGreaterThan(20); // what it would have changed, and did not
    expect(await cell("2026-10-02")).toMatchObject({ rate: 13_200 });
  });

  it("learns from the calendar and looks back honestly", async () => {
    const p = await plan();
    const learned = await inOrg((tx) => learnSmartPricing(tx, ORG, p, TODAY));
    expect(learned).toMatchObject({ source: "calendar" });
    await book("2026-08-20", "2026-08-23");
    const back = await inOrg((tx) => smartLookBack(tx, ORG, p, settings, TODAY));
    expect(back).toMatchObject({ soldNights: 3, soldAverageMinor: 10_000 });
    expect(back.emptyNights).toBe(9); // from the first booked night to yesterday
  });

  it("never shows one account another's prices", async () => {
    const other = Id.next();
    const seen = await asSystem(handle.db, other, (tx) =>
      new DrizzleSmartPricingRepository(tx, other).plans(),
    );
    expect(seen).toEqual([]);
  });
});
