import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createProperty,
  FakeClock,
  Id,
  ruleTemplate,
  type PricingRule,
  type RuleBasis,
  type SmartPricingMode,
} from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzleAuditWriter,
  DrizzlePropertyRepository,
  DrizzleYieldRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger, createCrypto } from "@pms/runtime";
import { recomputeAvailability } from "./availability.js";
import { extendHorizons } from "./horizon.js";
import {
  loadYieldViews,
  runDueYieldRules,
  runYield,
  simulateYield,
  switchYieldOff,
} from "./yield.js";
import { undoBulkOperation } from "./undo.js";

/**
 * Smart pricing (spec 06 §6.5) end to end: a rule changes nights on sale and nothing else, the
 * derived plan follows, every price can say why, a person's price is left alone, a booking puts
 * the listing up for its next run, and switching off gives every night its own price back.
 */
let handle: DbHandle;
const ORG = Id.next();
const actor = { type: "system" as const, id: "t" };
const log = createLogger({ level: "silent", service: "test" });
// a Tuesday
const clock = new FakeClock("2026-09-01T12:00:00Z");
const crypto = createCrypto("0".repeat(64));
const deps = () => ({ db: handle.db, clock, crypto, log });
const by = { sha256Hex: (s: string) => crypto.sha256Hex(s), surface: "test" };
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);

interface Listing {
  id: string;
  plan: string;
  roomType: string;
  units: string[];
}
let flat: Listing;
let house: Listing;
let cheaper: string;

const cell = (plan: string, date: string) =>
  run(async (tx) => {
    const [r] = await rawRows<{
      values: { rate: number; minStay?: number };
      rules: RuleBasis | null;
      source: string;
      sync_state: string;
      version: number;
    }>(
      tx,
      sql`select values, rules, source, sync_state, version from rate_day where rate_plan_id = ${plan} and date = ${date}`,
    );
    return r!;
  });
const setMode = (l: Listing, mode: SmartPricingMode) =>
  run((tx) => new DrizzleYieldRepository(tx, ORG).setMode([l.id], mode));
const addRule = (over: Partial<PricingRule> & Pick<PricingRule, "condition" | "action">) =>
  run(async (tx) => {
    const id = Id.next();
    await new DrizzleYieldRepository(tx, ORG).insertRule({
      id,
      name: over.name ?? over.condition.kind,
      propertyIds: null,
      ...over,
    });
    return id;
  });
const clearRules = () =>
  run(async (tx) => {
    await tx.execute(sql`delete from yield_rule`);
    await tx.execute(sql`update yield_settings set due_at = now()`);
  });
/** Database clock vs FakeClock: age every cell past the hold, as `pricing.int.test.ts` does. */
const age = (hours = 72) =>
  run((tx) =>
    tx.execute(
      sql`update rate_day set updated_at = ${new Date(Date.parse(clock.now().toString()) - hours * 3_600_000).toISOString()}`,
    ),
  );
const block = (l: Listing, from: string, to: string) =>
  run(async (tx) => {
    await tx.execute(sql`insert into unit_block (id, org_id, property_id, room_type_id, unit_id, date_from, date_to, reason, reduces_availability)
      values (${Id.next()}, ${ORG}, ${l.id}, ${l.roomType}, ${l.units[0]!}, ${from}, ${to}, 'maintenance', true)`);
    await recomputeAvailability(tx, ORG, l.id, l.roomType, from, to, Date.now(), "block");
  });
/** Take back the listing's newest operation, the way the calendar's "Undo" does. */
const undoLast = (l: Listing) =>
  run(async (tx) => {
    const [op] = await new DrizzlePropertyRepository(tx, ORG).listBulkOperations(l.id, 1);
    return undoBulkOperation(tx, ORG, {
      propertyId: l.id,
      operationId: op!.id,
      nowMs: clock.now().epochMilliseconds,
    });
  });
/** A person's edit with its undo record, as the calendar writes it. */
const edit = (l: Listing, date: string, values: { rate?: number; minStay?: number }) =>
  run(async (tx) => {
    const repo = new DrizzlePropertyRepository(tx, ORG);
    const cells = [{ ratePlanId: l.plan, date, values }];
    const inverse = await repo.snapshot(cells);
    await repo.applyRateCells(l.id, cells, "manual");
    await repo.insertBulkOperation({
      id: Id.next(),
      propertyId: l.id,
      input: { kind: "cell_edit" },
      cellCount: 1,
      inverse,
    });
  });
