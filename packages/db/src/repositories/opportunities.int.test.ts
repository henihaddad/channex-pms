import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  byCharacter,
  createProperty,
  FakeClock,
  findOpportunities,
  Id,
  type Opportunity,
  type OpportunityKind,
  type RestrictionValues,
} from "@pms/core";
import { sql } from "drizzle-orm";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { DrizzleOpportunityRepository } from "./opportunities.js";
import { DrizzlePropertyRepository } from "./properties.js";

/** The facts behind the opportunities list through real SQL, per tenant (spec 11 §11.8). */
let handle: DbHandle;
const ORG = Id.next();
const OTHER = Id.next();
const TODAY = "2026-11-01";
const NOW = "2026-11-01T09:00:00Z";
const actor = { type: "user" as const, id: Id.next() };
const run = <T>(fn: (tx: Tx, repo: DrizzleOpportunityRepository) => Promise<T>, org = ORG) =>
  withTenant(handle.db, { orgId: org, actor }, (tx) =>
    fn(tx, new DrizzleOpportunityRepository(tx, org)),
  );
let loft: { propertyId: string; roomTypeId: string; planId: string };

const add = async (title: string, currency = "EUR") => {
  const created = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock: new FakeClock(NOW),
        orgId: ORG,
        horizonDays: 200,
        webhookCredentials: async () => ({
          token: createHash("sha256").update(title).digest("hex"),
          secretSealed: "s:x",
        }),
      },
      { title, kind: "single_unit", currency, timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  const { property, roomTypes, ratePlans } = created.value;
  await run(async (tx) => {
    await tx.execute(sql`update property set state = 'live' where id = ${property.id}`);
    await tx.execute(
      sql`update rate_day set values = '{"rate": 10000, "minStay": 3}' where property_id = ${property.id}`,
    );
  });
  return {
    propertyId: property.id as string,
    roomTypeId: roomTypes[0]!.id as string,
    planId: ratePlans[0]!.id as string,
  };
};

const setNights = (from: string, to: string, values: RestrictionValues) =>
  run((tx) =>
    tx.execute(
      sql`update rate_day set values = values || ${JSON.stringify(values)}::jsonb where rate_plan_id = ${loft.planId} and date between ${from} and ${to}`,
    ),
  );

/** A stay in the calendar: the booking, its nights, and the room gone from availability. */
const book = (
  arrival: string,
  departure: string,
  o: { at?: string; collect?: "ota" | "property"; total?: number } = {},
) =>
  run(async (tx) => {
    const id = Id.next();
    const room = Id.next();
    await tx.execute(
      sql`insert into booking (id, org_id, property_id, channex_booking_id, ota_name, status, arrival_date, departure_date, currency, total_amount_minor, payment_collect, created_at)
        values (${id}, ${ORG}, ${loft.propertyId}, ${id}, 'Airbnb', 'new', ${arrival}, ${departure}, 'EUR', ${o.total ?? 30_000}, ${o.collect ?? "ota"}, ${o.at ?? "2026-10-01T10:00:00Z"})`,
    );
    await tx.execute(
      sql`insert into booking_room (id, org_id, booking_id, room_type_id, rate_plan_id, checkin_date, checkout_date, occupancy, guest_names, amount_minor)
        values (${room}, ${ORG}, ${id}, ${loft.roomTypeId}, ${loft.planId}, ${arrival}, ${departure}, '{"adults":2}', '[]', 30000)`,
    );
    await tx.execute(
      sql`insert into booking_room_day (org_id, booking_room_id, property_id, room_type_id, date, amount_minor)
        select ${ORG}, ${room}, ${loft.propertyId}, ${loft.roomTypeId}, d::date, 9500 from generate_series(${arrival}::date, ${departure}::date - 1, interval '1 day') d`,
    );
    await tx.execute(
      sql`update availability_day set available = 0 where room_type_id = ${loft.roomTypeId} and date >= ${arrival} and date < ${departure}`,
    );
    return id;
  });

const list = (): Promise<Opportunity[]> =>
  run(async (_tx, repo) => findOpportunities(await repo.facts(TODAY)));
const only = async (kind: OpportunityKind): Promise<Opportunity> => {
  const found = (await list()).filter((o) => o.kind === kind);
  expect(found).toHaveLength(1);
  return found[0]!;
};

beforeAll(async () => {
  handle = await createTestDb();
  for (const [id, slug] of [
    [ORG, "org-opp"],
    [OTHER, "org-opp-other"],
  ] as const)
    await withoutTenant(handle.db, (tx) =>
      tx
        .insert(s.organization)
        .values({ id, name: slug, slug, country: "PT", defaultCurrency: "EUR" }),
    );
  loft = await add("Loft");
  await book("2026-11-01", "2026-11-06");
  await book("2026-11-08", "2026-11-12");
});
afterAll(async () => {
  await handle?.close();
});

