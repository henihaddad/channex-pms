import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createProperty,
  FakeClock,
  Id,
  LocalDate,
  ruleTemplate,
  type Opportunity,
  type OpportunityKind,
} from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzleOpportunityRepository,
  DrizzlePropertyRepository,
  DrizzleYieldRepository,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createCrypto, createLogger } from "@pms/runtime";
import { rollup } from "./analytics.js";
import { recomputeAvailability } from "./availability.js";
import { extendHorizons } from "./horizon.js";
import { findOpportunities } from "./opportunities.js";
import { undoBulkOperation } from "./undo.js";

/**
 * Opportunities (spec 11 §11.8) end to end: they are found in the calendar as it is, one press
 * writes what the page said and an undo brings the opportunity back, a "not now" holds for as
 * long as it says, and nights sold afterwards are counted once.
 */
let handle: DbHandle;
const ORG = Id.next();
const STAFF = Id.next();
const actor = { type: "system" as const, id: "t" };
const log = createLogger({ level: "silent", service: "test" });
// a Tuesday
const clock = new FakeClock("2026-09-01T12:00:00Z");
const crypto = createCrypto("0".repeat(64));
const mailer = { send: async () => {} };
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);

interface Listing {
  id: string;
  plan: string;
  roomType: string;
}
let flat: Listing;
let loft: Listing;
let house: Listing;

async function listing(title: string): Promise<Listing> {
  const created = await withTenant(handle.db, { orgId: ORG, actor }, (tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 90,
        webhookCredentials: async () => ({ token: Id.next(), secretSealed: "s:x" }),
      },
      { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  const { property, ratePlans, roomTypes } = created.value;
  return { id: property.id, plan: ratePlans[0]!.id, roomType: roomTypes[0]!.id };
}

/** A stay, with the days between booking and arrival; `soldNow` stamps it after what was decided. */
async function sell(
  l: Listing,
  arrival: string,
  nights: number,
  over: {
    lead?: number;
    price?: number;
    channel?: string;
    payment?: "ota" | "property";
    soldNow?: boolean;
  } = {},
): Promise<string> {
  const from = LocalDate.parse(arrival);
  const departure = from.plusDays(nights).toString();
  const price = over.price ?? 10_000;
  const booked = from.minusDays(over.lead ?? 20).toString();
  return run(async (tx) => {
    const [booking, room] = [Id.next(), Id.next()];
    await tx.execute(sql`insert into booking (id, org_id, property_id, channex_booking_id, ota_name, status, arrival_date, departure_date, currency, total_amount_minor, payment_collect, created_at)
      values (${booking}, ${ORG}, ${l.id}, ${booking}, ${over.channel ?? "Airbnb"}, 'new', ${arrival}, ${departure}, 'EUR', ${price * nights}, ${over.payment ?? "ota"},
        ${over.soldNow ? sql`now() + interval '1 minute'` : sql`${booked}::timestamptz`})`);
    await tx.execute(sql`insert into booking_room (id, org_id, booking_id, room_type_id, rate_plan_id, checkin_date, checkout_date, occupancy, guest_names, amount_minor)
      values (${room}, ${ORG}, ${booking}, ${l.roomType}, ${l.plan}, ${arrival}, ${departure}, '{"adults": 2, "children": 0, "infants": 0}', '[]', ${price * nights})`);
    for (let i = 0; i < nights; i++)
      await tx.execute(sql`insert into booking_room_day (org_id, booking_room_id, property_id, room_type_id, date, amount_minor)
        values (${ORG}, ${room}, ${l.id}, ${l.roomType}, ${from.plusDays(i).toString()}, ${price})`);
    const last = from.plusDays(nights - 1).toString();
    if (last >= "2026-09-01")
      await recomputeAvailability(tx, ORG, l.id, l.roomType, arrival, last, Date.now(), "booking");
    return booking;
  });
}

const scan = (ids?: string[]) =>
  run(async (tx) => (await findOpportunities(tx, ORG, clock, ids)).opportunities);
const found = async (kind: OpportunityKind, l?: Listing) =>
  (await scan()).filter((o) => o.kind === kind && (!l || o.propertyId === l.id));
const repo = <T>(fn: (r: DrizzleOpportunityRepository) => Promise<T>) =>
  run((tx) => fn(new DrizzleOpportunityRepository(tx, ORG)));
const rates = (l: Listing, date: string) =>
  run(async (tx) => {
    const [cell] = await new DrizzlePropertyRepository(tx, ORG).snapshot([
      { ratePlanId: l.plan, date, values: { rate: 0, minStay: 0, stopSell: false } },
    ]);
    return cell!.values;
  });

/** What the button does: the values with their inverse, and one entry in the list. */
const press = (items: Opportunity[]) =>
  run(async (tx) => {
    const properties = new DrizzlePropertyRepository(tx, ORG);
    const done = [];
    for (const o of items) {
      const inverse = await properties.snapshot(o.changes);
      await properties.applyRateCells(o.propertyId, o.changes, "manual", STAFF);
      const operationId = Id.next();
      await properties.insertBulkOperation({
        id: operationId,
        propertyId: o.propertyId,
        input: { kind: "opportunity" },
        cellCount: o.changes.length,
        inverse,
      });
      done.push({ opportunity: o, operationId });
    }
    return (await new DrizzleOpportunityRepository(tx, ORG).record("done", done, STAFF))!;
  });

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-opp", country: "PT", defaultCurrency: "EUR" }),
  );
  flat = await listing("Alfama Loft");
  loft = await listing("Bairro Studio");
  house = await listing("Graça House");
  await run((tx) =>
    tx.execute(
      sql`update property set address = '{"city": "Lisboa"}', state = 'live', created_at = '2026-07-01'`,
    ),
  );
  await extendHorizons({ db: handle.db, clock, log });
  await run((tx) =>
    tx.execute(
      sql`update rate_day set values = values || '{"rate": 10000, "minStay": 3}'::jsonb, source = 'seed'`,
    ),
  );
  // July and August: long stays booked ahead, and short ones booked in the last week
  for (const l of [flat, loft, house])
    for (let week = 0; week < 8; week++) {
      const monday = LocalDate.parse("2026-07-06").plusDays(week * 7);
      if (monday.plusDays(6).toString() >= "2026-08-31") break;
      await sell(l, monday.toString(), 3, { lead: 40 });
      await sell(l, monday.plusDays(4).toString(), 2, { lead: 3 });
    }
  await rollup({ db: handle.db, clock, crypto, log, mailer }, ORG, "2026-07-01", "2026-11-30");
});
afterAll(() => handle.close());