const due = (l: Listing) =>
  run(async (tx) => (await new DrizzleYieldRepository(tx, ORG).settings([l.id])).get(l.id)!);

async function listing(title: string, city: string): Promise<Listing> {
  const created = await withTenant(handle.db, { orgId: ORG, actor }, (tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 60,
        webhookCredentials: async () => ({ token: Id.next(), secretSealed: "s:x" }),
      },
      { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  const { property, ratePlans, roomTypes, units } = created.value;
  await run((tx) =>
    tx.execute(
      sql`update property set address = jsonb_build_object('city', ${city}::text), state = 'live' where id = ${property.id}`,
    ),
  );
  return {
    id: property.id,
    plan: ratePlans[0]!.id,
    roomType: roomTypes[0]!.id,
    units: units.map((u) => u.id),
  };
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-yield", country: "PT", defaultCurrency: "EUR" }),
  );
  flat = await listing("Alfama Loft", "Lisboa");
  house = await listing("Graça House", " lisboa ");
  await extendHorizons({ db: handle.db, clock, log });
  await run(async (tx) => {
    const repo = new DrizzlePropertyRepository(tx, ORG);
    cheaper = Id.next();
    await repo.addDerivedRatePlan({
      id: cheaper,
      propertyId: flat.id,
      parentRatePlanId: flat.plan,
      title: "Non-refundable",
      option: { kind: "percent", direction: "decrease", value: 1000 },
    });
    await tx.execute(
      sql`update rate_day set values = values || '{"rate": 10000, "minStay": 2}'::jsonb, source = 'seed' where rate_plan_id in (${flat.plan}, ${house.plan})`,
    );
    await tx.execute(
      sql`update rate_day set values = values || '{"rate": 9000, "minStay": 2}'::jsonb where rate_plan_id = ${cheaper}`,
    );
  });
  await age();
});
afterAll(() => handle.close());

describe("off by default", () => {
  it("nothing runs until somebody switches a listing on", async () => {
    await addRule({ name: "Weekend", ...ruleTemplate("weekend", "2026-09-01") });
    expect(await runDueYieldRules(deps())).toEqual([]);
    expect((await cell(flat.plan, "2026-09-04")).values.rate).toBe(10_000);
  });
});

