import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "@pms/db";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";
import { syncRequests } from "./messaging.js";

/** Airbnb requests (spec 09 §9.2): what the host has to know before they say yes. */
let h: TestHouse;
beforeAll(async () => {
  h = await openTestHouse("requests");
});
afterAll(() => h.close());
beforeEach(async () => {
  h.clock.set("2026-10-01T09:00:00Z");
  await h.newListing();
  await h.run((tx) =>
    tx.execute(
      sql`update property set channex_property_id = ${h.at.propertyId} where id = ${h.at.propertyId}`,
    ),
  );
});

type Asked = Omit<Parameters<TestHouse["fake"]["emitBookingRequest"]>[0], "propertyId">;
const ask = async (r: Asked) => {
  const { eventId } = h.fake.emitBookingRequest({ propertyId: h.at.propertyId, ...r });
  return request(eventId);
};
const request = async (eventId: string) => {
  await syncRequests(h.messagingDeps(), { orgId: h.ORG, propertyId: h.at.propertyId });
  const all = await h.inbox((r) => r.listRequests({ state: "all" }));
  return all.find((r) => r.providerEventId === eventId)!;
};

describe("whether the nights are free", () => {
  it("goes by the calendar as it is now", async () => {
    const r = await ask({
      kind: "reservation_request",
      checkIn: "2026-10-20",
      checkOut: "2026-10-23",
    });
    expect(r).toMatchObject({ free: true, now: null, timezone: "Europe/Lisbon", state: "open" });
    // somebody books the last of the nights elsewhere
    await h.channel("2026-10-22", "2026-10-24", "Booking.com");
    await h.work();
    expect((await request(r.providerEventId)).free).toBe(false);
    // the day of departure is not a night of theirs
    const next = await ask({
      kind: "inquiry",
      checkIn: "2026-10-20",
      checkOut: "2026-10-22",
    });
    expect(next.free).toBe(true);
  });

  it("is not asked of a request that has its answer", async () => {
    const r = await ask({
      kind: "reservation_request",
      checkIn: "2026-10-20",
      checkOut: "2026-10-23",
    });
    await h.fake.resolveLiveFeedEvent(
      { id: r.providerEventId },
      { kind: "reservation_request", accept: true },
      { dedupeKey: "t", requestId: "t" },
    );
    expect(await request(r.providerEventId)).toMatchObject({ state: "accepted", free: null });
  });

  it("counts the guest's own nights as free when they ask for a change", async () => {
    const stay = await h.channel("2026-10-10", "2026-10-14");
    await h.work();
    const longer = {
      kind: "alteration_request" as const,
      checkIn: "2026-10-11",
      checkOut: "2026-10-16",
      bookingId: stay.remote,
    };
    const r = await ask(longer);
    expect(r).toMatchObject({
      free: true,
      bookingId: stay.id,
      now: { arrival: "2026-10-10", departure: "2026-10-14", guests: 2 },
    });
    // but not those of the guest after them
    await h.channel("2026-10-15", "2026-10-17");
    await h.work();
    expect((await request(r.providerEventId)).free).toBe(false);
  });
});

it("shows what the guest wrote last, and nothing of the channel's or ours", async () => {
  const stay = await h.channel("2026-10-10", "2026-10-14");
  const thread = await h.writes(stay.remote, "Could we stay a night longer?", "airbnb");
  h.clock.advance({ minutes: 1 });
  await h.writes(stay.remote, "Until the 15th, I mean.", "airbnb");
  h.clock.advance({ minutes: 1 });
  await h.inbox((r) =>
    r.queueGuestMessage(thread, {
      authorType: "staff",
      authorId: h.MANAGER,
      body: "Let me look.",
      sentAt: h.clock.now().toString(),
    }),
  );
  expect(await h.inbox((r) => r.guestWords([thread]))).toEqual({
    [thread]: "Until the 15th, I mean.",
  });
  expect(await h.inbox((r) => r.guestWords([]))).toEqual({});
});
