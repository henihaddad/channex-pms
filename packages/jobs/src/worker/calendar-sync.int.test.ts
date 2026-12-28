import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Id, type RestrictionValues } from "@pms/core";
import {
  DrizzleAriStore,
  DrizzlePropertyRepository,
  enqueueOutbox,
  rawRows,
  sql,
  withoutTenant,
} from "@pms/db";
import { QUEUES } from "@pms/runtime";
import { queueAriPush } from "../ari-events.js";
import { bookingEventsLeftBehind, listingsLeftBehind } from "../left-behind.js";
import { Bench, type Listing } from "../testing/bench.js";
import { undoBulkOperation } from "../undo.js";

/**
 * Spec 05 §5.4.4 and §5.4.6: what changes here reaches the channels, what somebody else changes
 * there is found and put back, and what got lost on the way is found again.
 */
let b: Bench;
let at: Listing;
const night = (n: number) => b.night(n);

/** Somebody changes a night here; `lost` leaves out the event that would send it. */
const change = (date: string, values: RestrictionValues, lost = false) =>
  b.inOrg(async (tx) => {
    await new DrizzleAriStore(tx).setRateMany(
      at.propertyId,
      b.orgId,
      [{ ratePlanId: at.plan, date, values }],
      "test",
    );
    if (!lost) await queueAriPush(tx, b.orgId, at.propertyId, b.nowMs(), "test");
  });
/** What the channel shows for a night. */
const shown = (date: string) => b.fake.ledger.ari.restrictions.get(`${at.remote.plan}|${date}`);
const free = (date: string) => b.fake.ledger.ari.availability.get(`${at.remote.room}|${date}`);
const pushes = () => b.fake.ledger.calls.filter((c) => c.op === "push.restrictions").length;
/** Comparisons of the whole calendar; a push now and then reads back what it sent as well. */
const compared = () =>
  b.fake.ledger.calls.filter((c) => c.op === "readAri" && c.dedupeKey.startsWith("reconcile:"))
    .length;
/** Let time pass for the database as well, which keeps its own. */
const age = (table: "rate_day" | "outbox_event", minutes: number) =>
  withoutTenant(b.db, (tx) =>
    tx.execute(
      table === "rate_day"
        ? sql`update rate_day set updated_at = updated_at - make_interval(mins => ${minutes})`
        : sql`update outbox_event set published_at = published_at - make_interval(mins => ${minutes})`,
    ),
  );
/** Somebody at the channel changes something a minute after our last push. */
async function elsewhere(meddle: () => void): Promise<void> {
  b.clock.advance({ minutes: 1 });
  meddle();
  await b.fake.flushWebhooks();
  await b.work();
}
const health = async () =>
  (
    await b.inOrg((tx) =>
      rawRows<{ drift: number | null; at: string | null }>(
        tx,
        sql`select (settings->>'lastDrift')::int as drift, settings->>'lastVerifiedAt' as at
          from property where id = ${at.propertyId}`,
      ),
    )
  )[0]!;

beforeAll(async () => {
  b = await Bench.open("sync", 91_000);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.startAgain();
  at = await b.listing(`Loft ${Id.next()}`);
});

describe("what changes here reaches the channels (spec 05 §5.4.4)", () => {
  it("also what changes right after a push went out", async () => {
    await change(night(3), { rate: 12_300 });
    await b.work();
    expect(shown(night(3))?.rate).toBe(12_300);
    await change(night(4), { rate: 45_600 }); // in the same second
    await b.work();
    expect(shown(night(4))?.rate).toBe(45_600);
  });

  it("changes made before anything went out go together", async () => {
    const before = pushes();
    await change(night(3), { rate: 12_300 });
    await change(night(4), { rate: 45_600 });
    await change(night(3), { rate: 13_300 });
    await b.work();
    expect([shown(night(3))?.rate, shown(night(4))?.rate]).toEqual([13_300, 45_600]);
    expect(pushes() - before).toBe(1);
  });

  it("a maximum stay can be taken away, and comes back when that is undone", async () => {
    await change(night(5), { maxStay: 7 });
    await b.work();
    expect(shown(night(5))?.maxStay).toBe(7);

    const taken = [{ ratePlanId: at.plan, date: night(5), values: { maxStay: 0 } }];
    const operationId = Id.next();
    await b.inOrg(async (tx) => {
      const repo = new DrizzlePropertyRepository(tx, b.orgId);
      const inverse = await repo.snapshot(taken);
      await repo.applyRateCells(at.propertyId, taken, "bulk");
      await repo.insertBulkOperation({
        ...{ id: operationId, propertyId: at.propertyId, input: {}, cellCount: 1, inverse },
      });
      await queueAriPush(tx, b.orgId, at.propertyId, b.nowMs(), "bulk");
    });
    await b.work();
    expect(shown(night(5))?.maxStay).toBe(0);

    await b.inOrg((tx) =>
      undoBulkOperation(tx, b.orgId, { operationId, propertyId: at.propertyId, nowMs: b.nowMs() }),
    );
    await b.work();
    expect(shown(night(5))?.maxStay).toBe(7);
  });

  it("undoing the first maximum stay of a night says that there is none", async () => {
    const given = [{ ratePlanId: at.plan, date: night(6), values: { maxStay: 7 } }];
    const inverse = await b.inOrg((tx) =>
      new DrizzlePropertyRepository(tx, b.orgId).snapshot(given),
    );
    expect(inverse[0]?.values).toEqual({ maxStay: 0 }); // never null, which Channex refuses
  });
});