describe("suggestions (YR-4)", () => {
  it("counts what it would change and writes nothing", async () => {
    await setMode(flat, "suggest");
    const [r] = await runDueYieldRules(deps());
    // 60 nights from 2026-09-01 hold 9 Fridays and 9 Saturdays (the last on 30 and 31 October)
    expect(r).toMatchObject({ applied: false, operationId: null });
    expect(r!.summary.raised).toBe(r!.summary.nights);
    expect(r!.summary.upliftMinor).toBe(r!.summary.nights * 1_200);
    expect((await cell(flat.plan, "2026-09-04")).rules).toBeNull();
    // the listing is up to date until something changes
    expect((await due(flat)).dueAt).toBeNull();
    expect(await runDueYieldRules(deps())).toEqual([]);
  });

  it("the person who decides applies it with one call, as themselves", async () => {
    const user = Id.next();
    const r = await run(async (tx) => {
      const rules = await new DrizzleYieldRepository(tx, ORG).rules();
      const [view] = await loadYieldViews(tx, ORG, [flat.id], clock, rules);
      return runYield(tx, ORG, view!, rules, clock, { ...by, user: { id: user } }, true);
    });
    expect(r).toMatchObject({ applied: true });
    // nothing is waiting for a decision any more
    expect((await due(flat)).summary).toMatchObject({ nights: 0, upliftMinor: 0 });
    const friday = await cell(flat.plan, "2026-09-04");
    expect(friday.values.rate).toBe(11_200);
    expect(friday).toMatchObject({ source: "yield_rule", sync_state: "pending" });
    expect(friday.rules).toMatchObject({
      base: { rate: 10_000 },
      steps: [{ name: "Weekend", kind: "weekday", adjustBps: 1200, version: 1 }],
    });
    // the derived plan follows its parent, and has no rules of its own
    const child = await cell(cheaper, "2026-09-04");
    expect(child.values.rate).toBe(10_080);
    expect(child.rules).toBeNull();
    // Thursday was never touched
    expect((await cell(flat.plan, "2026-09-03")).version).toBe(1);
    const [audit] = await run((tx) =>
      rawRows<{ actor: { type: string; id: string }; after: { nights: unknown[] } }>(
        tx,
        sql`select actor, after from audit_log where action = 'ari:yield_rule' order by seq desc limit 1`,
      ),
    );
    expect(audit!.actor).toEqual({ type: "user", id: user });
    expect(audit!.after.nights).toHaveLength(r!.summary.nights);
  });

  it("undoing the run puts every night back and pauses the rules there", async () => {
    await setMode(flat, "auto");
    const r = await undoLast(flat);
    expect(r).toMatchObject({ ok: true, paused: true });
    const friday = await cell(flat.plan, "2026-09-04");
    expect(friday.values.rate).toBe(10_000);
    expect(friday).toMatchObject({ rules: null, source: "undo" });
    expect((await cell(cheaper, "2026-09-04")).values.rate).toBe(9_000);
    // otherwise the next run would do it all again
    expect((await due(flat)).mode).toBe("suggest");
    // the undo is an operation like any other: taking it back brings the rules' prices back
    expect(await undoLast(flat)).toMatchObject({ ok: true, paused: false });
    expect(await cell(flat.plan, "2026-09-04")).toMatchObject({
      values: { rate: 11_200 },
      rules: { base: { rate: 10_000 }, steps: [{ name: "Weekend" }] },
      source: "yield_rule",
    });
    expect(await undoLast(flat)).toMatchObject({ ok: true });
    expect((await cell(flat.plan, "2026-09-04")).values.rate).toBe(10_000);
    // an operation of another listing, or one undone already, is refused
    const [op] = await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).listBulkOperations(flat.id, 9),
    );
    const of = (propertyId: string, operationId: string) =>
      run((tx) => undoBulkOperation(tx, ORG, { propertyId, operationId, nowMs: Date.now() }));
    expect(await of(house.id, op!.id)).toEqual({ ok: false, reason: "not_found" });
    const undone = (
      await run((tx) => new DrizzlePropertyRepository(tx, ORG).listBulkOperations(flat.id, 9))
    ).find((o) => o.state === "undone");
    expect(await of(flat.id, undone!.id)).toEqual({ ok: false, reason: "already_undone" });
  });
});

describe("automatic", () => {
  it("applies by itself, names the rules as the actor, and is stable", async () => {
    await age();
    await setMode(flat, "auto");
    const [r] = await runDueYieldRules(deps());
    expect(r).toMatchObject({ applied: true });
    expect((await cell(flat.plan, "2026-09-05")).values.rate).toBe(11_200);
    const [audit] = await run((tx) =>
      rawRows<{ actor: unknown }>(
        tx,
        sql`select actor from audit_log where action = 'ari:yield_rule' order by seq desc limit 1`,
      ),
    );
    expect(audit!.actor).toEqual({ type: "automation", id: "yield_rule" });
    // its own write does not make the listing due again
    expect(await runDueYieldRules(deps())).toEqual([]);
    // when the listing's day turns it runs, and finds nothing to change
    clock.advance({ hours: 12 });
    const [next] = await runDueYieldRules(deps());
    expect(next).toMatchObject({ applied: false, summary: { nights: 0 } });
  });

  it("a booking or a block makes the listing due, and a gap accepts a short stay for less", async () => {
    await addRule({ name: "Gap nights", ...ruleTemplate("gap", "2026-09-02") });
    // two blocks around Tuesday 15 and Wednesday 16 September
    await block(flat, "2026-09-12", "2026-09-15");
    await block(flat, "2026-09-17", "2026-09-20");
    expect((await due(flat)).dueAt).not.toBeNull();
    const [r] = await runDueYieldRules(deps());
    expect(r).toMatchObject({ applied: true });
    // the last night of the gap can only be a one-night stay
    const last = await cell(flat.plan, "2026-09-16");
    expect(last.values).toMatchObject({ rate: 9_500, minStay: 1 });
    expect(last.rules).toMatchObject({ base: { rate: 10_000, minStay: 2 } });
    expect((await cell(flat.plan, "2026-09-15")).values).toMatchObject({ rate: 9_500, minStay: 2 });
    expect((await cell(cheaper, "2026-09-16")).values).toMatchObject({ rate: 8_550, minStay: 1 });
    // a night that is not on sale keeps the price it had
    expect((await cell(flat.plan, "2026-09-13")).values.rate).toBe(10_000);
  });

  it("the gap closes: the nights go back to their own price and minimum stay", async () => {
    await run(async (tx) => {
      await tx.execute(
        sql`update unit_block set cancelled_at = now() where property_id = ${flat.id} and date_from = '2026-09-17'`,
      );
      await recomputeAvailability(
        tx,
        ORG,
        flat.id,
        flat.roomType,
        "2026-09-17",
        "2026-09-20",
        Date.now(),
        "block",
      );
    });
    await runDueYieldRules(deps());
    const c = await cell(flat.plan, "2026-09-16");
    expect(c.values).toMatchObject({ rate: 10_000, minStay: 2 });
    expect(c.rules).toBeNull();
  });
});