describe("what the calendar says", () => {
  it("a gap nobody can book, between two stays", async () => {
    await sell(flat, "2026-09-14", 3);
    await sell(flat, "2026-09-19", 3);
    const [gap, ...rest] = await found("gap", flat);
    expect(rest).toEqual([]);
    expect(gap).toMatchObject({
      nights: ["2026-09-17", "2026-09-18"],
      amountMinor: 20_000,
      facts: { kind: "gap", length: 2, minStay: 3 },
    });
    expect(gap!.changes).toEqual(
      ["2026-09-17", "2026-09-18"].map((date) => ({
        ratePlanId: flat.plan,
        date,
        values: { minStay: 2 },
      })),
    );
  });

  it("how long late guests stay, and how many of this week's free nights still sell", async () => {
    const [late] = await found("late_stay", loft);
    // half of the summer's guests booked three days ahead and stayed two nights
    expect(late).toMatchObject({ facts: { kind: "late_stay", usual: 2, minStay: 3 } });
    expect(late!.nights).toHaveLength(11);
    expect(late!.chancePct).toBeGreaterThan(0);
    expect(late!.chancePct).toBeLessThan(60);
  });

  it("closed nights without a note, and none that somebody explained", async () => {
    await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).applyRateCells(
        house.id,
        ["2026-09-24", "2026-09-25", "2026-10-06"].map((date) => ({
          ratePlanId: house.plan,
          date,
          values: { stopSell: true },
        })),
        "manual",
        STAFF,
      ),
    );
    await run((tx) =>
      tx.execute(sql`update property set settings = settings || jsonb_build_object('nightNotes',
        jsonb_build_object(${`${house.plan}|2026-10-06`}::text, '{"note": "The boiler is replaced"}'::jsonb)) where id = ${house.id}`),
    );
    const closed = await found("closed", house);
    expect(closed.map((o) => o.nights)).toEqual([["2026-09-24", "2026-09-25"]]);
    expect(closed[0]!.changes.every((c) => c.values.stopSell === false)).toBe(true);
  });

  it("a guest who leaves before free nights, and one who arrives owing money", async () => {
    const staying = await sell(house, "2026-08-30", 4, { channel: "direct", payment: "property" });
    const [extend] = await found("extend", house);
    // free for longer than anybody stays on: three nights are asked for
    expect(extend).toMatchObject({
      key: `extend:${staying}`,
      nights: ["2026-09-03", "2026-09-04", "2026-09-05"],
      amountMinor: 30_000,
      changes: [],
    });
    const [unpaid] = await found("unpaid", house);
    expect(unpaid).toMatchObject({ key: `unpaid:${staying}`, amountMinor: 40_000 });
    // a channel that collects the money itself never shows up here
    expect((await found("unpaid")).length).toBe(1);
  });

  it("a channel that stopped, and one the other listings earn on", async () => {
    const connect = (l: Listing, adapter: string, state: string) =>
      run((tx) =>
        tx.execute(sql`insert into channel_connection (id, org_id, property_id, adapter_code, state, is_active)
          values (${Id.next()}, ${ORG}, ${l.id}, ${adapter}, ${state}, ${state === "active"})`),
      );
    await connect(flat, "airbnb", "active");
    await connect(loft, "airbnb", "active");
    expect((await found("channel_missing")).map((o) => o.propertyId)).toEqual([house.id]);
    expect((await found("channel_missing"))[0]!.amountMinor).toBeGreaterThan(0);
    await connect(house, "airbnb", "error");
    expect(await found("channel_missing")).toEqual([]);
    expect((await found("channel_off")).map((o) => o.propertyId)).toEqual([house.id]);
  });

  it("asking about one listing changes which answers come back, never what they say", async () => {
    const all = await scan();
    expect(new Set(all.map((o) => o.kind)).size).toBeGreaterThanOrEqual(6);
    for (const l of [flat, loft, house])
      expect(await scan([l.id])).toEqual(all.filter((o) => o.propertyId === l.id));
  });

  it("no night is in two of them, so their amounts add up", async () => {
    const seen = new Set<string>();
    for (const o of await scan())
      if (o.changes.length > 0)
        for (const night of o.nights) {
          const key = `${o.roomTypeId}|${night}`;
          expect(seen.has(key)).toBe(false);
          seen.add(key);
        }
  });

  it("a rule that looks after something ends the advice about it", async () => {
    expect((await found("late_stay", loft)).length).toBe(1);
    const rule = Id.next();
    await run((tx) =>
      new DrizzleYieldRepository(tx, ORG).insertRule({
        id: rule,
        name: "Last minute",
        propertyIds: [loft.id],
        ...ruleTemplate("last_minute", "2026-09-01"),
      }),
    );
    // a rule that is written but not switched on changes nothing
    expect((await found("late_stay", loft)).length).toBe(1);
    await run((tx) => new DrizzleYieldRepository(tx, ORG).setMode([loft.id], "suggest"));
    // the rule lowers this week's prices and minimum stays: neither is brought up again
    expect(await found("late_stay", loft)).toEqual([]);
    expect(await found("soon", loft)).toEqual([]);
    // the other listings have no rule
    expect((await found("late_stay", flat)).length).toBe(1);
    await run(async (tx) => {
      await new DrizzleYieldRepository(tx, ORG).setMode([loft.id], "off");
      await tx.execute(sql`delete from yield_rule where id = ${rule}`);
    });
  });
});

