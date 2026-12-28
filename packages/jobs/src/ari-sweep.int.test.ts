import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeClock, Id, type DomainEvent } from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  drainOutbox,
  DrizzleAriStore,
  rawRows,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { MemoryCircuitBreaker, TokenBucket } from "@pms/sync";
import { createLogger } from "@pms/runtime";
import { queueAriPush, sweepAri } from "./ari-events.js";
import { processAriPush } from "./worker/ari-push.js";
import { memoryLease } from "./worker/lease.js";
import { reconcileProperty } from "./worker/reconcile.js";

/** A change is never forgotten on its way to the channels (spec 05 §5.4.1, §5.4.6). */

let handle: DbHandle;
const ORG = Id.next();
const PLACE = Id.next();
const ROOM = Id.next();
const PLAN = Id.next();
const NEW_PLAN = Id.next();
const NIGHT = "2026-10-01";
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-09-01T12:00:00Z");

const act = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => asSystem(handle.db, ORG, fn);

/** What has left for the queue since the last look. */
async function published(): Promise<DomainEvent[]> {
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 500),
  );
  return events;
}
const pushesAsked = async (): Promise<number> =>
  (await published()).filter((e) => e.type === "ari.changed").length;

/** As if the pushes asked for so far had been asked for so many minutes ago. */
const askedAgo = (minutes: number) =>
  act((tx) =>
    tx.execute(
      sql`update outbox_event set published_at = now() - ${minutes} * interval '1 minute' where published_at is not null`,
    ),
  );

interface Cell {
  state: string;
  attempts?: number;
  changedAgo?: number;
  sentAgo?: number | null;
}
const ago = (minutes: number | null | undefined) =>
  minutes == null ? sql`null` : sql`now() - ${minutes} * interval '1 minute'`;

const room = (c: Cell) =>
  act((tx) =>
    tx.execute(sql`update availability_day set sync_state = ${c.state}, attempts = ${c.attempts ?? 0},
      updated_at = ${ago(c.changedAgo ?? 60)}, synced_at = ${ago(c.sentAgo)} where room_type_id = ${ROOM}`),
  );
const price = (plan: string, c: Cell) =>
  act((tx) =>
    tx.execute(sql`update rate_day set sync_state = ${c.state}, attempts = ${c.attempts ?? 0},
      updated_at = ${ago(c.changedAgo ?? 60)}, synced_at = ${ago(c.sentAgo)} where rate_plan_id = ${plan}`),
  );

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-sweep", country: "PT", defaultCurrency: "EUR" }),
  );
  await act(async (tx) => {
    await tx.insert(schema.property).values({
      id: PLACE,
      orgId: ORG,
      kind: "multi_unit",
      title: "Alfama",
      currency: "EUR",
      timezone: "Europe/Lisbon",
      state: "live",
      webhookToken: "tok-sweep",
    });
    await tx
      .insert(schema.roomType)
      .values({ id: ROOM, orgId: ORG, propertyId: PLACE, title: "Apartment", countOfRooms: 1 });
    for (const [id, known] of [
      [PLAN, "cx-plan"],
      [NEW_PLAN, null],
    ] as const)
      await tx.insert(schema.ratePlan).values({
        id,
        orgId: ORG,
        propertyId: PLACE,
        roomTypeId: ROOM,
        title: "Standard",
        currency: "EUR",
        channexRatePlanId: known,
      });
    const store = new DrizzleAriStore(tx);
    await store.setNights(
      PLACE,
      ORG,
      ROOM,
      [{ date: NIGHT, available: 1, overbookedBy: 0, kept: 0, why: null, keptDirect: 0 }],
      "test",
    );
    for (const plan of [PLAN, NEW_PLAN])
      await store.setRate(PLACE, ORG, plan, NIGHT, { rate: 12_000 });
  });
});
afterAll(() => handle.close());

beforeEach(async () => {
  // everything has arrived, and nobody has asked for anything lately
  await room({ state: "synced", sentAgo: 60 });
  for (const plan of [PLAN, NEW_PLAN]) await price(plan, { state: "synced", sentAgo: 60 });
  await published();
  await askedAgo(60);
});

describe("asking for a push", () => {
  it("asks again for a change made a moment after the last push has left", async () => {
    const change = () =>
      act((tx) => queueAriPush(tx, ORG, PLACE, clock.now().epochMilliseconds, "test"));
    await change();
    await change();
    expect(await pushesAsked()).toBe(1);
    // the same second, but that push is on its way and may have read the nights already
    await change();
    expect(await pushesAsked()).toBe(1);
    expect(await pushesAsked()).toBe(0);
  });
});

