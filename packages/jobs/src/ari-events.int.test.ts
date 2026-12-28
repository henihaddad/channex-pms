import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql, withoutTenant } from "@pms/db";
import { overduePushes } from "./ari-events.js";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";

/** Every change of a price or a free night reaches the channels (spec 05 §5.4.1). */
let h: TestHouse;
beforeAll(async () => {
  h = await openTestHouse("pushes");
});
beforeEach(async () => {
  h.clock.set("2026-10-01T09:00:00Z");
  await h.newListing();
});
afterAll(() => h.close());

const sent = async () =>
  (
    await h.query<{ n: number }>(
      sql`select count(*)::int as n from outbox_event
          where type = 'ari.changed' and published_at is not null and payload->>'propertyId' = ${h.at.propertyId}`,
    )
  )[0]!.n;

describe("a night that is taken", () => {
  it("is told to the channels even when another change was sent the same moment", async () => {
    const before = await sent();
    await h.direct("2026-10-05", "2026-10-07");
    const first = await sent();
    expect(first).toBeGreaterThan(before);
    // a second guest books two seconds later, when the first change is on its way already
    h.clock.advance("PT2S");
    await h.direct("2026-10-12", "2026-10-14");
    expect(await sent()).toBeGreaterThan(first);
  });

  it("is looked for when the push that was to take it never came", async () => {
    const mine = async () =>
      (await overduePushes(h.handle.db)).filter((p) => p.propertyId === h.at.propertyId);
    const set = (q: ReturnType<typeof sql>) => withoutTenant(h.handle.db, (tx) => tx.execute(q));
    await set(
      sql`update property set channex_property_id = 'remote' where id = ${h.at.propertyId}`,
    );
    await set(
      sql`update rate_day set sync_state = 'synced', date = date + 3650 where property_id = ${h.at.propertyId}`,
    );
    // the calendar of the test starts in October 2026; the sweep goes by the database's own clock
    await set(
      sql`update availability_day set sync_state = 'synced', date = date + 3650 where property_id = ${h.at.propertyId}`,
    );
    expect(await mine()).toEqual([]);
    const night = (minutes: number, state: string) =>
      set(sql`update availability_day set sync_state = ${state}, updated_at = now() - make_interval(mins => ${minutes})
              where property_id = ${h.at.propertyId} and date = (select min(date) from availability_day where property_id = ${h.at.propertyId})`);
    await night(1, "pending"); // its push is on the way
    expect(await mine()).toEqual([]);
    await night(9, "pending");
    expect(await mine()).toEqual([{ orgId: h.ORG, propertyId: h.at.propertyId }]);
    await night(9, "in_flight"); // the push died half way
    expect(await mine()).toHaveLength(1);
    await night(9, "failed"); // refused by the channel: somebody has to change it first
    expect(await mine()).toEqual([]);
  });
});
