import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "@pms/db";
import { QUEUES } from "@pms/runtime";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";
import { handleQueueJob, type WorkerDeps, type WorkerWiring } from "./worker/runtime.js";

/** A booking for a room nobody has assigned keeps its nights open: somebody hears of it (spec 05 §5.7). */
let h: TestHouse;
beforeAll(async () => {
  h = await openTestHouse("unmapped");
});
beforeEach(async () => {
  await h.newListing();
});
afterAll(() => h.close());

/** The event the ingestion writes, on the queue it lands on. */
const viaWorker = async (bookingId: string) => {
  const ops = { db: h.handle.db, clock: h.clock, crypto: h.crypto, lock: h.lock, log: h.log };
  await handleQueueJob(
    ops as unknown as WorkerWiring,
    { ops } as unknown as WorkerDeps,
    QUEUES.bookingProcess,
    "booking.unmapped",
    {
      type: "booking.unmapped",
      orgId: h.ORG,
      payload: { bookingId, propertyId: h.at.propertyId, mappingState: "unmapped_room" },
    },
    { id: "t", delay: async () => undefined },
    async () => undefined,
  );
};
const notices = (bookingId: string) =>
  h.query<{ payload: { propertyId: string; params: Record<string, string>; path: string } }>(
    sql`select payload from outbox_event where dedupe_key = ${`notify:booking_unmapped:${bookingId}`}`,
  );

describe("a booking without a room", () => {
  it("is told to the team once, and not after it has been given one", async () => {
    h.fake.plan.rules.push({ op: "booking.emit", fault: "unmapped_booking", times: 1 });
    const { id } = await h.channel("2026-10-05", "2026-10-08");
    await viaWorker(id);
    await viaWorker(id);
    const told = await notices(id);
    expect(told).toHaveLength(1);
    expect(told[0]!.payload).toMatchObject({
      propertyId: h.at.propertyId,
      params: { channel: "Airbnb", from: "2026-10-05", to: "2026-10-08" },
      path: "/reservations/unmapped",
    });

    const mapped = await h.channel("2026-10-12", "2026-10-14");
    await viaWorker(mapped.id);
    expect(await notices(mapped.id)).toEqual([]);
  });
});
