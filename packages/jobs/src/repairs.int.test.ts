import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Id } from "@pms/core";
import {
  DrizzleMaintenanceRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
} from "@pms/db";
import { expenseFromIssue } from "./owners.js";
import { Bench, type Listing } from "./testing/bench.js";

/**
 * A repair from the report to the owner's bill (spec 08 §8.8, OPS-10, OPS-11): who has it, who is
 * in the house, and one expense for what it cost, only when the owner pays.
 */
let b: Bench;
let loft: Listing;
const PLUMBER = Id.next();
const now = () => b.clock.now().toString();
const repairs = <T>(fn: (r: DrizzleMaintenanceRepository) => Promise<T>) =>
  b.inOrg((tx) => fn(new DrizzleMaintenanceRepository(tx)));

async function report(description: string, severity = "normal"): Promise<string> {
  const id = Id.next();
  await b.inOrg((tx) =>
    new DrizzleOperationsRepository(tx, b.orgId).insertIssue({
      ...{ id, propertyId: loft.propertyId, unitId: null },
      ...{ reportedVia: "owner", severity, category: "general", description, photos: [] },
    }),
  );
  return id;
}

/** A guest of Booking.com from night `from` to `to`, counted from today. */
function book(from: number, to: number): void {
  const nights = Array.from({ length: to - from }, (_, i) => b.night(from + i));
  b.fake.emitBooking({
    ...{ propertyId: loft.remote.property, roomTypeId: loft.remote.room },
    ...{ ratePlanId: loft.remote.plan, arrivalDate: b.night(from), departureDate: b.night(to) },
    days: Object.fromEntries(nights.map((d) => [d, 10_000])),
  });
}

beforeAll(async () => {
  b = await Bench.open("repairs", 97_000);
  loft = await b.listing("Loft");
  await withoutTenant(b.db, (tx) =>
    tx.insert(schema.user).values({
      ...{ id: PLUMBER, email: "rui@example.com", name: "Rui", passwordHash: "x", locale: "en" },
    }),
  );
  await b.inOrg(async (tx) => {
    const owners = new DrizzleOwnerRepository(tx, b.orgId, b.crypto);
    const { id: ownerId } = await owners.createOwner({
      ...{ type: "individual", name: "Dona Teresa", email: "teresa@example.com", phone: null },
      ...{ address: {}, taxId: null, locale: "pt", notes: null },
    });
    await owners.saveAgreement({
      ...{ ownerId, propertyId: loft.propertyId, unitIds: null, currency: "EUR" },
      ...{ model: { kind: "commission_pct", rateBps: 2000 }, commissionBasis: "gross" },
      ...{ deductibles: { maintenance: { kind: "absorbed" } }, cleaningFees: { kind: "kept" } },
      ...{ ownerStays: { kind: "free" }, ownerStayAllowanceNights: 0, createdBy: PLUMBER },
      payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
      ...{ vat: { onFee: false, rateBps: 0 }, effectiveFrom: "2020-01-01", effectiveTo: null },
    });
  });
}, 120_000);
afterAll(() => b.close());

describe("repairs", () => {
  it("lists the most urgent first, and to a contractor only what they were given", async () => {
    const tap = await report("The tap drips");
    const boiler = await report("No hot water", "urgent");
    await repairs((r) => r.change(boiler, { assigneeId: PLUMBER, state: "assigned" }));
    expect((await repairs((r) => r.list(now()))).map((i) => i.id)).toEqual([boiler, tap]);
    const his = await repairs((r) => r.list(now(), { assigneeId: PLUMBER }));
    expect(his).toHaveLength(1);
    // a whole listing is one place: the board needs no room name, and says who is there and when
    expect(his[0]).toMatchObject({ id: boiler, assigneeName: "Rui", unitName: null, owned: true });
  });

  it("says who is in the house and who comes next", async () => {
    const lamp = await report("Lamp broken");
    book(-1, 2);
    book(4, 6);
    await b.fake.flushWebhooks();
    await b.work();
    const row = await repairs((r) => r.one(lamp, now()));
    expect(row).toMatchObject({
      guestUntil: b.night(2),
      nextArrival: b.night(4),
      arrivesToday: false,
    });
  });

  it("keeps a repair that was done, with the day it was done, until it is opened again", async () => {
    const door = await report("Door sticks");
    await repairs((r) =>
      r.change(door, { state: "closed", outcome: "Planed it", costMinor: 4_000 }),
    );
    const done = await repairs((r) => r.one(door, now()));
    expect(done).toMatchObject({ state: "closed", outcome: "Planed it", costMinor: 4_000 });
    expect(done?.closedAt).toBeTruthy();
    expect((await repairs((r) => r.list(now()))).map((i) => i.id)).not.toContain(door);
    const since = new Date(Date.now() - 86_400_000).toISOString();
    expect((await repairs((r) => r.list(now(), { closedSince: since }))).at(-1)?.id).toBe(door);
    await repairs((r) => r.change(door, { state: "open" }));
    expect((await repairs((r) => r.one(door, now())))?.closedAt).toBeNull();
  });

  it("sends the owner one expense, with the reason the agreement asks for", async () => {
    const lock = await report("Lock replaced after a guest lost the keys");
    const bill = () => b.inOrg((tx) => expenseFromIssue(tx, b.orgId, b.crypto, lock, PLUMBER));
    const patch = {
      state: "closed",
      costMinor: 12_500,
      outcome: "New lock, guest pays half",
    } as const;
    await repairs((r) => r.change(lock, patch));
    // the manager bears it unless somebody says otherwise
    expect(await bill()).toBeNull();
    await repairs((r) => r.change(lock, { rebillToOwner: true, vendor: "Chaves & Filhos" }));
    const expense = await bill();
    expect(expense).toBeTruthy();
    expect(await bill()).toBeNull();
    const rows = await b.inOrg((tx) =>
      rawRows<Record<string, unknown>>(
        tx,
        sql`select state, vendor, amount_minor::int as amount, rebill_reason as reason from owner_expense
            where maintenance_issue_id = ${lock}`,
      ),
    );
    expect(rows).toEqual([
      {
        ...{ state: "submitted", vendor: "Chaves & Filhos", amount: 12_500 },
        reason: "New lock, guest pays half",
      },
    ]);
    expect((await repairs((r) => r.one(lock, now())))?.ownerExpenseId).toBe(expense);
  });
});
