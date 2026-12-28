import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { createProperty, FakeClock, Id, ingestProperty, type Crypto } from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleBillingRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { FakeProvider } from "@pms/connectivity";
import { createLogger } from "@pms/runtime";
import { transactions, type TransactionFilter } from "./transactions.js";

/**
 * Every movement of money in one list (spec 11 §11.5b): guests, suppliers and owners, on the day it
 * happened where the property is, adding up to what really moved.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-01-10T10:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const channel = new FakeProvider({ seed: 33, rules: [] });
channel.nowSource = () => clock.now().toString();
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const list = (f: Partial<TransactionFilter> = {}) =>
  run((tx) => transactions({ crypto }, tx, ORG, { limit: 50, ...f }));
const amounts = async (f: Partial<TransactionFilter> = {}) =>
  (await list(f)).rows.map((r) => r.amountMinor);

/** A place in New York sold in dollars, and one in Lisbon sold in euros. */
let york: { id: string; roomTypeId: string; ratePlanId: string };
let lisbon: typeof york;
let guest: string;

async function place(title: string, currency: string, timezone: string): Promise<typeof york> {
  const made = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 90,
        webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
      },
      { title, kind: "single_unit", currency, timezone },
    ),
  );
  if (!made.ok) throw made.error;
  const { property, roomTypes, ratePlans } = made.value;
  return { id: property.id, roomTypeId: roomTypes[0]!.id, ratePlanId: ratePlans[0]!.id };
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-tx", country: "PT", defaultCurrency: "EUR" }),
  );
  york = await place("Brooklyn Loft", "USD", "America/New_York");
  lisbon = await place("Alfama House", "EUR", "Europe/Lisbon");
  channel.emitBooking({
    propertyId: york.id,
    roomTypeId: york.roomTypeId,
    ratePlanId: york.ratePlanId,
    arrivalDate: "2026-02-10",
    departureDate: "2026-02-12",
    days: { "2026-02-10": 10_000, "2026-02-11": 10_000 },
    currency: "USD",
    otaName: "Booking.com",
    paymentCollect: "property",
    guest: { name: "Mary Ann", surname: "Smith" },
  });
  await ingestProperty(
    {
      provider: channel,
      repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
      clock,
      orgId: ORG,
      log,
    },
    york.id,
    { dedupeKey: "t:1", requestId: "t" },
  );
  await run(async (tx) => {
    const [b] = await rawRows<{ id: string }>(tx, sql`select id from booking`);
    guest = b!.id;
    const billing = new DrizzleBillingRepository(tx, ORG);
    const folio = await billing.ensureFolio(guest);
    const pay = (amountMinor: number, receivedAt: string, state = "captured", method = "card") =>
      billing.addPayment(folio, {
        method: method as "card",
        amountMinor,
        state: state as "captured",
        receivedAt,
      });
    // ten in the evening of the 31st in New York, already February in Greenwich
    await pay(6_000, "2026-02-01T03:00:00Z");
    await pay(14_000, "2026-02-10T15:00:00Z", "captured", "cash");
    await pay(-2_000, "2026-02-12T15:00:00Z");
    // the bank said no: it is in the list, and moved nothing
    await pay(5_000, "2026-02-13T15:00:00Z", "failed");
    // a hold on the card is not money
    await pay(9_000, "2026-02-14T15:00:00Z", "held");
    const expense = (date: string, minor: number, state: string, vendor: string) =>
      tx.execute(sql`insert into owner_expense (id, org_id, property_id, date, category, vendor, description, amount_minor, currency, state)
        values (${Id.next()}, ${ORG}, ${lisbon.id}, ${date}, 'repairs', ${vendor}, 'New tap', ${minor}, 'EUR', ${state})`);
    await expense("2026-02-05", 8_000, "approved", "Canalizador Silva");
    await expense("2026-02-06", 4_000, "rejected", "Somebody else");
    const owner = Id.next();
    await tx.execute(
      sql`insert into owner (id, org_id, name) values (${owner}, ${ORG}, 'Teresa Nunes')`,
    );
    for (const [state, minor, at] of [
      ["paid", 30_000, "2026-02-20T09:00:00Z"],
      ["in_transit", 20_000, "2026-02-21T09:00:00Z"],
      ["awaiting_approval", 10_000, "2026-02-22T09:00:00Z"],
    ] as const) {
      const statement = Id.next();
      await tx.execute(sql`insert into owner_statement (id, org_id, owner_id, agreement_key, property_id, period_from, period_to, currency, totals, input_hash)
        values (${statement}, ${ORG}, ${owner}, ${Id.next()}, ${lisbon.id}, '2026-01-01', '2026-02-01', 'EUR', '{}'::jsonb, 'h')`);
      await tx.execute(sql`insert into owner_payout (id, org_id, statement_id, owner_id, amount_minor, currency, method, state, paid_at, created_at)
        values (${Id.next()}, ${ORG}, ${statement}, ${owner}, ${minor}, 'EUR', 'manual', ${state}, ${state === "paid" ? at : null}, ${at})`);
    }
  });
});
afterAll(() => handle.close());