describe("a person's price wins (YR-5)", () => {
  it("a price typed by hand is kept, and becomes the night's own", async () => {
    // Friday 11 September is priced by the weekend rule; the minimum stay is not
    expect((await cell(flat.plan, "2026-09-11")).values.rate).toBe(11_200);
    await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        flat.id,
        [{ ratePlanId: flat.plan, date: "2026-09-11", values: { rate: 15_000 } }],
        "manual",
      ),
    );
    const c = await cell(flat.plan, "2026-09-11");
    expect(c.values.rate).toBe(15_000);
    expect(c.rules).toBeNull();
    await setMode(flat, "auto");
    const [r] = await runDueYieldRules(deps());
    expect(r!.summary.held).toBe(1);
    expect((await cell(flat.plan, "2026-09-11")).values.rate).toBe(15_000);
    // once the hold is over, the rule works from the price the person chose
    await age();
    await setMode(flat, "auto");
    await runDueYieldRules(deps());
    expect((await cell(flat.plan, "2026-09-11")).values.rate).toBe(16_800);
    expect((await cell(flat.plan, "2026-09-11")).rules).toMatchObject({ base: { rate: 15_000 } });
  });

  it("undoing a price typed by hand puts the night back under its rule", async () => {
    // Saturday 12 is blocked; Friday 18 is priced by the weekend rule
    const before = await cell(flat.plan, "2026-09-18");
    expect(before.rules).toMatchObject({ base: { rate: 10_000 }, steps: [{ name: "Weekend" }] });
    await edit(flat, "2026-09-18", { rate: 19_900 });
    expect((await cell(flat.plan, "2026-09-18")).rules).toBeNull();
    // the minimum stay changed afterwards is not part of what is undone
    await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        flat.id,
        [{ ratePlanId: flat.plan, date: "2026-09-18", values: { minStay: 4 } }],
        "manual",
      ),
    );
    expect(await undoLast(flat)).toMatchObject({ ok: true, paused: false });
    const after = await cell(flat.plan, "2026-09-18");
    expect(after.values).toMatchObject({ rate: before.values.rate, minStay: 4 });
    expect(after.rules).toEqual(before.rules);
    expect(after.source).toBe("yield_rule");
    expect((await due(flat)).mode).toBe("auto");
  });

  it("only the field a person changed becomes their own", async () => {
    await block(flat, "2026-09-22", "2026-09-24");
    await block(flat, "2026-09-25", "2026-09-27");
    await runDueYieldRules(deps());
    // Thursday 24 September, one free night: cheaper and one night minimum
    expect((await cell(flat.plan, "2026-09-24")).rules).toMatchObject({
      base: { rate: 10_000, minStay: 2 },
    });
    await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        flat.id,
        [{ ratePlanId: flat.plan, date: "2026-09-24", values: { rate: 12_000 } }],
        "manual",
      ),
    );
    const c = await cell(flat.plan, "2026-09-24");
    expect(c.values).toMatchObject({ rate: 12_000, minStay: 1 });
    expect(c.rules!.base).toEqual({ minStay: 2 });
  });

  it("a price typed while the rules were running is not overwritten", async () => {
    await clearRules();
    await addRule({
      name: "Every night",
      condition: { kind: "weekday", days: ["mo", "tu", "we", "th", "fr", "sa", "su"] },
      action: { adjustBps: 2000, minStay: null },
    });
    await age();
    const rules = await run((tx) => new DrizzleYieldRepository(tx, ORG).rules());
    const [view] = await run((tx) => loadYieldViews(tx, ORG, [house.id], clock, rules));
    await setMode(house, "auto");
    await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        house.id,
        [{ ratePlanId: house.plan, date: "2026-10-01", values: { rate: 22_200 } }],
        "manual",
      ),
    );
    const r = await run((tx) => runYield(tx, ORG, view!, rules, clock, by));
    expect(r).toMatchObject({ applied: true });
    expect((await cell(house.plan, "2026-10-01")).values.rate).toBe(22_200);
    expect((await cell(house.plan, "2026-10-02")).values.rate).toBe(12_000);
    // the change that came in while it ran is still due
    expect((await due(house)).dueAt).not.toBeNull();
  });

  it("a pinned night stays as it is until it is handed back", async () => {
    await age();
    const nights = [{ ratePlanId: house.plan, date: "2026-10-05" }];
    const pin = (on: boolean) =>
      run((tx) => new DrizzleYieldRepository(tx, ORG).pin(house.id, nights, on));
    await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        house.id,
        [{ ratePlanId: house.plan, date: "2026-10-05", values: { rate: 30_000 } }],
        "manual",
      ),
    );
    expect(await pin(true)).toBe(1);
    await age();
    await setMode(house, "auto");
    await runDueYieldRules(deps());
    expect((await cell(house.plan, "2026-10-05")).values.rate).toBe(30_000);
    // nor does a recommendation from a pricing engine move it
    const held = await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).manualEditedAt(
        [house.plan],
        "2026-10-05",
        "2026-10-05",
      ),
    );
    expect(Date.now() - Date.parse(held.get(`${house.plan}|2026-10-05`)!)).toBeLessThan(60_000);
    expect(await pin(false)).toBe(1);
    await setMode(house, "auto");
    await runDueYieldRules(deps());
    expect((await cell(house.plan, "2026-10-05")).values.rate).toBe(36_000);
  });

  it("keeping a price the rules set and handing it back never prices the night twice", async () => {
    const night = [{ ratePlanId: house.plan, date: "2026-10-06" }];
    const pin = (on: boolean) =>
      run((tx) => new DrizzleYieldRepository(tx, ORG).pin(house.id, night, on));
    const before = await cell(house.plan, "2026-10-06");
    expect(before.values.rate).toBe(12_000);
    expect(await pin(true)).toBe(1);
    expect(await pin(true)).toBe(0);
    expect((await cell(house.plan, "2026-10-06")).rules).toEqual({ ...before.rules, pinned: true });
    expect(await pin(false)).toBe(1);
    await setMode(house, "auto");
    await runDueYieldRules(deps());
    expect((await cell(house.plan, "2026-10-06")).values.rate).toBe(12_000);
    expect((await cell(house.plan, "2026-10-06")).rules).toEqual(before.rules);
  });
});

