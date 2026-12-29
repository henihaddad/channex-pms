import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  createProperty,
  FakeClock,
  Id,
  putBack,
  stated,
  takeBack,
  type RateCell,
  type RestrictionValues,
} from "@pms/core";
import { createTestDb } from "../testing/index.js";
import { migrationsFolder, type DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { DrizzleAriStore } from "./ari.js";
import { loadNight } from "./night.js";
import { DrizzlePriceHistoryRepository, forgetPriceChanges } from "./price-history.js";
import { DrizzlePropertyRepository } from "./properties.js";

/** Who or what changed a price, as the calendar tells it (spec 06 CAL-8), through real SQL. */
let handle: DbHandle;
const ORG = Id.next();
const ANA = Id.next();
const KEY = Id.next();
const actor = { type: "user" as const, id: ANA };
const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(handle.db, { orgId: ORG, actor }, fn);
let home: string;
let flat: string;
let standard: string;
const saver = Id.next();
const saverPlus = Id.next();

const night = (n: number) => `2026-09-${String(n).padStart(2, "0")}`;
const cells = (plan: string, nights: number[], values: RestrictionValues): RateCell[] =>
  nights.map((n) => ({ ratePlanId: plan, date: night(n), values }));
const write = (list: RateCell[], source: string, by?: string) =>
  run((tx) => new DrizzlePropertyRepository(tx, ORG).applyRateCells(home, list, source, by));
const history = (plan: string, n: number) =>
  run((tx) => new DrizzlePriceHistoryRepository(tx, ORG).ofNight(plan, night(n), 30));
/** One transaction waits here for another. */
const signal = () => {
  let give = (): void => undefined;
  const given = new Promise<void>((r) => (give = r));
  return { given, give: () => give() };
};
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
  flat = created.value.roomTypes[0]!.id;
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
    expect(await run((tx) => loadNight(tx, ORG, standard, night(2)))).toMatchObject({
      values: { rate: 12000, minStay: 2 },
      timezone: "Europe/Lisbon",
      follows: null,
      last: { source: "seed", by: null },
      history: [],
    });
    // a night the calendar does not reach is no error
    expect(await run((tx) => loadNight(tx, ORG, standard, "2028-01-01"))).toMatchObject({
      values: {},
      version: 0,
      last: null,
      history: [],
    });
  });

  it("a change of many nights is one row for each plan, with every follower's own price", async () => {
    const r = await write(cells(standard, [3, 4, 5], { rate: 15000 }), "bulk", ANA);
    expect(r).toEqual({ written: 3, derived: 6 });
    expect(await history(standard, 4)).toEqual([
      {
        id: expect.any(String),
        source: "bulk",
        by: { name: "Ana Duarte", kind: "person" },
        change: { rate: [12000, 15000] },
        firstNight: night(3),
        lastNight: night(5),
        nightCount: 3,
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      },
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
    // the night says who wrote it last, and an edit made on it says which state it saw
    const before = await run((tx) => loadNight(tx, ORG, saver, night(3)));
    expect(before).toMatchObject({ follows: "Standard", last: { source: "derived" } });
    await write(cells(standard, [3], { rate: 15500 }), "manual", ANA);
    const after = await run((tx) => loadNight(tx, ORG, saver, night(3)));
    expect(after!.version).toBe(before!.version + 1);
    expect(after!.history).toHaveLength(2);
    await write(cells(standard, [3], { rate: 15000 }), "manual", ANA);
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

  it("a follower written in the same save still follows its parent, whichever comes first", async () => {
    for (const n of [11, 12]) {
      const both = [...cells(standard, [n], { rate: 20000 }), ...cells(saver, [n], { rate: 1 })];
      await write(n === 11 ? both : both.reverse(), "bulk", ANA);
      expect((await stored(saver, n)).rate).toBe(18000);
      expect((await stored(saverPlus, n)).rate).toBe(16200);
      expect((await history(saver, n)).map((c) => [c.source, c.change])).toEqual([
        ["derived", { rate: [10800, 18000] }],
      ]);
    }
  });

  it("a first maximum stay can be put back to none, in a value the channels accept", async () => {
    await write(cells(standard, [13], { maxStay: 7 }), "manual", ANA);
    const [first] = await history(standard, 13);
    expect(first!.change).toEqual({ maxStay: [0, 7] });
    const back = putBack(first!.change, await stored(standard, 13))!;
    await write(cells(standard, [13], back), "put_back", ANA);
    expect(await stored(standard, 13)).toMatchObject({ rate: 12000, maxStay: 0 });
  });

  it("a whole write is taken back but for the nights somebody has changed since", async () => {
    await write(cells(standard, [20, 21, 22, 23], { rate: 11000 }), "bulk", KEY);
    await write(cells(standard, [22], { rate: 13000 }), "manual", ANA);
    const [change] = await history(standard, 21);
    const [whole] = await run((tx) =>
      new DrizzlePriceHistoryRepository(tx, ORG).writes([change!.id]),
    );
    expect(whole).toMatchObject({ propertyId: home, ratePlanId: standard });
    const now = await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).rateCells(standard, night(20), night(23)),
    );
    const back = takeBack(
      whole!.nights,
      new Map(now.map((c) => [c.date, c.values])),
      night(21), // the 20th is over
    );
    expect(back).toEqual({
      nights: [
        { date: night(21), values: { rate: 12000 } },
        { date: night(23), values: { rate: 12000 } },
      ],
      kept: 1,
      over: 1,
    });
  });

  it("whoever writes a night waits for the one who is at it, and sees what they did (CAL-5)", async () => {
    const [held, letGo] = [signal(), signal()];
    const first = run(async (tx) => {
      const repo = new DrizzlePropertyRepository(tx, ORG);
      await repo.holdNights(home, cells(standard, [18], {}));
      held.give();
      await letGo.given;
      await repo.applyRateCells(home, cells(standard, [18], { rate: 7000 }), "manual", ANA);
    });
    await held.given;
    // of the rate that follows, too
    const second = run(async (tx) => {
      const now = await new DrizzlePropertyRepository(tx, ORG).holdNights(
        home,
        cells(saver, [18], {}),
      );
      return now.get(`${saver}|${night(18)}`)?.rate;
    });
    const waits = new Promise((r) => setTimeout(r, 100, "waits"));
    expect(await Promise.race([second, waits])).toBe("waits");
    letGo.give();
    await first;
    expect(await second).toBe(6300);
  });

  it("a night that had been full, not closed, says that it was opened", async () => {
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = values || '{"stopSell": true}', source = 'taken_over_shut' where rate_plan_id = ${standard} and date = ${night(25)}`,
      ),
    );
    await run((tx) =>
      tx.execute(
        sql`update availability_day set available = 0 where room_type_id = ${flat} and date = ${night(25)}`,
      ),
    );
    const opened = await run((tx) =>
      new DrizzleAriStore(tx).wereFull(home, [
        { roomTypeId: flat, date: night(25) },
        { roomTypeId: flat, date: night(26) },
      ]),
    );
    expect(opened).toBe(1);
    expect(await history(standard, 25)).toEqual([
      expect.objectContaining({
        source: "taken_over",
        by: null,
        change: { stopSell: [true, false] },
      }),
    ]);
  });

  it("what undo records remember of the time before is carried over as if it had been written down", async () => {
    const operation = (
      list: RateCell[],
      input: Record<string, unknown>,
      source: string,
      by?: string,
    ) =>
      run(async (tx) => {
        const repo = new DrizzlePropertyRepository(tx, ORG);
        const inverse = [];
        for (const c of list) {
          const [now] = await repo.rateCells(c.ratePlanId, c.date, c.date);
          const was = (f: string) => now!.values[f as keyof RestrictionValues] ?? null;
          const values = Object.fromEntries(Object.keys(c.values).map((f) => [f, was(f)]));
          inverse.push({ ...c, values: source === "undo" ? stated(values) : values });
        }
        await repo.applyRateCells(home, list, source, by);
        await repo.insertBulkOperation({
          id: Id.next(),
          propertyId: home,
          input,
          cellCount: list.length,
          inverse,
          ...(by ? { createdBy: by } : {}),
        });
      });
    const from = { ratePlanIds: [standard], ops: [] };
    await run((tx) => tx.execute(sql`delete from rate_change`));
    await operation(cells(standard, [14, 15, 16], { rate: 10000, maxStay: 5 }), from, "bulk", ANA);
    await operation(
      [...cells(standard, [15], { rate: 9000 }), ...cells(standard, [15], { rate: 9100 })],
      { kind: "cell_edit", edits: [] },
      "manual",
      KEY,
    );
    await operation(cells(standard, [15], { rate: 10000 }), { kind: "undo" }, "undo", ANA);
    const smart = { kind: "smart_pricing", how: "autopilot" };
    await operation(cells(standard, [16], { rate: 8800, minStay: 1 }), smart, "smart_pricing");
    await operation(cells(standard, [17], { rate: 12000 }), from, "bulk", ANA); // moves nothing

    const written = () =>
      run((tx) =>
        rawRows(
          tx,
          sql`select org_id, property_id, rate_plan_id, source, changed_by, changed_at, first_night, last_night, night_count, nights
              from rate_change where source <> 'derived' order by changed_at`,
        ),
      );
    const told = await written();
    expect(told).toHaveLength(4);
    await run((tx) => tx.execute(sql`delete from rate_change`));
    const folder = await migrationsFolder();
    const file = (await readdir(folder)).find((f) => f.endsWith("_price_history.sql"))!;
    const statements = (await readFile(join(folder, file), "utf8")).split(
      "--> statement-breakpoint",
    );
    const carried = statements.filter((q) => q.includes('INSERT INTO "rate_change"'));
    expect(carried).toHaveLength(1);
    await run((tx) => tx.execute(sql.raw(carried[0]!)));
    expect(await written()).toEqual(told);
  });

  it("old changes go", async () => {
    expect(await run((tx) => forgetPriceChanges(tx, "2020-01-01T00:00:00Z"))).toBe(0);
    await run((tx) =>
      tx.execute(sql`update rate_change set changed_at = '2025-01-01' where source = 'bulk'`),
    );
    expect(await run((tx) => forgetPriceChanges(tx, "2025-06-01T00:00:00Z"))).toBe(1);
    expect((await history(standard, 15)).map((c) => c.source)).toEqual(["undo", "manual"]);
  });
});
