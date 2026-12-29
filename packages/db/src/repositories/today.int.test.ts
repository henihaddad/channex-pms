import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createProperty,
  diffProjection,
  FakeClock,
  Id,
  projectRevision,
  type BookingRevisionPayload,
  type Crypto,
  type Id as IdT,
} from "@pms/core";
import { sql } from "drizzle-orm";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { DrizzleBookingRepository } from "./bookings.js";
import { DrizzleOperationsRepository } from "./operations.js";
import { DrizzlePropertyRepository } from "./properties.js";
import { DrizzleRepairRepository } from "./repairs.js";
import { DrizzleTodayRepository } from "./today.js";

/** What Today asks across the portfolio, and the cleaning plan behind its first fix (spec 11 §11.2a). */
let handle: DbHandle;
const ORG = Id.next();
const actor = { type: "user" as const, id: Id.next() };
const clock = new FakeClock("2026-09-10T09:00:00Z");
const TODAY = "2026-09-10";
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(handle.db, { orgId: ORG, actor }, fn);
const today = <T>(fn: (r: DrizzleTodayRepository) => Promise<T>) =>
  run((tx) => fn(new DrizzleTodayRepository(tx, ORG)));
const ops = <T>(fn: (r: DrizzleOperationsRepository) => Promise<T>) =>
  run((tx) => fn(new DrizzleOperationsRepository(tx, ORG)));

interface Place {
  id: IdT;
  roomTypeId: IdT;
  ratePlanId: IdT;
  units: IdT[];
}
let house: Place;
let loft: Place;
const ana = Id.next();
const rui = Id.next();

const dates = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = new Date(from); d.toISOString().slice(0, 10) < to; d.setUTCDate(d.getUTCDate() + 1))
    out.push(d.toISOString().slice(0, 10));
  return out;
};
let seq = 0;
async function book(
  code: string,
  place: Place,
  [from, to]: [string, string],
  o: { rooms?: number; status?: BookingRevisionPayload["status"]; at?: string } = {},
): Promise<void> {
  seq++;
  const days = Object.fromEntries(dates(from, to).map((d) => [d, 9000]));
  const rev: BookingRevisionPayload = {
    revisionId: Id.next(),
    bookingId: code,
    systemId: `sys-${String(seq).padStart(3, "0")}`,
    propertyId: place.id,
    status: o.status ?? "new",
    arrivalDate: from,
    departureDate: to,
    currency: "EUR",
    amount: 9000 * (o.rooms ?? 1) * dates(from, to).length,
    otaName: "Airbnb",
    otaReservationCode: code,
    insertedAt: o.at ?? "2026-08-01T10:00:00Z",
    rooms: Array.from({ length: o.rooms ?? 1 }, () => ({
      roomTypeId: place.roomTypeId,
      ratePlanId: place.ratePlanId,
      checkinDate: from,
      checkoutDate: to,
      days: o.status === "cancelled" ? {} : days,
      occupancy: { adults: 2, children: 0, infants: 0 },
      guests: [{ name: code, surname: "Guest" }],
    })),
    customer: { name: code, surname: "Guest" },
    services: [],
    taxes: [],
    raw: {},
  };
  await run(async (tx) => {
    const repo = new DrizzleBookingRepository(tx, ORG, crypto);
    const prev = await repo.loadProjection(code);
    const next = projectRevision(rev, prev?.bookingId ?? Id.next(), prev);
    await repo.applyRevision({
      revision: rev,
      projection: next,
      diff: diffProjection(prev, next),
      events: [],
      now: clock.now().toString(),
    });
  });
}
const clean = async (
  place: Place,
  unit: number,
  date: string,
  o: Partial<typeof s.turnoverTask.$inferInsert> = {},
): Promise<string> => {
  const id = Id.next();
  await run((tx) =>
    tx.insert(s.turnoverTask).values({
      id,
      orgId: ORG,
      propertyId: place.id,
      unitId: place.units[unit]!,
      date,
      type: "departure",
      windowFrom: "11:00",
      windowTo: "23:59",
      ...o,
    }),
  );
  return id;
};
async function place(title: string, rooms: number, city: string): Promise<Place> {
  const made = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 60,
        webhookCredentials: async () => ({ token: `t-${title}`, secretSealed: "s:x" }),
      },
      {
        title,
        currency: "EUR",
        timezone: "Europe/Lisbon",
        address: { city },
        ...(rooms === 1
          ? { kind: "single_unit" as const }
          : {
              kind: "multi_unit" as const,
              roomTypes: [{ title: "Room", countOfRooms: rooms, occAdults: 2, occChildren: 0 }],
              ratePlans: [{ title: "Standard", baseRateMinor: 9000 }],
            }),
      },
    ),
  );
  if (!made.ok) throw made.error;
  return {
    id: made.value.property.id,
    roomTypeId: made.value.roomTypes[0]!.id,
    ratePlanId: made.value.ratePlans[0]!.id,
    units: made.value.units.map((u) => u.id),
  };
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(s.organization)
      .values({ id: ORG, name: "Org", slug: "org-today", country: "PT", defaultCurrency: "EUR" });
    for (const [id, name] of [
      [ana, "Ana"],
      [rui, "Rui"],
    ] as const)
      await tx
        .insert(s.user)
        .values({ id, name, email: `${name}@example.com`, passwordHash: "x", locale: "en" });
  });
  house = await place("Casa do Largo", 4, "Lisbon");
  loft = await place("Foz Loft", 1, "Porto");
});
afterAll(() => handle.close());