describe("one press, and the way back", () => {
  it("writes what it said, disappears, and an undo on the calendar brings it back", async () => {
    const [gap] = await found("gap", flat);
    const id = await press([gap!]);
    expect((await rates(flat, "2026-09-17")).minStay).toBe(2);
    expect(await found("gap", flat)).toEqual([]);
    const [record] = await repo((r) => r.press(id));
    expect(record).toMatchObject({
      kind: "gap",
      decision: "done",
      undone: false,
      propertyTitle: "Alfama Loft",
      nights: ["2026-09-17", "2026-09-18"],
      soldNights: 0,
    });
    expect((await repo((r) => r.done(6))).map((r) => r.id)).toEqual([id]);

    // the calendar's own undo, not the page's
    const [operation] = await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).listBulkOperations(flat.id, 1),
    );
    await run((tx) =>
      undoBulkOperation(tx, ORG, {
        propertyId: flat.id,
        operationId: operation!.id,
        nowMs: Date.now(),
      }),
    );
    expect((await rates(flat, "2026-09-17")).minStay).toBe(3);
    expect((await found("gap", flat)).map((o) => o.key)).toEqual([gap!.key]);
    expect((await repo((r) => r.press(id)))[0]!.undone).toBe(true);
    expect(await repo((r) => r.done(6))).toEqual([]);
  });

  it("everything one press did is one entry and one undo", async () => {
    const all = (await scan()).filter((o) => o.kind === "gap" || o.kind === "closed");
    expect(new Set(all.map((o) => o.propertyId))).toEqual(new Set([flat.id, house.id]));
    const id = await press(all);
    expect((await repo((r) => r.press(id))).map((r) => r.kind).sort()).toEqual(["closed", "gap"]);
    const operations = await repo((r) => r.takeBack(id));
    expect(new Set(operations.map((o) => o.propertyId))).toEqual(new Set([flat.id, house.id]));
    for (const o of operations)
      await run((tx) => undoBulkOperation(tx, ORG, { ...o, nowMs: Date.now() }));
    // taking it back twice finds nothing left to take back
    expect(await repo((r) => r.takeBack(id))).toEqual([]);
    expect((await scan()).filter((o) => o.kind === "gap" || o.kind === "closed")).toEqual(all);
  });

  it("not now: gone for good for nights, and until the day it says for the rest", async () => {
    const [closed] = await found("closed", house);
    await repo((r) => r.record("hidden", [{ opportunity: closed!, hiddenUntil: null }], STAFF));
    expect(await found("closed", house)).toEqual([]);

    const [off] = await found("channel_off", house);
    await repo((r) =>
      r.record("hidden", [{ opportunity: off!, hiddenUntil: "2026-10-01" }], STAFF),
    );
    expect(await found("channel_off", house)).toEqual([]);
    clock.set("2026-09-30T12:00:00Z");
    expect(await found("channel_off", house)).toEqual([]);
    clock.set("2026-10-01T12:00:00Z");
    expect((await found("channel_off", house)).map((o) => o.key)).toEqual([off!.key]);
    clock.set("2026-09-01T12:00:00Z");
    // hiding is not doing: neither shows up as something that was done
    expect(await repo((r) => r.done(6))).toEqual([]);
  });
});

