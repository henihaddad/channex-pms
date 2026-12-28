import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  diffProjection,
  FakeClock,
  Id,
  nightRules,
  projectRevision,
  rulesAfterEdit,
  DEFAULT_PRICING,
  type BookingRevisionPayload,
  type Crypto,
  type Id as IdT,
  type RestrictionValues,
  type RuleBasis,
} from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { sql } from "drizzle-orm";
import { DrizzleAriStore } from "./ari.js";
import { DrizzlePropertyRepository } from "./properties.js";
import { DrizzleBookingRepository } from "./bookings.js";
import { cellStatesSince, loadGrid, loadStays, saveNightNotes } from "./calendar.js";
import { DrizzlePricingDefaultsRepository } from "./pricing.js";
import { DrizzleSeasonRepository, loadYearNights } from "./seasons.js";
import { DrizzleYieldRepository } from "./yield.js";

/**
 * The calendar's bars, notes, pricing defaults, seasons and year (spec 06 §6.2, §6.6)
 * through real SQL, and isolated per tenant like every org table.
 */
let handle: DbHandle;
const ORG = Id.next();
const OTHER = Id.next();
const actor = { type: "user" as const, id: Id.next() };
const clock = new FakeClock("2026-11-01T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(handle.db, { orgId: ORG, actor }, fn);
const runOther = <T>(fn: (tx: Tx) => Promise<T>) =>
  withTenant(handle.db, { orgId: OTHER, actor }, fn);
let propertyId: IdT;
let roomTypeId: IdT;
let ratePlanId: IdT;

beforeAll(async () => {
  handle = await createTestDb();
  for (const [id, slug] of [
    [ORG, "org-cal"],
    [OTHER, "org-cal-other"],
  ] as const)
    await withoutTenant(handle.db, (tx) =>
      tx
        .insert(s.organization)
        .values({ id, name: slug, slug, country: "PT", defaultCurrency: "EUR" }),
    );
  const created = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 60,
        webhookCredentials: async () => ({ token: "tc", secretSealed: "s:x" }),
      },
      { title: "Alfama Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  const revision: BookingRevisionPayload = {
    revisionId: Id.next(),
    bookingId: "cx-cal-1",
    systemId: "sys-cal-1",
    propertyId,
    status: "new",
    arrivalDate: "2026-11-05",
    departureDate: "2026-11-08",
    currency: "EUR",
    amount: 36000,
    otaName: "Airbnb",
    otaReservationCode: "HM1",
    insertedAt: "2026-11-01T08:00:00Z",
    rooms: [
      {
        roomTypeId,
        ratePlanId,
        checkinDate: "2026-11-05",
        checkoutDate: "2026-11-08",
        days: { "2026-11-05": 12000, "2026-11-06": 12000, "2026-11-07": 12000 },
        occupancy: { adults: 2, children: 0, infants: 0 },
        guests: [{ name: "Ana", surname: "Silva" }],
      },
    ],
    customer: { name: "Ana", surname: "Silva", email: "ana@example.com", language: "pt" },
    services: [],
    taxes: [],
    raw: {},
  };
  await run(async (tx) => {
    const next = projectRevision(revision, Id.next());
    await new DrizzleBookingRepository(tx, ORG, crypto).applyRevision({
      revision,
      projection: next,
      diff: diffProjection(null, next),
      events: [],
      now: clock.now().toString(),
    });
  });
});
afterAll(() => handle.close());

describe("the calendar's bars and notes (CAL-2a)", () => {
  it("draws a stay with its guest and channel, half-open, only where it overlaps", async () => {
    const { stays } = await run((tx) =>
      loadStays(tx, { dateFrom: "2026-11-07", dateTo: "2026-11-20", propertyIds: [propertyId] }),
    );
    expect(stays).toHaveLength(1);
    expect(stays[0]).toMatchObject({
      roomTypeId,
      from: "2026-11-05",
      to: "2026-11-08",
      guest: "Ana Silva",
      otaName: "Airbnb",
    });
    const after = await run((tx) =>
      loadStays(tx, { dateFrom: "2026-11-08", dateTo: "2026-11-20", propertyIds: [propertyId] }),
    );
    expect(after.stays).toHaveLength(0);
    const other = await runOther((tx) =>
      loadStays(tx, { dateFrom: "2026-11-01", dateTo: "2026-11-20", propertyIds: [propertyId] }),
    );
    expect(other.stays).toHaveLength(0);
  });

  it("keeps a private note per night, merges notes, and removes one on an empty body", async () => {
    await run((tx) =>
      saveNightNotes(tx, propertyId, [
        { ratePlanId, date: "2026-11-10", body: "Owner's cousin may ask" },
        { ratePlanId, date: "2026-11-11", body: "Boiler service" },
      ]),
    );
    await run((tx) =>
      saveNightNotes(tx, propertyId, [{ ratePlanId, date: "2026-11-11", body: " " }]),
    );
    const [p] = await run((tx) =>
      loadGrid(tx, { dateFrom: "2026-11-01", dateTo: "2026-11-30", propertyIds: [propertyId] }),
    );
    expect(p!.notes).toEqual({ [`${ratePlanId}|2026-11-10`]: "Owner's cousin may ask" });
    expect(p!.pricing).toEqual({ markupBps: {}, rounding: "unit" });
    const [narrow] = await run((tx) =>
      loadGrid(tx, { dateFrom: "2026-11-12", dateTo: "2026-11-30", propertyIds: [propertyId] }),
    );
    expect(narrow!.notes).toEqual({});
  });
});

