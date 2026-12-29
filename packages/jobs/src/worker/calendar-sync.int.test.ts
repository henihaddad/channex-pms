import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Id, type RestrictionValues } from "@pms/core";
import { DrizzleAriStore, rawRows, sql, withoutTenant } from "@pms/db";
import { QUEUES } from "@pms/runtime";
import { queueAriPush } from "../ari-events.js";
import { bookingEventsLeftBehind } from "../left-behind.js";
import { Bench, type Listing } from "../testing/bench.js";

/**
 * Spec 05 §5.4.4 and §5.4.6, with a whole worker: what changes here reaches the channels, what
 * somebody else changes there is found and put back, and what got lost on the way is found again.
 */
let b: Bench;
let at: Listing;
const night = (n: number) => b.night(n);

/** Somebody changes a night here; `lost` leaves out the event that would send it. */
const change = (date: string, values: RestrictionValues, lost = false) =>
  b.inOrg(async (tx) => {
    await new DrizzleAriStore(tx).setRates(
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

const all = (statement: ReturnType<typeof sql>) =>
  withoutTenant(b.db, (tx) => tx.execute(statement));
/** Let time pass for the database, which keeps its own. */
const publishedAgo = (minutes: number) =>
  all(sql`update outbox_event set published_at = published_at - make_interval(mins => ${minutes})`);
async function changedAgo(minutes: number): Promise<void> {
  await all(
    sql`update rate_day set updated_at = updated_at - make_interval(mins => ${minutes}) where sync_state = 'pending'`,
  );
  await publishedAgo(minutes);
}
async function sentAgo(minutes: number): Promise<void> {
  for (const table of [sql`rate_day`, sql`availability_day`])
    await all(sql`update ${table} set synced_at = synced_at - make_interval(mins => ${minutes})`);
}
/** Somebody at the channel changes something, a while after our last push. */
async function elsewhere(meddle: () => void): Promise<void> {
  await sentAgo(11);
  meddle();
  await b.fake.flushWebhooks();
  await b.work();
}
const nextMinute = async (): Promise<void> => {
  b.clock.advance({ minutes: 1 });
  await b.work();
};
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
  b = await Bench.open("sync", 91);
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
});

describe("what got lost on the way is found (spec 04 §4.5)", () => {
  it("a night nobody sent goes out five minutes later", async () => {
    await change(night(7), { rate: 22_200 }, true);
    await b.runOnTime("ari.sweep");
    expect(shown(night(7))?.rate).not.toBe(22_200); // it may still be on its way
    await changedAgo(16);
    b.forget();
    await b.runOnTime("ari.sweep");
    expect(shown(night(7))?.rate).toBe(22_200);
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
    await publishedAgo(16);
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
    for (let round = 0; round < 2; round += 1) {
      await b.fake.flushWebhooks();
      await b.work();
      await nextMinute();
    }
    expect(shown(night(3))?.rate).toBe(14_300);
    expect(compared()).toBe(before);
    expect(await health()).toEqual({ drift: null, at: null });
  });

  it("a price that is changed on Channex is ours again a minute later", async () => {
    await change(night(3), { rate: 12_300 });
    await b.work();
    await elsewhere(() => b.fake.driftRestriction(at.remote.plan, night(3), { rate: 99_900 }));
    expect(shown(night(3))?.rate).toBe(99_900);
    await nextMinute();
    expect(shown(night(3))?.rate).toBe(12_300);
    expect(await health()).toEqual({ drift: 1, at: b.clock.now().toString() });
  });

  it("so is a room that somebody opened", async () => {
    await elsewhere(() => b.fake.driftAvailability(at.remote.room, night(3), 5));
    await nextMinute();
    expect(free(night(3))).toBe(1);
    expect(await health()).toMatchObject({ drift: 1 });
  });

  it("the changes of one minute share a comparison, one of the next minute gets its own", async () => {
    await change(night(3), { rate: 12_300 });
    await b.work();
    const before = compared();
    await elsewhere(() => b.fake.driftRestriction(at.remote.plan, night(3), { rate: 99_900 }));
    await elsewhere(() => b.fake.driftAvailability(at.remote.room, night(4), 0));
    expect(b.line.map((j) => j.name)).toEqual(["ari.reconcile"]);
    await nextMinute();
    expect(compared()).toBe(before + 1);
    expect([shown(night(3))?.rate, free(night(4))]).toEqual([12_300, 1]);
    expect(await health()).toMatchObject({ drift: 2 });

    await elsewhere(() => b.fake.driftAvailability(at.remote.room, night(4), 0));
    await nextMinute();
    expect(compared()).toBe(before + 2);
  });

  it("a notice too long to be kept is taken for a change, one about somebody else's plan is not", async () => {
    const notice = (payload: Array<Record<string, unknown>>) => ({
      ...{ event: "ari", property_id: at.remote.property, user_id: null, payload },
      timestamp: b.clock.now().toString(),
    });
    await b.receive(notice([{ rate_plan_id: Id.next(), date: night(3), rate: "1.00" }]));
    await b.work();
    await nextMinute();
    expect(await health()).toEqual({ drift: null, at: null });
    await b.receive(notice([]), 300 * 1024);
    await b.work();
    await nextMinute();
    expect(await health()).toEqual({ drift: 0, at: b.clock.now().toString() });
  });

  it("at night a listing that agrees counts no difference, and one that does not is corrected", async () => {
    await change(night(3), { rate: 12_300, minStay: 3 });
    await b.work();
    const compare = async () => {
      await b.enqueue(QUEUES.reconcileAri, "reconcile", {
        ...{ orgId: b.orgId, propertyId: at.propertyId, askedAt: b.clock.now().toString() },
      });
      await b.work();
      return (await health()).drift;
    };
    // Channex answers with every restriction there is; ours has two
    expect(await compare()).toBe(0);
    await sentAgo(11);
    b.fake.ledger.ari.restrictions.get(`${at.remote.plan}|${night(3)}`)!.minStay = 1;
    b.fake.ledger.ari.availability.set(`${at.remote.room}|${night(4)}`, 0);
    expect(await compare()).toBe(2);
    expect([shown(night(3))?.minStay, free(night(4))]).toEqual([3, 1]);
    expect(await compare()).toBe(0);
  });

  it("a comparison that finds the channel busy asks again, and after an hour leaves it to the night", async () => {
    const askedAt = b.clock.now().toString();
    const ask = () =>
      b.enqueue(QUEUES.reconcileAri, "reconcile", {
        ...{ orgId: b.orgId, propertyId: at.propertyId, askedAt },
      });
    b.fake.plan.rules.push({ op: "readAri", times: 1, fault: "429" });
    await ask();
    await b.work();
    expect(await health()).toEqual({ drift: null, at: null });
    expect(b.line).toHaveLength(1);
    b.clock.advance({ minutes: 2 });
    await b.work();
    expect(await health()).toMatchObject({ drift: 0 });

    b.clock.advance({ minutes: 61 });
    b.fake.plan.rules.push({ op: "readAri", times: 1, fault: "429" });
    await ask();
    await b.work();
    expect(b.line).toEqual([]);
  });
});