describe("limits and neighbours", () => {
  it("a plan's own highest price stops the rule, and the run says how often", async () => {
    await run((tx) =>
      new DrizzleYieldRepository(tx, ORG).setPriceLimits(house.plan, {
        floorMinor: 8_000,
        ceilingMinor: 11_500,
      }),
    );
    await setMode(house, "auto");
    const [r] = await runDueYieldRules(deps());
    expect((await cell(house.plan, "2026-10-02")).values.rate).toBe(11_500);
    expect((await cell(house.plan, "2026-10-02")).rules!.stopped).toBe("ceiling");
    expect(r!.summary.stopped.ceiling).toBeGreaterThan(30);
  });

  it("a rule about the city makes the neighbours due when one of them sells", async () => {
    await clearRules();
    await addRule({
      name: "Lisbon is filling up",
      condition: { kind: "occupancy", measure: "city", minPct: 50, maxPct: null, withinDays: null },
      action: { adjustBps: 1000, minStay: null },
    });
    await setMode(house, "auto");
    await age();
    await runDueYieldRules(deps());
    expect((await cell(house.plan, "2026-10-12")).rules).toBeNull();
    expect((await due(house)).dueAt).toBeNull();
    // one of the two Lisbon flats sells 12 October
    await run(async (tx) => {
      const [booking, room] = [Id.next(), Id.next()];
      await tx.execute(sql`insert into booking (id, org_id, property_id, channex_booking_id, status, arrival_date, departure_date, currency, total_amount_minor)
        values (${booking}, ${ORG}, ${flat.id}, ${booking}, 'new', '2026-10-12', '2026-10-13', 'EUR', 10000)`);
      await tx.execute(sql`insert into booking_room (id, org_id, booking_id, room_type_id, checkin_date, checkout_date, occupancy, guest_names, amount_minor)
        values (${room}, ${ORG}, ${booking}, ${flat.roomType}, '2026-10-12', '2026-10-13', '{"adults": 2, "children": 0, "infants": 0}', '[]', 10000)`);
      await tx.execute(sql`insert into booking_room_day (org_id, booking_room_id, property_id, room_type_id, date, amount_minor)
        values (${ORG}, ${room}, ${flat.id}, ${flat.roomType}, '2026-10-12', 10000)`);
      await recomputeAvailability(
        tx,
        ORG,
        flat.id,
        flat.roomType,
        "2026-10-12",
        "2026-10-12",
        Date.now(),
        "booking",
      );
    });
    expect((await due(house)).dueAt).not.toBeNull();
    await runDueYieldRules(deps());
    expect((await cell(house.plan, "2026-10-12")).values.rate).toBe(11_000);
    expect((await cell(house.plan, "2026-10-13")).rules).toBeNull();
  });
});