describe("the numbers of the day", () => {
  it("says a new account has nothing yet, and still has rooms to sell", async () => {
    const n = await today((r) => r.numbers(TODAY, 3));
    expect(n).toMatchObject({ anyBooking: false, arrivals: 0, departures: 0, city: null });
    expect(n.nights).toEqual([
      { date: "2026-09-10", sold: 0, rooms: 5 },
      { date: "2026-09-11", sold: 0, rooms: 5 },
      { date: "2026-09-12", sold: 0, rooms: 5 },
    ]);
  });

  it("counts rooms, not bookings, takes closed rooms out and leaves cancelled stays aside", async () => {
    await book("TWO-ROOMS", house, ["2026-09-10", "2026-09-12"], { rooms: 2 });
    await book("LEAVES", house, ["2026-09-03", "2026-09-10"]);
    await book("GONE", loft, ["2026-09-10", "2026-09-12"]);
    await book("GONE", loft, ["2026-09-10", "2026-09-12"], { status: "cancelled" });
    await ops((r) =>
      r.insertBlock({
        id: Id.next(),
        propertyId: house.id,
        roomTypeId: house.roomTypeId,
        unitId: house.units[3]!,
        dateFrom: "2026-09-11",
        dateTo: "2026-09-12",
        reason: "maintenance",
        reducesAvailability: true,
        note: null,
        createdBy: actor.id,
      } as never),
    );
    const n = await today((r) => r.numbers(TODAY, 3));
    expect(n).toMatchObject({ anyBooking: true, arrivals: 1, departures: 1, formsDone: 0 });
    expect(n.nights).toEqual([
      { date: "2026-09-10", sold: 2, rooms: 5 },
      { date: "2026-09-11", sold: 2, rooms: 4 },
      { date: "2026-09-12", sold: 0, rooms: 5 },
    ]);
    // tonight two rooms at 90, a week ago one
    expect(n.revenue).toEqual([{ currency: "EUR", minor: 18000, lastWeekMinor: 9000 }]);
  });
});

describe("what happened since yesterday", () => {
  it("goes by when the guest did it, and says what the dates were", async () => {
    await book("OLD", loft, ["2026-10-01", "2026-10-04"], { at: "2026-05-01T08:00:00Z" });
    await book("NEW", loft, ["2026-10-10", "2026-10-12"], { at: "2026-09-10T07:00:00Z" });
    await book("MOVED", house, ["2026-10-01", "2026-10-03"], { at: "2026-06-01T08:00:00Z" });
    await book("MOVED", house, ["2026-10-02", "2026-10-05"], {
      status: "modified",
      at: "2026-09-10T08:00:00Z",
    });
    await book("OLD", loft, ["2026-10-01", "2026-10-04"], {
      status: "cancelled",
      at: "2026-09-10T08:30:00Z",
    });
    const changes = await today((r) => r.changes("2026-09-09"));
    expect(changes.map((c) => [c.what, c.was])).toEqual([
      ["cancelled", null],
      ["modified", { arrival: "2026-10-01", departure: "2026-10-03" }],
      ["new", null],
    ]);
    expect(await today((r) => r.changes("2026-09-09", 1))).toHaveLength(1);
  });
});

