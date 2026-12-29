import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantEvent } from "@pms/core";
import { DrizzleAriStore, rawRows, sql } from "@pms/db";
import { queueAriPush } from "../ari-events.js";
import { transitionTenant } from "../platform.js";
import { Bench, type Listing } from "../testing/bench.js";

/**
 * Spec 12 §12.3, with a whole worker: an account that is closing sells nothing twice, touches no
 * price any more, and loses nothing for whoever changes their mind.
 */
let b: Bench;
let at: Listing;
const night = (n: number) => b.night(n);
const event = (e: TenantEvent) =>
  b.inOrg((tx) => transitionTenant(b, tx, b.orgId, e, { type: "user", id: b.orgId }));
const shown = (date: string) => b.fake.ledger.ari.restrictions.get(`${at.remote.plan}|${date}`);
const free = (date: string) => b.fake.ledger.ari.availability.get(`${at.remote.room}|${date}`);
/** A price changes here, as a price rule would do it. */
const price = (date: string, rate: number) =>
  b.inOrg(async (tx) => {
    await new DrizzleAriStore(tx).setRates(
      at.propertyId,
      b.orgId,
      [{ ratePlanId: at.plan, date, values: { rate } }],
      "test",
    );
    await queueAriPush(tx, b.orgId, at.propertyId, b.nowMs(), "test");
  });

beforeAll(async () => {
  b = await Bench.open("closing", 97_000);
  at = await b.listing("Ribeira Loft");
  await price(night(9), 11_000);
  await b.work();
});
afterAll(() => b.close());

describe("while an account is closing (spec 12 §12.3)", () => {
  it("a night sold on one channel closes on the others, and no price is touched", async () => {
    expect(shown(night(9))).toMatchObject({ rate: 11_000 });
    await event("offboarding_requested");

    await price(night(9), 19_000);
    b.fake.emitBooking({
      propertyId: at.remote.property,
      roomTypeId: at.remote.room,
      ratePlanId: at.remote.plan,
      arrivalDate: night(5),
      departureDate: night(7),
      days: { [night(5)]: 10_000, [night(6)]: 10_000 },
    });
    await b.fake.flushWebhooks();
    await b.work();
    expect([free(night(5)), free(night(6)), free(night(7))]).toEqual([0, 0, 1]);
    expect(shown(night(9))).toMatchObject({ rate: 11_000 });

    // the host works on their channels by hand now: nothing here puts that back
    b.fake.ledger.ari.restrictions.set(`${at.remote.plan}|${night(12)}`, {
      ...shown(night(12)),
      rate: 25_000,
    });
    await b.runOnTime("reconcile.nightly");
    await b.runOnTime("ari.sweep");
    expect(shown(night(12))).toMatchObject({ rate: 25_000 });
    expect(shown(night(9))).toMatchObject({ rate: 11_000 });
  });

  it("whoever stays has their prices back on the channels at once, and no booking is missing", async () => {
    await event("stayed");
    await b.work();
    expect(shown(night(9))).toMatchObject({ rate: 19_000 });
    const [stays] = await b.inOrg((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from booking where org_id = ${b.orgId}`,
      ),
    );
    expect(stays?.n).toBe(1);
  });
});