describe("nights nobody can book", () => {
  it("finds the two nights between two stays, and nothing in the open weeks after them", async () => {
    expect(await only("blocked_nights")).toMatchObject({
      listing: "Loft",
      valueMinor: 20_000,
      detail: { nights: 2, from: "2026-11-06", to: "2026-11-07", minStay: 3 },
      frees: { roomTypeId: loft.roomTypeId, dates: ["2026-11-06", "2026-11-07"] },
      fix: { cells: [{ ratePlanId: loft.planId, date: "2026-11-06", values: { minStay: 2 } }, {}] },
    });
  });

  it("is quiet once the minimum fits, and when the room is not on sale", async () => {
    await setNights("2026-11-06", "2026-11-07", { minStay: 2 });
    expect((await list()).filter((o) => o.kind === "blocked_nights")).toEqual([]);
    await setNights("2026-11-06", "2026-11-07", { minStay: 3 });
    await run((tx) =>
      tx.execute(sql`update property set state = 'draft' where id = ${loft.propertyId}`),
    );
    expect((await list()).filter((o) => o.group === "nights")).toEqual([]);
    await run((tx) =>
      tx.execute(sql`update property set state = 'live' where id = ${loft.propertyId}`),
    );
  });
});

describe("closed and unpriced nights", () => {
  it("finds a night closed on every plan while the room is free, and one without a price", async () => {
    await setNights("2026-11-20", "2026-11-21", { stopSell: true });
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = values - 'rate' where rate_plan_id = ${loft.planId} and date = '2026-11-25'`,
      ),
    );
    expect(await only("closed_nights")).toMatchObject({
      valueMinor: 20_000,
      detail: { nights: 2, from: "2026-11-20", to: "2026-11-21" },
    });
    expect(await only("no_price")).toMatchObject({ detail: { nights: 1, from: "2026-11-25" } });
    await setNights("2026-11-20", "2026-11-25", { stopSell: false, rate: 10_000 });
    expect(
      (await list()).filter((o) => o.kind !== "blocked_nights" && o.group === "nights"),
    ).toEqual([]);
  });
});

describe("money, reviews, channels and guides", () => {
  it("counts what guests owe, never what a channel collects", async () => {
    const id = await book("2026-11-04", "2026-11-05", { collect: "property", total: 42_000 });
    await book("2026-12-20", "2026-12-22", { collect: "property", total: 99_000 });
    expect(await only("balance_due")).toMatchObject({
      valueMinor: 42_000,
      detail: { bookings: 1, arrival: "2026-11-04" },
      fix: { type: "link", href: `/reservations/${id}` },
    });
  });

  it("lists reviews that can still be answered, listings without a guide and waiting prices", async () => {
    await run(async (tx) => {
      for (const [ref, state, expires] of [
        ["r1", "pending", "2026-11-05T00:00:00Z"],
        ["r2", "pending", "2026-10-05T00:00:00Z"],
        ["r3", "responded", null],
      ] as const)
        await tx.execute(
          sql`insert into review (id, org_id, property_id, provider_review_id, ota, rating, body, inserted_at, response_state, reply_expires_at)
            values (${Id.next()}, ${ORG}, ${loft.propertyId}, ${ref}, 'Airbnb', 7, 'Nice', '2026-10-01T00:00:00Z', ${state}, ${expires})`,
        );
      await tx.execute(
        sql`insert into smart_pricing (rate_plan_id, org_id, property_id, settings, last_run) values (${loft.planId}, ${ORG}, ${loft.propertyId},
          '{"mode":"suggest"}', '{"changed": 12, "openNights": 30, "nowAverageMinor": 10000, "rulesAverageMinor": 10500}')`,
      );
    });
    expect(await only("reviews")).toMatchObject({
      by: "2026-11-05",
      detail: { waiting: 1, lowest: 7 },
    });
    expect(await only("no_guide")).toMatchObject({ propertyId: loft.propertyId });
    expect(await only("smart_prices")).toMatchObject({
      valueMinor: 15_000,
      fix: { type: "smart_prices", ratePlanId: loft.planId },
    });
  });

  it("reads where each listing is sold by the channel's own code", async () => {
    await run(async (tx) => {
      for (const code of ["AirBNB", "BookingCom"])
        await tx.execute(
          sql`insert into channel_connection (id, org_id, property_id, adapter_code, state, is_active) values (${Id.next()}, ${ORG}, ${loft.propertyId}, ${code}, 'active', true)`,
        );
    });
    const { channels, occupancy } = await run((_tx, repo) => repo.facts(TODAY));
    expect([...channels[0]!.connected].sort(byCharacter)).toEqual(["airbnb", "booking_com"]);
    // 1–5, 8–11 Nov, and the 4th once more: ten room nights; the rest of the month is open
    expect(occupancy[0]).toMatchObject({ booked: 10, open: 21, openAverageMinor: 10_000 });
  });
});

describe("decisions", () => {
  it("keeps what was put aside off the list for as long as was said", async () => {
    const o = await only("blocked_nights");
    const hidden = (day: string) => run(async (_tx, repo) => [...(await repo.hidden(day))]);
    await run((_tx, repo) =>
      repo.record(o, { state: "snoozed", until: "2026-11-08", nowIso: NOW, userId: actor.id }),
    );
    expect(await hidden(TODAY)).toEqual([o.key]);
    expect(await hidden("2026-11-08")).toEqual([]);
    expect(await run((_tx, repo) => repo.putAside(TODAY))).toMatchObject([
      { key: o.key, listing: "Loft", until: "2026-11-08" },
    ]);
    await run((_tx, repo) => repo.restore(o.propertyId, o.key));
    expect(await hidden(TODAY)).toEqual([]);
    await run((_tx, repo) => repo.record(o, { state: "dismissed", nowIso: NOW }));
    expect(await hidden("2027-11-08")).toEqual([o.key]);
    await run((_tx, repo) => repo.restore(o.propertyId, o.key));
  });

  it("counts only bookings that came after the fix, on nights the fix opened", async () => {
    const o = await only("blocked_nights");
    const operationId = Id.next();
    await run(async (tx, repo) => {
      await new DrizzlePropertyRepository(tx, ORG).insertBulkOperation({
        id: operationId,
        propertyId: loft.propertyId,
        input: { kind: "cell_edit" },
        cellCount: 2,
        inverse: [],
      });
      await repo.record(o, { state: "applied", operationId, nowIso: NOW, userId: actor.id });
    });
    const done = async () => (await run((_tx, repo) => repo.done()))[0]!;
    expect(await done()).toMatchObject({ state: "applied", freed: 2, soldNights: 0, soldMinor: 0 });
    // a stay elsewhere, and one of the freed nights booked a day later
    await book("2026-11-14", "2026-11-16", { at: "2026-11-02T10:00:00Z" });
    expect(await done()).toMatchObject({ soldNights: 0 });
    await book("2026-11-06", "2026-11-07", { at: "2026-11-02T10:00:00Z" });
    expect(await done()).toMatchObject({ soldNights: 1, soldMinor: 9_500 });
    // undone from the calendar's own history, not from this list
    await run((tx) => new DrizzlePropertyRepository(tx, ORG).markBulkUndone(operationId));
    expect(await done()).toMatchObject({ state: "undone", soldNights: 0 });
  });

  it("gives a price cut time to work before the listing is called slow again", async () => {
    const o = {
      ...(await only("no_guide")),
      key: "behind_others:loft",
      kind: "behind_others" as const,
    };
    const operationId = Id.next();
    await run(async (tx, repo) => {
      await new DrizzlePropertyRepository(tx, ORG).insertBulkOperation({
        id: operationId,
        propertyId: loft.propertyId,
        input: { kind: "cell_edit" },
        cellCount: 1,
        inverse: [],
      });
      await repo.record(o, { state: "applied", operationId, until: "2026-11-15", nowIso: NOW });
    });
    const hidden = (day: string) => run(async (_tx, repo) => (await repo.hidden(day)).has(o.key));
    expect(await hidden(TODAY)).toBe(true);
    expect(await hidden("2026-11-15")).toBe(false);
    await run((tx) => new DrizzlePropertyRepository(tx, ORG).markBulkUndone(operationId));
    expect(await hidden(TODAY)).toBe(false);
  });

  it("shows another account nothing", async () => {
    const other = await run(async (_tx, repo) => {
      const f = await repo.facts(TODAY);
      return [findOpportunities(f), await repo.done(), [...(await repo.hidden(TODAY))]];
    }, OTHER);
    expect(other).toEqual([[], [], []]);
  });

  it("lets nobody write a decision into another account", async () => {
    const o = await only("no_guide");
    await expect(
      withTenant(handle.db, { orgId: OTHER, actor }, (tx) =>
        new DrizzleOpportunityRepository(tx, ORG).record(o, { state: "dismissed", nowIso: NOW }),
      ),
    ).rejects.toThrow();
    const [n] = await run((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from opportunity_action where kind = 'no_guide'`,
      ),
    );
    expect(n!.n).toBe(0);
  });
});
