import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  beforeChange,
  createProperty,
  FakeClock,
  Id,
  type RateCell,
  type RestrictionValues,
} from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { DrizzleAriStore } from "./ari.js";
import { DrizzlePriceHistoryRepository, erasePriceHistory } from "./price-history.js";
import { DrizzlePropertyRepository } from "./properties.js";

/** Who or what changed a price, as the calendar tells it (spec 06 CAL-8), through real SQL. */
let handle: DbHandle;
const ORG = Id.next();
const ANA = Id.next();
const KEY = Id.next();
const actor = { type: "user" as const, id: ANA };
const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(handle.db, { orgId: ORG, actor }, fn);
let home: string;
let standard: string;
const saver = Id.next();
const saverPlus = Id.next();

const night = (n: number) => `2026-09-${String(n).padStart(2, "0")}`;
const cells = (plan: string, nights: number[], values: RestrictionValues): RateCell[] =>
  nights.map((n) => ({ ratePlanId: plan, date: night(n), values }));
const write = (list: RateCell[], source: string, by?: string) =>
  run((tx) => new DrizzlePropertyRepository(tx, ORG).applyRateCells(home, list, source, by));
const history = (plan: string, n: number) =>
  run((tx) => new DrizzlePriceHistoryRepository(tx, ORG).ofNight(plan, night(n)));
const stored = async (plan: string, n: number) =>
  (
    await run((tx) => new DrizzlePropertyRepository(tx, ORG).rateCells(plan, night(n), night(n)))
  )[0]!.values;

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(s.organization)
      .values({ id: ORG, name: "Org", slug: "org-hist", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(s.user).values({ id: ANA, email: "ana@example.com", name: "Ana Duarte" });
  });
  await run((tx) =>
    tx
      .insert(s.serviceAccount)
      .values({ id: KEY, orgId: ORG, name: "Claude on my phone", permissions: [] }),
  );
  const created = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock: new FakeClock("2026-09-01T12:00:00Z"),
        orgId: ORG,
        horizonDays: 30,
        webhookCredentials: async () => ({ token: "tok-hist", secretSealed: "s:x" }),
      },
      {
        title: "Alfama Loft",
        kind: "single_unit",
        currency: "EUR",
        timezone: "Europe/Lisbon",
        ratePlans: [{ title: "Standard", baseRateMinor: 12000, minStay: 2 }],
      },
    ),
  );
  if (!created.ok) throw created.error;
  home = created.value.property.id;
  standard = created.value.ratePlans[0]!.id;
  await run(async (tx) => {
    const repo = new DrizzlePropertyRepository(tx, ORG);
    const option = { kind: "percent", direction: "decrease", value: 1000 } as const;
    await repo.addDerivedRatePlan({
      id: saver,
      propertyId: home,
      parentRatePlanId: standard,
      title: "Saver",
      option,
    });
    await repo.addDerivedRatePlan({
      id: saverPlus,
      propertyId: home,
      parentRatePlanId: saver,
      title: "Saver plus",
      option,
    });
  });
});
afterAll(() => handle.close());

