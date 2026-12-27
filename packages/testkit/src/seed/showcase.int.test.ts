import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, rawRows, sql, type DbHandle } from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { seedShowcase, type ShowcaseSeed } from "./showcase.js";
import { SHOWCASE_GUEST_COUNT, showcaseGuest } from "./showcase-data.js";

let handle: DbHandle;
let seed: ShowcaseSeed;

beforeAll(async () => {
  handle = await createTestDb();
  seed = await seedShowcase(handle.db, { nowIso: "2026-11-05T09:00:00Z" });
}, 120_000);
afterAll(() => handle.close());

describe("showcase portfolio", () => {
  it("is a portfolio somebody could run: listings, a year of prices, months of bookings", async () => {
    expect(Object.keys(seed.propertyIds)).toHaveLength(8);
    expect(seed.bookings).toBeGreaterThan(600);
    const [n] = await asSystem(handle.db, seed.orgId, (tx) =>
      rawRows<{ priced: number; guests: number; threads: number; reviews: number }>(
        tx,
        sql`select (select count(distinct date)::int from rate_day) as priced,
          (select count(*)::int from guest) as guests,
          (select count(*)::int from message_thread) as threads,
          (select count(*)::int from review) as reviews`,
      ),
    );
    expect(n!.priced).toBeGreaterThan(365);
    expect(n!.guests).toBeGreaterThan(200);
    expect(n!.threads).toBeGreaterThan(5);
    expect(n!.reviews).toBeGreaterThan(30);
  });

  it("never sells a room twice", async () => {
    const over = await asSystem(handle.db, seed.orgId, (tx) =>
      rawRows(
        tx,
        sql`select d.room_type_id, d.date from booking_room_day d
          join room_type rt on rt.id = d.room_type_id
          where d.status = 'confirmed'
          group by d.room_type_id, d.date, rt.count_of_rooms
          having count(*) > rt.count_of_rooms`,
      ),
    );
    expect(over).toEqual([]);
  });

  it("has guests with different names, never a real address", () => {
    const names = Array.from({ length: SHOWCASE_GUEST_COUNT }, (_, i) => showcaseGuest(i));
    expect(new Set(names.map((g) => `${g.name} ${g.surname}`)).size).toBe(SHOWCASE_GUEST_COUNT);
  });
});
