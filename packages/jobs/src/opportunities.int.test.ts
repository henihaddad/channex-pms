import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createProperty,
  DEFAULT_SMART_PRICING,
  FakeClock,
  Id,
  LocalDate,
  NO_BOOKING_RULES,
  type BookingRules,
  type Opportunity,
  type OpportunityKind,
  type RateCell,
  type RestrictionValues,
  type SmartPricingSettings,
} from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzleMessagingRepository,
  DrizzleOpportunityRepository,
  DrizzlePropertyRepository,
  DrizzleSmartPricingRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createCrypto, createLogger, DEV_MASTER_KEY } from "@pms/runtime";
import { rollup } from "./analytics.js";
import { recomputeAvailability, saveBookingRules } from "./availability.js";
import { extendHorizons } from "./horizon.js";
import { findOpportunities } from "./opportunities.js";
import { runSmartPricing } from "./smart-pricing.js";

/**
 * Opportunities (spec 11 §11.8) against a real database: they are found in the calendar as it is,
 * one press writes what the page said, an undo brings the opportunity back, a "not now" holds, and
 * nights sold afterwards are counted once.
 */
let handle: DbHandle;
const ORG = Id.next();
const STAFF = Id.next();
const log = createLogger({ level: "silent", service: "test" });
// a Tuesday
const TODAY = "2026-09-01";
const clock = new FakeClock(`${TODAY}T12:00:00Z`);
const nowMs = () => clock.now().epochMilliseconds;
const crypto = createCrypto(DEV_MASTER_KEY);
const mailer = { send: async () => {} };
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const repo = <T>(fn: (r: DrizzleOpportunityRepository) => Promise<T>) =>
  run((tx) => fn(new DrizzleOpportunityRepository(tx, ORG)));

interface Listing {
  id: string;
  plan: string;
  roomType: string;
}
let flat: Listing;
let loft: Listing;
let house: Listing;

async function listing(title: string): Promise<Listing> {
  const created = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        ...{ clock, orgId: ORG, horizonDays: 90 },
        webhookCredentials: async () => ({ token: Id.next(), secretSealed: "s:x" }),
      },
      { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  const { property, ratePlans, roomTypes } = created.value;
  return { id: property.id, plan: ratePlans[0]!.id, roomType: roomTypes[0]!.id };
}

interface Sold {
  /** Days between booking and arrival. */
  lead?: number;
  price?: number;
  channel?: string;
  /** Booked after everything that has been decided so far. */
  now?: boolean;
  guestId?: string;
}
/** A stay, as ingestion leaves it. */
async function sell(l: Listing, arrival: string, nights: number, over: Sold = {}): Promise<string> {
  const from = LocalDate.parse(arrival);
  const { lead = 20, price = 10_000, channel = "Airbnb", now = false, guestId } = over;
  const [bookingId, roomId] = [Id.next(), Id.next()];
  const stay = { checkinDate: arrival, checkoutDate: from.plusDays(nights).toString() };
  await run(async (tx) => {
    await tx.insert(schema.booking).values({
      ...{ id: bookingId, orgId: ORG, propertyId: l.id, channexBookingId: `cx-${bookingId}` },
      ...{ status: "new", otaName: channel, currency: "EUR", totalAmountMinor: price * nights },
      ...{ arrivalDate: stay.checkinDate, departureDate: stay.checkoutDate },
      guestId: guestId ?? null,
      createdAt: now
        ? sql`now() + interval '1 minute'`
        : `${from.minusDays(lead).toString()}T10:00:00Z`,
    });
    await tx.insert(schema.bookingRoom).values({
      ...{ id: roomId, orgId: ORG, bookingId, roomTypeId: l.roomType, ratePlanId: l.plan, ...stay },
      ...{ occupancy: { adults: 2, children: 0, infants: 0 }, guestNames: [] },
      amountMinor: price * nights,
    });
    await tx.insert(schema.bookingRoomDay).values(
      Array.from({ length: nights }, (_, i) => ({
        ...{ orgId: ORG, bookingRoomId: roomId, propertyId: l.id, roomTypeId: l.roomType },
        ...{ date: from.plusDays(i).toString(), amountMinor: price },
      })),
    );
    const last = from.plusDays(nights - 1).toString();
    if (last >= TODAY)
      await recomputeAvailability(tx, ORG, l.roomType, arrival, last, nowMs(), "booking");
  });
  return bookingId;
}