describe("what got lost on the way is found (spec 05 §5.4.4)", () => {
  const left = async () =>
    (await listingsLeftBehind(b.db, b.clock)).filter((l) => l.propertyId === at.propertyId);

  it("a night nobody sent goes out five minutes later", async () => {
    await change(night(7), { rate: 22_200 }, true);
    await b.work();
    expect(await left()).toEqual([]); // it may still be on its way
    await age("rate_day", 6);
    expect(await left()).toEqual([{ orgId: b.orgId, propertyId: at.propertyId }]);
    await b.runOnTime("ari.sweep");
    expect(shown(night(7))?.rate).toBe(22_200);
    expect(await left()).toEqual([]);
  });

  it("but not what waits for a person, is over, or belongs to a listing that is not on sale", async () => {
    await change(night(7), { rate: 33_300 }, true);
    await age("rate_day", 6);
    const but = async (set: ReturnType<typeof sql>, back: ReturnType<typeof sql>) => {
      await withoutTenant(b.db, (tx) => tx.execute(set));
      const found = (await left()).length;
      await withoutTenant(b.db, (tx) => tx.execute(back));
      return found;
    };
    const cell = sql`where rate_plan_id = ${at.plan} and sync_state = 'pending'`;
    const plan = sql`where id = ${at.plan}`;
    const place = sql`where id = ${at.propertyId}`;
    expect(
      await but(
        sql`update rate_day set last_error = 'validation' ${cell}`,
        sql`update rate_day set last_error = null ${cell}`,
      ),
    ).toBe(0);
    expect(
      await but(
        sql`update rate_day set date = date - 30 ${cell}`,
        sql`update rate_day set date = date + 30 ${cell}`,
      ),
    ).toBe(0);
    expect(
      await but(
        sql`update rate_plan set archived_at = now() ${plan}`,
        sql`update rate_plan set archived_at = null ${plan}`,
      ),
    ).toBe(0);
    expect(
      await but(
        sql`update property set state = 'suspended' ${place}`,
        sql`update property set state = 'live' ${place}`,
      ),
    ).toBe(0);
    expect((await left()).length).toBe(1);
  });

  it("a push the sweep asked for does not wait for a channel that is away: the sweep comes again", async () => {
    await change(night(7), { rate: 44_400 }, true);
    await age("rate_day", 6);
    b.fake.plan.rules.push({ op: "push", fault: "outage" });
    await b.runOnTime("ari.sweep");
    b.fake.plan.rules.length = 0;
    expect(b.line).toEqual([]);
    expect(shown(night(7))?.rate).not.toBe(44_400);
    b.clock.advance({ minutes: 5 });
    b.forget();
    await b.runOnTime("ari.sweep");
    expect(shown(night(7))?.rate).toBe(44_400);
  });

  it("a booking whose event was lost still closes its nights, a quarter of an hour later", async () => {
    b.fake.emitBooking({
      propertyId: at.remote.property,
      roomTypeId: at.remote.room,
      ratePlanId: at.remote.plan,
      arrivalDate: night(12),
      departureDate: night(14),
      days: { [night(12)]: 10_000, [night(13)]: 10_000 },
    });
    await b.enqueue(QUEUES.bookingProcess, "booking.poll", {
      ...{ orgId: b.orgId, propertyId: at.propertyId, reason: "poll" },
    });
    // the feed is read, and the queue forgets what follows
    const [poll] = b.line.splice(0);
    const never = async (): Promise<void> => {};
    await b.run(poll!, never);
    await b.drain(never);
    expect(free(night(12))).toBe(1);

    const mine = async () =>
      (await bookingEventsLeftBehind(b.db, b.clock)).filter(
        (e) => (e.payload as { propertyId?: string }).propertyId === at.propertyId,
      ).length;
    expect(await mine()).toBe(0); // it may still be on its way
    await age("outbox_event", 16);
    expect(await mine()).toBe(1);
    await b.runOnTime("events.sweep");
    expect([night(11), night(12), night(13), night(14)].map(free)).toEqual([1, 0, 0, 1]);
    expect(await mine()).toBe(0);
  });
});