describe("price history (CAL-8)", () => {
  it("a calendar nobody has touched has no history", async () => {
    expect(await history(standard, 2)).toEqual([]);
    const now = await run((tx) =>
      new DrizzlePriceHistoryRepository(tx, ORG).now(standard, night(2)),
    );
    expect(now).toMatchObject({ values: { rate: 12000, minStay: 2 }, by: null, version: 1 });
  });

  it("a change of many nights is one row for each plan, with every follower's own price", async () => {
    const r = await write(cells(standard, [3, 4, 5], { rate: 15000 }), "bulk", ANA);
    expect(r).toEqual({ written: 3, derived: 6 });
    expect(await history(standard, 4)).toEqual([
      expect.objectContaining({
        source: "bulk",
        by: { name: "Ana Duarte", kind: "person" },
        change: { rate: [12000, 15000] },
        firstNight: night(3),
        lastNight: night(5),
        nightCount: 3,
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      }),
    ]);
    expect(await history(saver, 4)).toEqual([
      expect.objectContaining({ source: "derived", change: { rate: [10800, 13500] } }),
    ]);
    expect(await history(saverPlus, 4)).toEqual([
      expect.objectContaining({ source: "derived", change: { rate: [9720, 12150] } }),
    ]);
    const [n] = await run((tx) =>
      rawRows<{ n: number }>(tx, sql`select count(*)::int as n from rate_change`),
    );
    expect(n!.n).toBe(3);
    const [row] = await run((tx) =>
      rawRows<{ version: number; sync_state: string; updated_by: string }>(
        tx,
        sql`select version, sync_state, updated_by from rate_day where rate_plan_id = ${standard} and date = ${night(4)}`,
      ),
    );
    expect(row).toEqual({ version: 2, sync_state: "pending", updated_by: ANA });
  });

  it("only the nights that moved are written down, and a write that moved none leaves nothing", async () => {
    await write(cells(standard, [5, 6, 8], { rate: 15000 }), "manual", KEY);
    expect((await history(standard, 5)).map((c) => c.source)).toEqual(["bulk"]);
    expect(await history(standard, 7)).toEqual([]); // inside the span, not among the nights
    expect(await history(standard, 6)).toEqual([
      expect.objectContaining({
        by: { name: "Claude on my phone", kind: "key" },
        nightCount: 2,
        firstNight: night(6),
        lastNight: night(8),
      }),
    ]);
    await write(cells(standard, [6, 8], { rate: 15000, stopSell: false }), "manual", ANA);
    expect(await history(standard, 6)).toHaveLength(1);
  });

  it("the product's own changes have no name, and the last change stands first", async () => {
    await write(cells(standard, [4], { rate: 14000, minStay: 3 }), "smart_pricing");
    const list = await history(standard, 4);
    expect(list.map((c) => [c.source, c.by?.name ?? null])).toEqual([
      ["smart_pricing", null],
      ["bulk", "Ana Duarte"],
    ]);
    expect(list[0]!.change).toEqual({ rate: [15000, 14000], minStay: [2, 3] });
  });

  it("two edits of one night in one save count as one, and the last word wins", async () => {
    await write(
      [
        ...cells(standard, [10], { rate: 9000, minStay: 4 }),
        ...cells(standard, [10], { rate: 9500 }),
      ],
      "manual",
      ANA,
    );
    expect(await stored(standard, 10)).toMatchObject({ rate: 9500, minStay: 4 });
    expect((await history(standard, 10)).map((c) => c.change)).toEqual([
      { rate: [12000, 9500], minStay: [2, 4] },
    ]);
  });

  it("a follower written in the same save still follows its parent", async () => {
    await write(
      [...cells(standard, [11], { rate: 20000 }), ...cells(saver, [11], { rate: 1 })],
      "bulk",
      ANA,
    );
    expect((await stored(saver, 11)).rate).toBe(18000);
    expect((await history(saver, 11)).map((c) => [c.source, c.change])).toEqual([
      ["derived", { rate: [10800, 18000] }],
    ]);
  });

  it("a first maximum stay can be put back to none, in a value the channels accept", async () => {
    await write(cells(standard, [12], { maxStay: 7 }), "manual", ANA);
    const [first] = await history(standard, 12);
    expect(first!.change).toEqual({ maxStay: [0, 7] });
    await write(cells(standard, [12], beforeChange(first!.change)), "put_back", ANA);
    expect(await stored(standard, 12)).toMatchObject({ rate: 12000, maxStay: 0 });
    // an empty value means the same, whoever sends it
    await write(cells(standard, [12], { maxStay: 9 }), "manual", ANA);
    await write(cells(standard, [12], { maxStay: null } as unknown as RestrictionValues), "undo");
    expect((await stored(standard, 12)).maxStay).toBe(0);
  });

  it("a night whose rule was emptied before rules were spelled out goes out whole again", async () => {
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = values || '{"maxStay": null, "minStay": null}' where rate_plan_id = ${standard} and date = ${night(13)}`,
      ),
    );
    const { rate } = await run((tx) => new DrizzleAriStore(tx).loadPending(home));
    expect(rate.find((c) => c.ratePlanId === standard && c.date === night(13))?.values).toEqual(
      expect.objectContaining({ maxStay: 0, minStay: 1 }),
    );
  });

  it("a night the channel tells differently is sent with every rule, also those we never set", async () => {
    const sent = async (n: number) =>
      (await run((tx) => new DrizzleAriStore(tx).loadPending(home))).rate.find(
        (c) => c.ratePlanId === standard && c.date === night(n),
      )?.values;
    expect(await sent(20)).not.toHaveProperty("maxStay");
    await run((tx) =>
      new DrizzleAriStore(tx).markConflicted(home, [
        { kind: "rate", ratePlanId: standard, date: night(20) },
      ]),
    );
    expect(await sent(20)).toMatchObject({ rate: 12000, minStay: 2, maxStay: 0, stopSell: false });
    // our own word still wins over "no rule"
    await write(cells(standard, [21], { maxStay: 9 }), "manual", ANA);
    await run((tx) =>
      new DrizzleAriStore(tx).markConflicted(home, [
        { kind: "rate", ratePlanId: standard, date: night(21) },
      ]),
    );
    expect(await sent(21)).toMatchObject({ maxStay: 9 });
  });

  it("old changes go", async () => {
    expect(await run((tx) => erasePriceHistory(tx, "2020-01-01T00:00:00Z"))).toBe(0);
    await run((tx) =>
      tx.execute(sql`update rate_change set changed_at = '2025-01-01' where source = 'bulk'`),
    );
    expect(await run((tx) => erasePriceHistory(tx, "2025-06-01T00:00:00Z"))).toBeGreaterThan(0);
    expect((await history(standard, 4)).map((c) => c.source)).toEqual(["smart_pricing"]);
  });
});