describe("the sweep", () => {
  const swept = async (): Promise<number> => {
    const places = await sweepAri({ db: handle.db, clock });
    expect(await pushesAsked()).toBe(places);
    await askedAgo(60);
    return places;
  };

  it("has nothing to do when every night has arrived or waits for an edit", async () => {
    expect(await swept()).toBe(0);
    await room({ state: "failed" });
    expect(await swept()).toBe(0);
  });

  it("asks for nights that wait although nobody asks for them any more", async () => {
    await room({ state: "pending", changedAgo: 2 });
    expect(await swept()).toBe(0);
    await room({ state: "pending", changedAgo: 6 });
    expect(await swept()).toBe(1);
    // a worker that died in the middle of it
    await room({ state: "in_flight", changedAgo: 6 });
    expect(await swept()).toBe(1);
    await room({ state: "synced", sentAgo: 60 });
    await price(PLAN, { state: "pending", changedAgo: 6 });
    expect(await swept()).toBe(1);
  });

  it("leaves a push alone that was asked for a moment ago and may still be trying", async () => {
    await room({ state: "pending", changedAgo: 6 });
    await act((tx) => queueAriPush(tx, ORG, PLACE, clock.now().epochMilliseconds, "test"));
    expect(await sweepAri({ db: handle.db, clock })).toBe(0);
    expect(await pushesAsked()).toBe(1);
    await askedAgo(14);
    expect(await sweepAri({ db: handle.db, clock })).toBe(0);
    await askedAgo(16);
    expect(await sweepAri({ db: handle.db, clock })).toBe(1);
  });

  it("does not ask for a plan the channel manager does not know yet", async () => {
    await price(NEW_PLAN, { state: "pending" });
    expect(await swept()).toBe(0);
  });

  it("sends a night that keeps coming back different at growing distances", async () => {
    const after = async (attempts: number, sentAgo: number): Promise<boolean> => {
      await room({ state: "conflicted", attempts, sentAgo });
      return (await swept()) === 1;
    };
    expect([await after(1, 9), await after(1, 11)]).toEqual([false, true]);
    expect([await after(2, 19), await after(2, 21)]).toEqual([false, true]);
    expect([await after(4, 79), await after(4, 81)]).toEqual([false, true]);
    // in the end about once a day, however often it has come back
    expect([await after(8, 21 * 60), await after(8, 22 * 60)]).toEqual([false, true]);
    expect([await after(500, 21 * 60), await after(500, 22 * 60)]).toEqual([false, true]);
  });

  it("asks for nothing at a place that is not on air", async () => {
    await room({ state: "pending", changedAgo: 6 });
    const state = (s: string) =>
      act((tx) => tx.execute(sql`update property set state = ${s} where id = ${PLACE}`));
    await state("paused");
    expect(await swept()).toBe(0);
    await state("live");
    expect(await swept()).toBe(1);
  });
});

describe("a push that cannot get through", () => {
  it("tries for a quarter of an hour, then leaves the nights to the sweep", async () => {
    await room({ state: "pending", changedAgo: 1 });
    const provider = new FakeProvider({
      seed: 1,
      rules: [{ op: "push", times: 100, fault: "429" }],
    });
    const later: number[] = [];
    const push = (askedAt: string) =>
      processAriPush(
        {
          db: handle.db,
          provider,
          limiter: new TokenBucket(clock, { baseRatePerSecond: 1000, burst: 1000 }),
          breaker: new MemoryCircuitBreaker(clock),
          clock,
          log,
          lease: memoryLease(),
          verifySampleRate: 0,
        },
        { orgId: ORG, propertyId: PLACE, askedAt },
        { id: "p", delay: async (ms) => void later.push(ms) },
      );
    await push("2026-09-01T11:46:00Z");
    expect(later).toHaveLength(1);
    await push("2026-09-01T11:44:00Z");
    expect(later).toHaveLength(1);
    const [cell] = await act((tx) =>
      rawRows<{ state: string }>(
        tx,
        sql`select sync_state as state from availability_day where room_type_id = ${ROOM}`,
      ),
    );
    expect(cell?.state).toBe("pending");
  });
});

describe("a check that finds the channel different", () => {
  const provider = new FakeProvider({ seed: 1, rules: [] });
  const check = () =>
    reconcileProperty(
      {
        db: handle.db,
        provider,
        limiter: new TokenBucket(clock, { baseRatePerSecond: 1000, burst: 1000 }),
        breaker: new MemoryCircuitBreaker(clock),
        clock,
        log,
      },
      ORG,
      PLACE,
      "Europe/Lisbon",
      "c",
    );
  const cells = () =>
    act((tx) =>
      rawRows<{ state: string; reason: string | null }>(
        tx,
        sql`select sync_state as state, last_error as reason from availability_day where room_type_id = ${ROOM}`,
      ),
    );

  it("sends the night again, and only one the channel had taken", async () => {
    provider.driftAvailability(ROOM, NIGHT, 0);
    // the prices are not what this is about
    for (const plan of [PLAN, NEW_PLAN]) await price(plan, { state: "pending", changedAgo: 1 });
    // not sent yet: no surprise, and its push is already asked for
    await room({ state: "pending", changedAgo: 1 });
    await check();
    expect(await cells()).toEqual([{ state: "pending", reason: null }]);
    expect(await pushesAsked()).toBe(0);
    // refused: it waits for an edit, and keeps the reason the office has to read
    await room({ state: "failed" });
    await act((tx) =>
      tx.execute(
        sql`update availability_day set last_error = 'validation' where room_type_id = ${ROOM}`,
      ),
    );
    await check();
    expect(await cells()).toEqual([{ state: "failed", reason: "validation" }]);
    expect(await pushesAsked()).toBe(0);
    // taken an hour ago, and different now: somebody changed it at the channel
    await room({ state: "synced", sentAgo: 60, attempts: 1 });
    expect(await check()).toBeGreaterThan(0);
    expect((await cells())[0]?.state).toBe("conflicted");
    expect(await pushesAsked()).toBe(1);
  });
});