describe("every movement of money (spec 11 §11.5b)", () => {
  it("one list, the newest first, each on the day it was where the property is", async () => {
    const all = await list();
    expect(all.rows.map((r) => [r.kind, r.date, r.amountMinor, r.currency])).toEqual([
      ["owner_payout", "2026-02-22", -10_000, "EUR"],
      ["owner_payout", "2026-02-21", -20_000, "EUR"],
      ["owner_payout", "2026-02-20", -30_000, "EUR"],
      ["payment", "2026-02-14", 9_000, "USD"],
      ["payment", "2026-02-13", 5_000, "USD"],
      ["refund", "2026-02-12", -2_000, "USD"],
      ["payment", "2026-02-10", 14_000, "USD"],
      ["expense", "2026-02-05", -8_000, "EUR"],
      ["payment", "2026-01-31", 6_000, "USD"],
    ]);
    expect(all.total).toBe(9);
    // who it was with, the guest by their short name
    expect(new Set(all.rows.map((r) => r.party))).toEqual(
      new Set(["Mary Ann S.", "Canalizador Silva", "Teresa Nunes"]),
    );
    expect(all.rows.at(-1)).toMatchObject({ bookingId: guest, propertyTitle: "Brooklyn Loft" });
  });

  it("adds up what moved, each currency by itself: nothing refused, held or waiting for a yes", async () => {
    expect((await list()).sums).toEqual([
      { currency: "USD", inMinor: 20_000, outMinor: 2_000 },
      { currency: "EUR", inMinor: 0, outMinor: 58_000 },
    ]);
    // the sums are of the whole filter, not of the rows that fit on the page
    const page = await list({ limit: 2 });
    expect(page.rows).toHaveLength(2);
    expect(page.total).toBe(9);
    expect(page.sums).toEqual((await list()).sums);
  });

  it("narrows by kind, listing, month and words, all at once", async () => {
    expect(await amounts({ kind: "refund" })).toEqual([-2_000]);
    expect(await amounts({ kind: "owner_payout" })).toEqual([-10_000, -20_000, -30_000]);
    expect(await amounts({ propertyId: york.id, month: "2026-01" })).toEqual([6_000]);
    expect(await amounts({ propertyId: york.id, month: "2026-02" })).toEqual([
      9_000, 5_000, -2_000, 14_000,
    ]);
    expect(await amounts({ month: "2026-03" })).toEqual([]);
    expect(await amounts({ q: "canaliz" })).toEqual([-8_000]);
    expect(await amounts({ q: "smith", kind: "refund" })).toEqual([-2_000]);
    expect(await amounts({ q: "alfama" })).toHaveLength(4);
    // what somebody types is text, never a pattern
    expect(await amounts({ q: "%" })).toEqual([]);
    expect(await amounts({ q: "_" })).toEqual([]);
  });
});