describe("what somebody else changes there is put back (spec 05 §5.4.6)", () => {
  it("our own pushes come back as notices, and nobody asks for a comparison", async () => {
    b.fake.reportsPushes = true;
    await change(night(3), { rate: 12_300, minStay: 2, maxStay: 9, closedToArrival: true });
    await b.work();
    expect(b.fake.pendingWebhookCount).toBe(1);
    const before = compared();
    // meanwhile the price changes again and goes out: the notice is older than that
    await change(night(3), { rate: 14_300 });
    await b.fake.flushWebhooks();
    await b.work();
    await b.fake.flushWebhooks();
    await b.work();
    expect(shown(night(3))?.rate).toBe(14_300);
    expect(compared()).toBe(before);
    expect(await health()).toEqual({ drift: null, at: null });
  });

  it("a price that is changed on Channex is ours again within minutes", async () => {
    await change(night(3), { rate: 12_300 });
    await b.work();
    await elsewhere(() => b.fake.driftRestriction(at.remote.plan, night(3), { rate: 99_900 }));
    expect(shown(night(3))?.rate).toBe(12_300);
    expect(await health()).toEqual({ drift: 1, at: b.clock.now().toString() });
  });

  it("so is a room that somebody opened", async () => {
    await elsewhere(() => b.fake.driftAvailability(at.remote.room, night(3), 5));
    expect(free(night(3))).toBe(1);
    expect(await health()).toMatchObject({ drift: 1 });
  });

  it("a second change within ten minutes waits, and one from before the last look is settled", async () => {
    await change(night(3), { rate: 12_300 });
    await b.work();
    await elsewhere(() => b.fake.driftRestriction(at.remote.plan, night(3), { rate: 99_900 }));
    const first = compared();
    await elsewhere(() => b.fake.driftRestriction(at.remote.plan, night(3), { rate: 88_800 }));
    expect(compared()).toBe(first);
    expect(b.line.map((j) => j.name)).toEqual(["ari.reconcile"]);
    b.clock.advance({ minutes: 8 });
    await b.work();
    expect(shown(night(3))?.rate).toBe(88_800);
    b.clock.advance({ minutes: 1 });
    await b.work();
    expect(shown(night(3))?.rate).toBe(12_300);
    expect(compared()).toBe(first + 1);

    // a notice that comes late, about something the comparison has seen
    await b.inOrg((tx) =>
      enqueueOutbox(tx, {
        type: "ari.reconcile",
        orgId: b.orgId,
        aggregate: { kind: "property", id: at.propertyId as Id },
        payload: { orgId: b.orgId, propertyId: at.propertyId, reason: "webhook" },
        occurredAt: b.clock.now().subtract({ minutes: 5 }).toString(),
        dedupeKey: `late:${Id.next()}`,
      }),
    );
    await b.work();
    expect(compared()).toBe(first + 1);
    expect(b.line).toEqual([]);
  });

  it("a notice too long to be kept is taken for a change, one about somebody else's plan is not", async () => {
    const about = (payload: Array<Record<string, unknown>>) =>
      b.receive({
        ...{ event: "ari", property_id: at.remote.property, user_id: null, payload },
        timestamp: b.clock.now().toString(),
      });
    await about([{ rate_plan_id: Id.next(), date: night(3), rate: "1.00" }]);
    await b.work();
    expect(await health()).toEqual({ drift: null, at: null });
    // a list too long to be taken apart
    await b.receive(
      {
        ...{ event: "ari", property_id: at.remote.property, user_id: null, payload: [] },
        timestamp: b.clock.now().toString(),
      },
      300 * 1024,
    );
    await b.work();
    expect(await health()).toEqual({ drift: 0, at: b.clock.now().toString() });
  });

  it("at night a listing that agrees counts no difference, and one that does not is corrected", async () => {
    await change(night(3), { rate: 12_300, minStay: 3 });
    await b.work();
    const compare = async () => {
      await b.enqueue(QUEUES.reconcileAri, "reconcile", {
        orgId: b.orgId,
        propertyId: at.propertyId,
      });
      await b.work();
      return (await health()).drift;
    };
    // Channex answers with every restriction there is; ours has two
    expect(await compare()).toBe(0);
    b.fake.ledger.ari.restrictions.get(`${at.remote.plan}|${night(3)}`)!.minStay = 1;
    b.fake.ledger.ari.availability.set(`${at.remote.room}|${night(4)}`, 0);
    expect(await compare()).toBe(2);
    expect([shown(night(3))?.minStay, free(night(4))]).toEqual([3, 1]);
    expect(await compare()).toBe(0);
  });

  it("a comparison that finds the channel busy asks again", async () => {
    b.fake.plan.rules.push({ op: "readAri", times: 1, fault: "429" });
    await b.enqueue(QUEUES.reconcileAri, "reconcile", {
      orgId: b.orgId,
      propertyId: at.propertyId,
    });
    await b.work();
    expect(await health()).toEqual({ drift: null, at: null });
    expect(b.line).toHaveLength(1);
    b.clock.advance({ minutes: 2 });
    await b.work();
    expect(await health()).toMatchObject({ drift: 0 });
  });
});