describe("pricing defaults and seasons (spec 06 §6.6)", () => {
  it("stores markup, rounding and discounts with the property and reads them back clean", async () => {
    await run((tx) =>
      new DrizzlePricingDefaultsRepository(tx).save(propertyId, {
        ...DEFAULT_PRICING,
        markupBps: { airbnb: 1550, booking_com: 0 },
        rounding: "five",
        discounts: { ...DEFAULT_PRICING.discounts, weeklyBps: 800 },
      }),
    );
    const back = await run((tx) => new DrizzlePricingDefaultsRepository(tx).get(propertyId));
    expect(back.markupBps).toEqual({ airbnb: 1550, booking_com: 0 });
    expect(back.rounding).toBe("five");
    expect(back.discounts.weeklyBps).toBe(800);
    const [p] = await run((tx) =>
      loadGrid(tx, { dateFrom: "2026-11-01", dateTo: "2026-11-02", propertyIds: [propertyId] }),
    );
    expect(p!.pricing.markupBps.airbnb).toBe(1550);
  });

  it("lists a property's seasons with the organization's, in date order, and removes its own", async () => {
    const repo = (tx: Tx) => new DrizzleSeasonRepository(tx, ORG);
    const high = Id.next();
    await run((tx) =>
      repo(tx).add({
        id: high,
        propertyId,
        name: "High",
        ranges: [{ from: "2027-06-15", to: "2027-09-15" }],
        colour: "#f59e0b",
      }),
    );
    await run((tx) =>
      repo(tx).add({
        id: Id.next(),
        propertyId: null,
        name: "Peak",
        ranges: [{ from: "2026-12-21", to: "2027-01-05" }],
        colour: "#ef4444",
      }),
    );
    expect((await run((tx) => repo(tx).list(propertyId))).map((x) => x.name)).toEqual([
      "Peak",
      "High",
    ]);
    expect(await runOther((tx) => new DrizzleSeasonRepository(tx, OTHER).list(propertyId))).toEqual(
      [],
    );
    await run((tx) => repo(tx).remove(high, propertyId));
    expect((await run((tx) => repo(tx).list(propertyId))).map((x) => x.name)).toEqual(["Peak"]);
  });

  it("reads the year night by night: booked units, the base plan's price, and the revenue", async () => {
    const y = await run((tx) => loadYearNights(tx, propertyId, "2026-11-01", "2026-11-30"));
    expect(y.nights).toHaveLength(30);
    const n6 = y.nights.find((n) => n.date === "2026-11-06")!;
    expect(n6.booked).toBe(1);
    expect(n6.sellable).toBe(1);
    expect(y.nights.find((n) => n.date === "2026-11-08")!.booked).toBe(0);
    expect(y.revenueMinor).toBe(36_000);
    expect(y.ratePlanTitle).not.toBeNull();
  });
});

describe("why a night costs what it costs (spec 06 §6.5)", () => {
  const basis: RuleBasis = {
    base: { rate: 10_000, rates: { "2": 10_000 }, minStay: 3 },
    steps: [
      {
        ruleId: Id.next(),
        version: 2,
        name: "Weekends",
        kind: "weekday",
        adjustBps: 1200,
        minStay: 2,
      },
    ],
    stopped: "ceiling",
  };
  const night = "2026-11-21";
  const grid = () =>
    run(async (tx) => {
      const [p] = await loadGrid(tx, {
        dateFrom: "2026-11-20",
        dateTo: "2026-11-22",
        propertyIds: [propertyId],
      });
      const plan = p!.roomTypes[0]!.ratePlans.find((x) => x.id === ratePlanId)!;
      return { smart: p!.smartPricing, why: plan.cells.map((c) => [c[0], c[4]] as const) };
    });

  it("travels with the night, on the grid and on the live updates, and only there", async () => {
    expect((await grid()).smart).toEqual({ mode: "off", holdHours: null });
    const before = new Date(Date.now() - 1000).toISOString();
    await run(async (tx) => {
      await new DrizzleAriStore(tx).relabelRates([{ ratePlanId, date: night, basis }]);
      const repo = new DrizzleYieldRepository(tx, ORG);
      await repo.setMode([propertyId], "auto");
      await repo.setHoldHours([propertyId], 24);
      await repo.pin(propertyId, [{ ratePlanId, date: night }], true);
    });
    const after = await grid();
    expect(after.smart).toEqual({ mode: "auto", holdHours: 24 });
    expect(after.why).toEqual([
      ["2026-11-20", undefined],
      [night, { ...nightRules(basis), pinned: true }],
      ["2026-11-22", undefined],
    ]);
    const live = await run((tx) => cellStatesSince(tx, [propertyId], before));
    expect(live.filter((c) => c.kind === "rate" && c.rules).map((c) => [c.date, c.rules])).toEqual([
      [night, { ...nightRules(basis), pinned: true }],
    ]);
  });

  it("says the same after an edit on screen as in the database", async () => {
    const edits: RestrictionValues[] = [
      { rate: 9_000 },
      { rates: { 2: 9_000 } },
      { minStay: 1 },
      { rate: 9_000, minStay: 1 },
      { stopSell: true },
    ];
    for (const b of [basis, { ...basis, pinned: true }, { ...basis, base: { minStay: 3 } }])
      for (const edit of edits) {
        const [row] = await run((tx) =>
          rawRows<{ left: RuleBasis | null }>(
            tx,
            sql`select rate_rules_after_edit(${JSON.stringify(b)}::jsonb, ${JSON.stringify(edit)}::jsonb) as "left"`,
          ),
        );
        expect(rulesAfterEdit(nightRules(b), edit), JSON.stringify([b.base, edit])).toEqual(
          nightRules(row!.left),
        );
      }
  });
});