describe("what came of it", () => {
  it("counts nights sold afterwards, once, and only on the room and nights it was about", async () => {
    const [gap] = await found("gap", flat);
    const first = await press([gap!]);
    // a second press about one of the same nights
    const again = await press([{ ...gap!, nights: ["2026-09-18"], changes: [] }]);
    await sell(flat, "2026-09-17", 2, { price: 8_500, soldNow: true });
    // sold as well, but nobody did anything about these nights
    await sell(flat, "2026-09-25", 2, { price: 9_000, soldNow: true });
    const sold = async (id: string) =>
      (await repo((r) => r.press(id))).map((r) => [r.soldNights, r.soldMinor]);
    expect(await sold(first)).toEqual([[2, 17_000]]);
    expect(await sold(again)).toEqual([[1, 8_500]]);
    expect(await repo((r) => r.came("2020-01-01"))).toEqual([
      { currency: "EUR", nights: 2, minor: 17_000 },
    ]);
    expect(await repo((r) => r.came("2999-01-01"))).toEqual([]);
  });

  it("a cancelled booking gives the money back", async () => {
    await run((tx) =>
      tx.execute(
        sql`update booking_room_day set status = 'cancelled' where property_id = ${flat.id} and date = '2026-09-18'`,
      ),
    );
    expect(await repo((r) => r.came("2020-01-01"))).toEqual([
      { currency: "EUR", nights: 1, minor: 8_500 },
    ]);
  });

  it("the guest who was asked to stay on and did", async () => {
    const [extend] = await found("extend", house);
    await repo((r) => r.record("done", [{ opportunity: extend! }], STAFF));
    expect(await found("extend", house)).toEqual([]);
    const bookingId = extend!.key.slice("extend:".length);
    await run((tx) =>
      tx.execute(sql`insert into booking_room_day (org_id, booking_room_id, property_id, room_type_id, date, amount_minor)
        select ${ORG}, br.id, ${house.id}, ${house.roomType}, '2026-09-03', 9500 from booking_room br where br.booking_id = ${bookingId}`),
    );
    expect(await repo((r) => r.came("2020-01-01"))).toEqual([
      { currency: "EUR", nights: 2, minor: 18_000 },
    ]);
  });
});