describe("the kill switch (YR-6)", () => {
  it("gives every night its own price back", async () => {
    const ruled = () =>
      run(async (tx) => {
        const [r] = await rawRows<{ n: number }>(
          tx,
          sql`select count(*)::int as n from rate_day where rules is not null and property_id = ${house.id}`,
        );
        return r!.n;
      });
    expect(await ruled()).toBeGreaterThan(0);
    const r = await run((tx) => switchYieldOff(tx, ORG, [house.id], clock, by, true));
    expect(r.nights).toBe(1);
    expect(await ruled()).toBe(0);
    expect((await cell(house.plan, "2026-10-12")).values.rate).toBe(10_000);
    expect((await due(house)).mode).toBe("off");
    expect((await runDueYieldRules(deps())).map((x) => x.propertyId)).not.toContain(house.id);
  });

  it("or keeps today's prices as the listing's own", async () => {
    await setMode(house, "auto");
    await runDueYieldRules(deps());
    expect((await cell(house.plan, "2026-10-12")).values.rate).toBe(11_000);
    await run((tx) => switchYieldOff(tx, ORG, [house.id], clock, by, false));
    const c = await cell(house.plan, "2026-10-12");
    expect(c.values.rate).toBe(11_000);
    expect(c.rules).toBeNull();
  });
});

describe("looking back (YR-3)", () => {
  it("counts sold and empty nights of the last 90 days", async () => {
    clock.set("2026-10-20T12:00:00Z");
    const rules = await run((tx) => new DrizzleYieldRepository(tx, ORG).rules());
    const r = await run((tx) => simulateYield(tx, ORG, flat.id, rules, clock));
    expect(r).toMatchObject({ soldNights: 1, changed: 0 });
    // 90 nights, minus one sold, minus the blocked ones (12-14, 22-23 and 25-26 September)
    expect(r!.emptyNights).toBe(90 - 1 - 3 - 2 - 2);
  });
});

describe("the audit chain", () => {
  it("still verifies after every run", async () => {
    const r = await run((tx) => new DrizzleAuditWriter(tx, (s) => crypto.sha256Hex(s)).verify(ORG));
    expect(r.ok).toBe(true);
  });
});