describe("what somebody has to do", () => {
  it("finds the stays without a room where there are several to choose from", async () => {
    // the two rooms of TWO-ROOMS; a one-room place needs no choice
    expect(await today((r) => r.roomless(TODAY, "2026-09-17"))).toEqual([
      {
        propertyId: house.id,
        propertyTitle: "Casa do Largo",
        stays: 2,
        through: "2026-09-12",
      },
    ]);
  });

  it("offers a repair only while nobody has it, the pressing first", async () => {
    const issue = async (severity: string, via: string) => {
      const id = Id.next();
      await ops((r) =>
        r.insertIssue({
          id,
          propertyId: loft.id,
          unitId: loft.units[0]!,
          reportedBy: actor.id,
          reportedVia: via,
          severity,
          category: "general",
          description: `${severity} ${via}`,
          photos: [],
        }),
      );
      return id;
    };
    await issue("low", "staff");
    const fromGuest = await issue("normal", "guest");
    const urgent = await issue("urgent", "staff");
    expect((await today((r) => r.loneRepairs())).map((i) => i.id)).toEqual([urgent, fromGuest]);
    const repair = (to: { assigneeId: string | null; state: "open" | "assigned" }) =>
      run((tx) => new DrizzleRepairRepository(tx, ORG).change(urgent, to));
    await repair({ assigneeId: ana, state: "assigned" });
    expect((await today((r) => r.loneRepairs())).map((i) => i.id)).toEqual([fromGuest]);
    await repair({ assigneeId: null, state: "open" });
    expect(await today((r) => r.loneRepairs())).toHaveLength(2);
  });

  it("counts the nights a channel refused or shows differently", async () => {
    expect(await today((r) => r.brokenNights())).toEqual([]);
    await run((tx) =>
      tx.execute(sql`update rate_day set sync_state = case when date < '2026-09-20' then 'failed' else 'conflicted' end
        where rate_plan_id = ${loft.ratePlanId} and date between '2026-09-18' and '2026-09-20'`),
    );
    expect(await today((r) => r.brokenNights())).toEqual([
      { propertyId: loft.id, propertyTitle: "Foz Loft", refused: 2, different: 1 },
    ]);
  });

  it("lists the empty nights, and leaves one alone for a day once somebody priced it", async () => {
    const now = "2026-09-10T09:00:00Z";
    await run((tx) =>
      tx.execute(sql`update rate_day set values = values || '{"rate": 9000}'::jsonb, source = 'manual', updated_at = '2026-09-01T00:00:00Z'
        where org_id = ${ORG} and date between '2026-09-10' and '2026-09-13'`),
    );
    const nights = async () =>
      (await today((r) => r.emptyNights(TODAY, "2026-09-13", now))).map(
        (n) =>
          `${n.propertyId === house.id ? "house" : "loft"} ${n.date} ${String(n.free)}/${String(n.units)}`,
      );
    expect((await nights()).sort()).toEqual([
      // on the 11th two rooms are sold and one is closed: one of four free is not empty
      "house 2026-09-10 2/4",
      "house 2026-09-12 4/4",
      "loft 2026-09-10 1/1",
      "loft 2026-09-11 1/1",
      "loft 2026-09-12 1/1",
    ]);
    const price = (source: string) =>
      run((tx) =>
        tx.execute(sql`update rate_day set source = ${source}, updated_at = '2026-09-10T08:00:00Z'
          where rate_plan_id = ${loft.ratePlanId} and date = '2026-09-11'`),
      );
    await price("manual");
    expect(await nights()).not.toContain("loft 2026-09-11 1/1");
    // taking the price back brings the night back
    await price("undo");
    expect(await nights()).toContain("loft 2026-09-11 1/1");
  });

  it("points to what waits elsewhere only when there is something", async () => {
    const none = await today((r) => r.elsewhere());
    expect(none).toMatchObject({
      payouts: { count: 0, first: null },
      statements: { count: 0, first: null },
      disputes: 0,
      expiringCards: 0,
    });
    await run((tx) =>
      tx.execute(
        sql`update booking_revision set acked_at = now(), received_at = now() - interval '1 hour'`,
      ),
    );
    expect((await today((r) => r.elsewhere())).unacked).toBe(0);
    await run((tx) =>
      tx.execute(
        sql`update booking_revision set acked_at = null where id = (select id from booking_revision limit 1)`,
      ),
    );
    expect((await today((r) => r.elsewhere())).unacked).toBe(1);
  });
});