const scan = async (only?: string[]) =>
  (await run((tx) => findOpportunities(tx, ORG, clock, only))).opportunities;
const found = async (kind: OpportunityKind, l?: Listing) =>
  (await scan()).filter((o) => o.kind === kind && (!l || o.propertyId === l.id));
const nightsOf = (list: readonly Opportunity[]) => list.map((o) => o.nights);
const says = async (l: Listing, date: string) =>
  (await run((tx) => new DrizzlePropertyRepository(tx, ORG).rateCells(l.plan, date, date)))[0]!
    .values;
const write = (l: Listing, dates: string[], values: RestrictionValues, source = "manual") =>
  run((tx) =>
    new DrizzlePropertyRepository(tx, ORG).applyRateCells(
      l.id,
      dates.map((date) => ({ ratePlanId: l.plan, date, values })),
      source,
      STAFF,
    ),
  );
const smart = (l: Listing, over: Partial<SmartPricingSettings>) =>
  run((tx) =>
    new DrizzleSmartPricingRepository(tx, ORG).save(
      { ratePlanId: l.plan, propertyId: l.id },
      { ...DEFAULT_SMART_PRICING, ...over },
      STAFF,
      new Date().toISOString(),
    ),
  );

/** What the button does: the stay rules with their way back, and one entry in the list. */
async function press(items: readonly Opportunity[]): Promise<string> {
  const id = Id.next();
  await run(async (tx) => {
    const properties = new DrizzlePropertyRepository(tx, ORG);
    const done = [];
    for (const o of items) {
      const before = await properties.holdNights(o.propertyId, o.changes);
      const inverse = o.changes.map(({ ratePlanId, date, values }): RateCell => {
        const was = before.get(`${ratePlanId}|${date}`)!;
        const fields = Object.keys(values) as (keyof RestrictionValues)[];
        return { ratePlanId, date, values: Object.fromEntries(fields.map((f) => [f, was[f]])) };
      });
      await properties.applyRateCells(o.propertyId, o.changes, "opportunity", STAFF, {
        keepsPrice: true,
      });
      const operationId = Id.next();
      await properties.insertBulkOperation({
        ...{ id: operationId, propertyId: o.propertyId, inverse, cellCount: inverse.length },
        input: { kind: "opportunity" },
      });
      done.push({ opportunity: o, operationId });
    }
    await new DrizzleOpportunityRepository(tx, ORG).record(
      { id, decision: "done", by: STAFF },
      done,
    );
  });
  return id;
}
/** Undo, on the page or on the calendar: both take back what is written there. */
async function undo(pressId: string): Promise<string[]> {
  const written = await repo((r) => r.written(pressId));
  for (const { propertyId, operationId } of written)
    await run(async (tx) => {
      const properties = new DrizzlePropertyRepository(tx, ORG);
      const { inverse } = (await properties.getBulkOperation(operationId))!;
      await properties.applyRateCells(propertyId, inverse, "undo", STAFF, { keepsPrice: true });
      await properties.markBulkUndone(operationId);
    });
  return written.map((w) => w.propertyId);
}
const hide = async (opportunity: Opportunity, hiddenUntil: string | null = null) => {
  const id = Id.next();
  await repo((r) =>
    r.record({ id, decision: "hidden", by: STAFF }, [{ opportunity, hiddenUntil }]),
  );
  return id;
};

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
    tx.update(schema.property).set({ state: "live", createdAt: "2026-07-01T00:00:00Z" }),
  );
  await extendHorizons({ db: handle.db, clock, log });
  await run((tx) =>
    rawRows(
      tx,
      sql`update rate_day set values = values || '{"rate": 10000, "minStay": 3}'::jsonb, updated_at = '2026-08-01' returning 1`,
    ),
  );
  // July and August: long stays booked ahead, and short ones booked in the last week
  for (const l of [flat, loft, house])
    for (let week = 0; week < 7; week++) {
      const monday = LocalDate.parse("2026-07-06").plusDays(week * 7);
      await sell(l, monday.toString(), 3, { lead: 40 });
      await sell(l, monday.plusDays(4).toString(), 2, { lead: 3 });
    }
  await rollup({ db: handle.db, clock, crypto, log, mailer }, ORG, "2026-07-01", "2026-11-30");
}, 120_000);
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
    expect(gap!.changes).toMatchObject(
      ["2026-09-17", "2026-09-18"].map((date) => ({
        ...{ ratePlanId: flat.plan, date, values: { minStay: 2 } },
        expectedVersion: expect.any(Number) as number,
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

  it("closed nights without a note, and none that somebody explained or that came closed", async () => {
    await write(house, ["2026-09-24", "2026-09-25", "2026-10-06"], { stopSell: true });
    await write(house, ["2026-10-13", "2026-10-14"], { stopSell: true }, "airbnb_import");
    await run((tx) =>
      rawRows(
        tx,
        sql`update property set settings = settings || jsonb_build_object('nightNotes',
          jsonb_build_object(${`${house.plan}|2026-10-06`}::text, 'The boiler is replaced')) where id = ${house.id} returning 1`,
      ),
    );
    const closed = await found("closed", house);
    expect(nightsOf(closed)).toEqual([["2026-09-24", "2026-09-25"]]);
    expect(closed[0]!.changes.map((c) => c.values)).toEqual([
      { stopSell: false },
      { stopSell: false },
    ]);
  });

  it("a channel the other listings earn on, unless the listing has it already", async () => {
    const connect = (l: Listing, channel: string, state: string) =>
      run((tx) =>
        tx.insert(schema.channelConnection).values({
          ...{ id: Id.next(), orgId: ORG, propertyId: l.id, adapterCode: channel, state },
          isActive: state === "active",
        }),
      );
    await connect(flat, "AirBNB", "active");
    await connect(loft, "AirBNB", "active");
    const [missing, ...rest] = await found("channel_missing");
    expect(rest).toEqual([]);
    // 35 nights at 100.00 in half a year
    expect(missing).toMatchObject({
      ...{ propertyId: house.id, amountMinor: 58_333 },
      facts: { kind: "channel_missing", channel: "airbnb", earners: 2 },
    });
    // one that broke down has an alert of its own
    await connect(house, "AirBNB", "error");
    expect(await found("channel_missing")).toEqual([]);
  });

  it("asking about one listing changes which answers come back, never what they say", async () => {
    const all = await scan();
    expect(new Set(all.map((o) => o.kind))).toEqual(new Set(["gap", "late_stay", "closed"]));
    for (const l of [flat, loft, house])
      expect(await scan([l.id])).toEqual(all.filter((o) => o.propertyId === l.id));
    expect(await scan([])).toEqual([]);
  });

  it("no night is in two of them, so their amounts add up", async () => {
    const seen = (await scan()).flatMap((o) => o.nights.map((n) => `${o.roomTypeId ?? ""}|${n}`));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("a night nobody can have, or that the place needs to be made ready, has nothing to offer", async () => {
    const [before] = await found("gap", flat);
    const rules = (over: Partial<BookingRules>) =>
      run((tx) => {
        const change = { propertyId: flat.id, rules: { ...NO_BOOKING_RULES, ...over } };
        return saveBookingRules(tx, ORG, [change], nowMs(), STAFF);
      });
    // one night after a stay and one before the next: nothing is left between the two
    await rules({ gapNights: 1 });
    expect(await found("gap", flat)).toEqual([]);
    // nobody can come before the twentieth
    await rules({ noticeDays: 19 });
    expect(await found("gap", flat)).toEqual([]);
    await rules({});
    expect(nightsOf(await found("gap", flat))).toEqual([before!.nights]);
  });
});

describe("a guest who could stay on", () => {
  const guest = (over: Partial<typeof schema.guest.$inferInsert> = {}) => {
    const id = Id.next();
    return run(async (tx) => {
      await tx.insert(schema.guest).values({
        ...{ id, orgId: ORG, propertyId: house.id, nameEnc: "x", surnameEnc: "x", ...over },
      });
      return id;
    });
  };
  let staying: string;
  let ana: string;

  it("is found in the nights after the stay", async () => {
    ana = await guest();
    staying = await sell(house, "2026-08-30", 4, { guestId: ana });
    const [extend, ...rest] = await found("extend", house);
    expect(rest).toEqual([]);
    // free for longer than anybody stays on: three nights are asked for
    expect(extend).toMatchObject({
      ...{ key: `extend:${staying}`, amountMinor: 30_000, changes: [] },
      nights: ["2026-09-03", "2026-09-04", "2026-09-05"],
      facts: { bookingId: staying, arrival: "2026-08-30", departure: "2026-09-03" },
    });
  });

  it("but nobody who is not wanted again, also when that is written in another row", async () => {
    const double = await guest({
      ...{ sameAs: ana, barredAt: "2026-08-31T10:00:00Z", barredWhyEnc: "x" },
    });
    expect(await found("extend", house)).toEqual([]);
    const allowed = { barredAt: null, barredWhyEnc: null };
    await run((tx) =>
      tx
        .update(schema.guest)
        .set(allowed)
        .where(sql`id = ${double}`),
    );
    expect(await found("extend", house)).toHaveLength(1);
  });

  it("nor anybody who never came", async () => {
    const noShow = (state: string) =>
      run((tx) =>
        rawRows(
          tx,
          sql`insert into stay_state (booking_room_id, org_id, booking_id, state) select br.id, br.org_id, br.booking_id, ${state} from booking_room br where br.booking_id = ${staying}
              on conflict (booking_room_id) do update set state = excluded.state returning 1`,
        ),
      );
    await noShow("no_show");
    expect(await found("extend", house)).toEqual([]);
    await noShow("arrived");
    expect(await found("extend", house)).toHaveLength(1);
  });

  it("is asked once, until the message is called back before it leaves", async () => {
    const [extend] = await found("extend", house);
    const threadId = Id.next();
    const messageId = await run(async (tx) => {
      await tx.insert(schema.messageThread).values({
        ...{ id: threadId, orgId: ORG, propertyId: house.id, bookingId: staying },
        ...{ provider: "airbnb", providerThreadId: "t-1" },
      });
      const at = new Date().toISOString();
      const message = await new DrizzleMessagingRepository(tx, ORG, crypto).queueGuestMessage(
        threadId,
        {
          ...{ authorType: "staff", authorId: STAFF, body: "One night longer?", sentAt: at },
          scheduledFor: at,
        },
      );
      await new DrizzleOpportunityRepository(tx, ORG).record(
        { id: Id.next(), decision: "done", by: STAFF },
        [{ opportunity: extend!, messageId: message }],
      );
      return message;
    });
    expect(await found("extend", house)).toEqual([]);
    expect(await repo((r) => r.done(6))).toMatchObject([
      { kind: "extend", bookingId: staying, operationId: null, soldNights: 0 },
    ]);
    // there is something to call back as long as it waits, also when it waits for a person
    const waiting = async (state: string) => {
      await run((tx) =>
        rawRows(
          tx,
          sql`update message set delivery_state = ${state} where id = ${messageId} returning 1`,
        ),
      );
      return (await repo((r) => r.done(6)))[0]!.waiting;
    };
    expect(await waiting("sent")).toBeNull();
    expect(await waiting("held")).toEqual({ threadId, messageId });
    expect(await waiting("scheduled")).toEqual({ threadId, messageId });
    // called back wherever it stands: here, or in the conversation
    await run((tx) => new DrizzleMessagingRepository(tx, ORG, crypto).withdrawScheduled(messageId));
    expect(await found("extend", house)).toHaveLength(1);
    expect(await repo((r) => r.done(6))).toEqual([]);
  });

  it("is asked by one of two people who press at once", async () => {
    const id = Id.next();
    const ask = () =>
      run(async (tx) => {
        const r = new DrizzleOpportunityRepository(tx, ORG);
        await r.holdStay(staying);
        const { opportunities } = await findOpportunities(tx, ORG, clock, [house.id]);
        const asked = opportunities.filter((o) => o.kind === "extend");
        await r.record(
          { id, decision: "hidden", by: STAFF },
          asked.map((opportunity) => ({ opportunity, hiddenUntil: null })),
        );
        return asked.length;
      });
    expect((await Promise.all([ask(), ask()])).sort()).toEqual([0, 1]);
    expect(await repo((r) => r.unhide(id))).toBe(1);
  });

  it("is written to in their language, and only where a message would arrive", async () => {
    const mail = { emailEnc: "x", language: "pt" };
    const [direct, withMail] = [await guest(), await guest(mail)];
    // stays of long ago, which nothing else here looks at
    const [phoned, wrote, agoda, vrbo] = [
      await sell(house, "2026-05-04", 2, { channel: "Direct", guestId: direct }),
      await sell(house, "2026-05-11", 2, { channel: "Direct", guestId: withMail }),
      // channels that pass on no messages: their guests are written to by mail
      await sell(house, "2026-05-18", 2, { channel: "Agoda", guestId: await guest(mail) }),
      await sell(house, "2026-05-25", 2, { channel: "Vrbo", guestId: await guest() }),
    ];
    const readers = await repo((r) => r.readers([staying, phoned, wrote, agoda, vrbo]));
    expect(Object.fromEntries(readers)).toEqual({
      [staying]: { language: null, reachable: true },
      [phoned]: { language: null, reachable: false },
      [wrote]: { language: "pt", reachable: true },
      [agoda]: { language: "pt", reachable: true },
      [vrbo]: { language: null, reachable: false },
    });
    // the language they write in says more than the one on file
    await run(async (tx) => {
      await tx.insert(schema.messageThread).values({
        ...{ id: Id.next(), orgId: ORG, propertyId: house.id, bookingId: wrote },
        ...{ provider: "direct", providerThreadId: "t-2", guestLanguage: "es" },
      });
    });
    expect((await repo((r) => r.readers([wrote]))).get(wrote)!.language).toBe("es");
    expect(await repo((r) => r.readers([]))).toEqual(new Map());
  });
});

describe("one press, and the way back", () => {
  it("writes what it said and disappears; undone on the calendar, it is there again", async () => {
    const [gap] = await found("gap", flat);
    const id = await press([gap!]);
    expect(await says(flat, "2026-09-17")).toMatchObject({ rate: 10_000, minStay: 2 });
    expect(await found("gap", flat)).toEqual([]);
    const [done] = await repo((r) => r.done(6));
    expect(done).toMatchObject({
      ...{ pressId: id, kind: "gap", propertyTitle: "Alfama Loft", soldNights: 0, soldMinor: 0 },
      nights: ["2026-09-17", "2026-09-18"],
    });
    const [write] = await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).listBulkOperations(flat.id, 1),
    );
    expect(write!.id).toBe(done!.operationId);

    expect(await undo(id)).toEqual([flat.id]);
    expect(await says(flat, "2026-09-17")).toMatchObject({ rate: 10_000, minStay: 3 });
    expect((await found("gap", flat)).map((o) => o.key)).toEqual([gap!.key]);
    expect(await repo((r) => r.done(6))).toEqual([]);
    // there is nothing left to take back
    expect(await undo(id)).toEqual([]);
  });

  it("everything one press did is one entry and one undo", async () => {
    const all = (await scan()).filter((o) => o.kind === "gap" || o.kind === "closed");
    expect(new Set(all.map((o) => o.propertyId))).toEqual(new Set([flat.id, house.id]));
    const id = await press(all);
    const list = await repo((r) => r.done(1));
    expect(list.map((d) => [d.pressId, d.kind])).toEqual([
      [id, "gap"],
      [id, "closed"],
    ]);
    expect(new Set(await undo(id))).toEqual(new Set([flat.id, house.id]));
    const again = (await scan()).filter((o) => o.kind === "gap" || o.kind === "closed");
    // the same as before, but for the versions of the nights
    expect(again.map((o) => [o.key, o.nights, o.amountMinor])).toEqual(
      all.map((o) => [o.key, o.nights, o.amountMinor]),
    );
  });

  it("not now: gone for good for nights, until the day it says for the rest, and there again when taken back", async () => {
    const [closed] = await found("closed", house);
    const id = await hide(closed!);
    expect(await found("closed", house)).toEqual([]);
    // hiding is not doing
    expect(await repo((r) => r.done(6))).toEqual([]);
    expect(await repo((r) => r.unhide(id))).toBe(1);
    expect(await found("closed", house)).toHaveLength(1);

    const gone = await run((tx) =>
      tx
        .delete(schema.channelConnection)
        .where(sql`property_id = ${house.id}`)
        .returning(),
    );
    const [missing] = await found("channel_missing");
    await hide(missing!, "2026-10-01");
    clock.set("2026-09-30T12:00:00Z");
    expect(await found("channel_missing")).toEqual([]);
    clock.set("2026-10-01T12:00:00Z");
    expect(await found("channel_missing")).toHaveLength(1);
    clock.set(`${TODAY}T12:00:00Z`);
    await run((tx) => tx.insert(schema.channelConnection).values(gone));
  });
});

describe("beside smart pricing (spec 06 §6.5c)", () => {
  const rate = async (date: string) => (await says(flat, date)).rate;
  const gaps = (yes: boolean) =>
    smart(flat, { mode: "suggest", factors: { ...DEFAULT_SMART_PRICING.factors, gaps: yes } });

  it("leaves a gap to it that it opens tonight, but not one with a price by hand", async () => {
    // both nights were priced by hand, before smart pricing was switched on
    await write(flat, ["2026-09-17", "2026-09-18"], { rate: 10_000 });
    await gaps(true);
    expect(await found("gap", flat)).toEqual([]);
    await write(flat, ["2026-09-18"], { rate: 12_000 });
    expect(nightsOf(await found("gap", flat))).toEqual([["2026-09-17", "2026-09-18"]]);
    // where the host does not want it to open gaps, nobody else does it
    await write(flat, ["2026-09-18"], { rate: 10_000 }, "smart_pricing");
    expect(await found("gap", flat)).toEqual([]);
    await gaps(false);
    expect(await found("gap", flat)).toHaveLength(1);
  });

  it("a press changes no price, and makes no price somebody's that nobody holds", async () => {
    // the first night has the price it had before smart pricing came, the second one by hand
    await write(flat, ["2026-09-18"], { rate: 12_000 });
    const [gap] = await found("gap", flat);
    const id = await press([gap!]);
    const by = (tx: Tx) =>
      rawRows<{ source: string }>(
        tx,
        sql`select source from rate_day where rate_plan_id = ${flat.plan} and date in ('2026-09-17', '2026-09-18') order by date`,
      );
    expect((await run(by)).map((r) => r.source)).toEqual(["opportunity", "manual"]);
    expect([await rate("2026-09-17"), await rate("2026-09-18")]).toEqual([10_000, 12_000]);

    // tonight smart pricing goes on where it was: the one is its own, the other is the host's
    await smart(flat, { mode: "autopilot", minMinor: 15_000, holdHours: null });
    await runSmartPricing({ db: handle.db, clock, log });
    expect(await rate("2026-09-17")).toBeGreaterThanOrEqual(15_000);
    expect(await rate("2026-09-18")).toBe(12_000);

    // and taking the press back changes no price either
    const now = await rate("2026-09-17");
    await undo(id);
    expect(await says(flat, "2026-09-17")).toMatchObject({ rate: now, minStay: 3 });
    expect((await run(by)).map((r) => r.source)).toEqual(["smart_pricing", "manual"]);
    await smart(flat, { mode: "off" });
    await write(flat, ["2026-09-17", "2026-09-18"], { rate: 10_000 });
  });
});

describe("what came of it", () => {
  it("counts nights sold afterwards, once, and only the room and nights it was about", async () => {
    const [gap] = await found("gap", flat);
    const first = await press([gap!]);
    // a second press about one of the same nights
    const again = await press([{ ...gap!, nights: ["2026-09-18"], changes: [] }]);
    await sell(flat, "2026-09-17", 2, { price: 8_500, now: true });
    // sold as well, but nobody did anything about these nights
    await sell(flat, "2026-09-25", 2, { price: 9_000, now: true });
    const sold = async (id: string) =>
      (await repo((r) => r.done(6)))
        .filter((d) => d.pressId === id)
        .map((d) => [d.soldNights, d.soldMinor]);
    expect(await sold(first)).toEqual([[2, 17_000]]);
    expect(await sold(again)).toEqual([[1, 8_500]]);
    const both = [{ currency: "EUR", nights: 2, minor: 17_000 }];
    expect(await repo((r) => r.came("2020-01-01"))).toEqual(both);
    expect(await repo((r) => r.came("2999-01-01"))).toEqual([]);
  });

  it("the guest who was asked and stayed on, in the same booking or in a new one", async () => {
    const [extend] = await found("extend", house);
    const { bookingId } = extend!.facts as { bookingId: string };
    await run(async (tx) => {
      const [thread] = await rawRows<{ id: string }>(
        tx,
        sql`select id from message_thread limit 1`,
      );
      const at = new Date().toISOString();
      const messageId = await new DrizzleMessagingRepository(tx, ORG, crypto).queueGuestMessage(
        thread!.id,
        { ...{ authorType: "staff", authorId: STAFF, body: "Longer?", sentAt: at } },
      );
      await new DrizzleOpportunityRepository(tx, ORG).record(
        { id: Id.next(), decision: "done", by: STAFF },
        [{ opportunity: extend!, messageId }],
      );
      // the channel sends the stay with one night more
      await tx.insert(schema.bookingRoomDay).values(
        (
          await rawRows<{ id: string }>(
            tx,
            sql`select id from booking_room where booking_id = ${bookingId}`,
          )
        ).map((r) => ({
          ...{ orgId: ORG, bookingRoomId: r.id, propertyId: house.id, roomTypeId: house.roomType },
          ...{ date: "2026-09-03", amountMinor: 9_500 },
        })),
      );
    });
    const extended = async () =>
      (await repo((r) => r.done(6))).filter((d) => d.kind === "extend").map((d) => d.soldNights);
    expect(await extended()).toEqual([1]);
    const [who] = await run((tx) =>
      rawRows<{ guest_id: string }>(tx, sql`select guest_id from booking where id = ${bookingId}`),
    );
    await sell(house, "2026-09-04", 1, { now: true, guestId: who!.guest_id });
    expect(await extended()).toEqual([2]);
    // somebody else on the third night did not come because this guest was asked
    await sell(house, "2026-09-05", 1, { now: true });
    expect(await extended()).toEqual([2]);
  });

  it("no longer counts a booking that was cancelled", async () => {
    await run((tx) =>
      rawRows(
        tx,
        sql`update booking set status = 'cancelled' where property_id = ${flat.id} and arrival_date = '2026-09-17' returning 1`,
      ),
    );
    expect(await repo((r) => r.came("2020-01-01"))).toEqual([
      { currency: "EUR", nights: 2, minor: 19_500 },
    ]);
  });
});

it("has nothing to say about a listing that is not open to guests", async () => {
  await run((tx) =>
    tx
      .update(schema.property)
      .set({ state: "draft" })
      .where(sql`id = ${loft.id}`),
  );
  expect((await scan()).filter((o) => o.propertyId === loft.id)).toEqual([]);
  expect(await scan([loft.id])).toEqual([]);
});