describe("who cleans what (OPS-2, OPS-9)", () => {
  const who = async (id: string) => {
    const t = await ops((r) => r.task(id));
    return [t?.state, t?.assigneeId ?? null];
  };

  it("gives many cleans at once, and never one that somebody else filled in meanwhile", async () => {
    const a = await clean(house, 0, "2026-09-12");
    const b = await clean(house, 1, "2026-09-12");
    await ops((r) => r.assign(b, rui, null));
    const given = await ops((r) =>
      r.assignOpen([
        { taskId: a, cleanerId: ana, crewId: null },
        { taskId: b, cleanerId: ana, crewId: null },
      ]),
    );
    expect(given).toEqual([a]);
    expect([await who(a), await who(b)]).toEqual([
      ["assigned", ana],
      ["assigned", rui],
    ]);
    // the undo: only what is still Ana's, and only until she has said yes
    await ops((r) => r.setState(a, "accepted"));
    expect(await ops((r) => r.takeBack([{ taskId: a, cleanerId: ana }]))).toEqual([]);
    expect(await ops((r) => r.takeBack([{ taskId: b, cleanerId: ana }]))).toEqual([]);
    expect(await ops((r) => r.takeBack([{ taskId: b, cleanerId: rui }]))).toEqual([b]);
    expect(await who(b)).toEqual(["planned", null]);
    expect(await ops((r) => r.assignOpen([]))).toEqual([]);
  });

  it("moves one clean from hand to hand and says who had it", async () => {
    const id = await clean(house, 2, "2026-09-12");
    expect(await ops((r) => r.reassign(id, ana, null))).toEqual({ was: null });
    expect(await ops((r) => r.reassign(id, rui, null))).toEqual({ was: ana });
    await ops((r) => r.setState(id, "accepted"));
    // accepted: it can go to somebody else, not to nobody
    expect(await ops((r) => r.reassign(id, null, null))).toBeNull();
    expect(await ops((r) => r.reassign(id, ana, null))).toEqual({ was: rui });
    await ops((r) => r.setState(id, "accepted"));
    await ops((r) => r.setState(id, "on_site"));
    expect(await ops((r) => r.reassign(id, rui, null))).toBeNull();
    expect(await who(id)).toEqual(["on_site", ana]);
    expect(await ops((r) => r.reassign(Id.next(), rui, null))).toBeNull();
  });

  it("remembers who usually cleans where, and knows the towns", async () => {
    await clean(loft, 0, "2026-08-01", { state: "done", assigneeId: rui });
    await clean(loft, 0, "2026-08-09", { state: "inspected", assigneeId: rui });
    await clean(loft, 0, "2026-08-15", { state: "cancelled", assigneeId: ana });
    await clean(loft, 0, "2026-01-01", { state: "done", assigneeId: ana });
    const habits = await ops((r) => r.cleaningHistory("2026-07-01"));
    expect(habits.filter((h) => h.propertyId === loft.id)).toEqual([
      { cleanerId: rui, unitId: loft.units[0], propertyId: loft.id, times: 2 },
    ]);
    expect(await ops((r) => r.towns())).toEqual(["Lisbon", "Porto"]);
    const crew = Id.next();
    await ops((r) => r.insertCrew({ id: crew, name: "North", serviceArea: "Porto" }));
    await ops((r) => r.setCrewArea(crew, null));
    expect((await ops((r) => r.listCrews()))[0]).toMatchObject({
      name: "North",
      serviceArea: null,
    });
  });
});

it("belongs to one organization: another one sees none of it", async () => {
  const other = Id.next();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(s.organization)
      .values({ id: other, name: "B", slug: "org-b", country: "PT", defaultCurrency: "EUR" }),
  );
  const seen = await withTenant(handle.db, { orgId: other, actor }, async (tx) => {
    const r = new DrizzleTodayRepository(tx, other);
    return {
      any: (await r.numbers(TODAY)).anyBooking,
      changes: await r.changes("2026-01-01"),
      repairs: await r.loneRepairs(),
      towns: await new DrizzleOperationsRepository(tx, other).towns(),
      tasks: (
        await rawRows<{ n: number }>(tx, sql`select count(*)::int as n from turnover_task`)
      )[0]!.n,
    };
  });
  expect(seen).toEqual({ any: false, changes: [], repairs: [], towns: [], tasks: 0 });
});
