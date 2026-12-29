import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Id, type PaymentState } from "@pms/core";
import * as s from "../schema/index.js";
import { ANA, GuestBook, type Customer } from "../testing/guest-book.js";
import { forgetGuests } from "./guest-erasure.js";
import { DrizzleTransactionRepository, type TransactionFilter } from "./transactions.js";

/**
 * Spec 11 FIN-9: the money of one loft in Lisbon and one in Tunis, as one list. What is typed into
 * the search is held against names that lie sealed, and the sums are those of the whole filter.
 */
let book: GuestBook;
const RUI: Customer = { name: "Rui", surname: "Costa", email: "rui@costa.pt" };
const tunis = Id.next();
const bills = new Map<string, string>();
const last = { booking: "" };

const list = (f: TransactionFilter = {}, more: { limit?: number; names?: boolean } = {}) =>
  book.run((tx) => new DrizzleTransactionRepository(tx, book.org, book.crypto).list(f, more));
/** What the rows are, in a word each, to read them in a test. */
const said = async (f: TransactionFilter, more?: Parameters<typeof list>[1]) =>
  (await list(f, more)).rows.map((r) => `${r.party ?? "?"} ${String(r.amountMinor)}`);

async function bill(bookingId: string, currency = "EUR", property = book.property) {
  const id = Id.next();
  await book.run((tx) =>
    tx.insert(s.folio).values({ id, orgId: book.org, propertyId: property, bookingId, currency }),
  );
  bills.set(bookingId, id);
}
async function paid(
  bookingId: string,
  amountMinor: number,
  receivedAt: string,
  more: { method?: string; state?: PaymentState; refundOf?: string } = {},
): Promise<string> {
  const id = Id.next();
  await book.run((tx) =>
    tx.insert(s.payment).values({
      ...{ id, orgId: book.org, folioId: bills.get(bookingId)!, method: "card" },
      ...{ amountMinor, receivedAt, askedAt: more.refundOf ? receivedAt : null },
      ...more,
    }),
  );
  return id;
}

beforeAll(async () => {
  book = await GuestBook.open("org-transactions");
  const { org, property } = book;
  await book.run((tx) =>
    tx.insert(s.property).values({
      ...{ id: tunis, orgId: org, title: "Dar Sidi", kind: "single_unit", currency: "TND" },
      ...{ timezone: "Africa/Tunis", state: "live", webhookToken: "tunis", webhookSecretEnc: "x" },
    }),
  );
  const ana = await book.say(ANA, { id: "HMANA1" });
  const rui = await book.say(RUI, { id: "4455667788" });
  last.booking = rui;
  await bill(ana);
  await bill(rui);
  const refundOf = await paid(ana, 120_000, "2026-11-30T20:00:00Z");
  await paid(ana, -20_000, "2026-12-03T09:00:00Z", { refundOf, state: "refunding" });
  await paid(ana, -500, "2026-12-04T09:00:00Z", { refundOf, state: "failed" });
  await paid(rui, 4550, "2026-12-05T09:00:00Z", { method: "cash" });
  // a quarter of an hour into the new year in Tunis, and still the old one in Lisbon
  await book.run(async (tx) => {
    const [folio, stay] = [Id.next(), rui];
    await tx.insert(s.folio).values({
      ...{ id: folio, orgId: org, propertyId: tunis, bookingId: stay, currency: "TND" },
    });
    for (const f of [folio, bills.get(rui)!])
      await tx.insert(s.payment).values({
        ...{ id: Id.next(), orgId: org, folioId: f, method: "bank_transfer" },
        ...{ amountMinor: 45_500, receivedAt: "2026-12-31T23:15:00Z" },
      });
    const owner = Id.next();
    await tx.insert(s.owner).values({ id: owner, orgId: org, name: "Maria do Carmo" });
    await tx.insert(s.ownerExpense).values(
      (["submitted", "rejected"] as const).map((state) => ({
        ...{ id: Id.next(), orgId: org, propertyId: property, currency: "EUR", state },
        ...{ date: "2026-12-05", category: "maintenance", vendor: "Canalizações Reis" },
        ...{ description: "Leak 100% repaired", amountMinor: 8000 },
      })),
    );
    const statement = Id.next();
    await tx.insert(s.ownerStatement).values({
      ...{ id: statement, orgId: org, ownerId: owner, agreementKey: Id.next() },
      ...{ propertyId: property, periodFrom: "2026-11-01", periodTo: "2026-12-01" },
      ...{ currency: "EUR", totals: {}, inputHash: "x" },
    });
    await tx.insert(s.ownerPayout).values(
      (["paid", "awaiting_approval"] as const).map((state) => ({
        ...{ id: Id.next(), orgId: org, statementId: statement, ownerId: owner, currency: "EUR" },
        ...{ amountMinor: 60_000, method: "manual", state, reference: "November" },
        createdAt: "2026-12-06T09:00:00Z",
      })),
    );
  });
});
afterAll(() => book.close());

describe("transactions", () => {
  it("are one list, the newest day first, with who it was and what really moved", async () => {
    const { rows, total } = await list();
    expect(rows.map((r) => [r.date, r.kind, r.party, r.amountMinor, r.movedMinor])).toEqual([
      ["2027-01-01", "payment", "Rui Costa", 45_500, 45_500],
      ["2026-12-31", "payment", "Rui Costa", 45_500, 45_500],
      ["2026-12-06", "owner_payout", "Maria do Carmo", -60_000, expect.any(Number)],
      ["2026-12-06", "owner_payout", "Maria do Carmo", -60_000, expect.any(Number)],
      ["2026-12-05", "payment", "Rui Costa", 4550, 4550],
      ["2026-12-05", "expense", "Canalizações Reis", -8000, -8000],
      // the bank would not take it: nothing moved
      ["2026-12-04", "refund", "Ana Silva", -500, 0],
      // on its way back, and gone from here
      ["2026-12-03", "refund", "Ana Silva", -20_000, -20_000],
      ["2026-11-30", "payment", "Ana Silva", 120_000, 120_000],
    ]);
    expect(total).toBe(9);
    // of the two payouts one has left, the other waits for somebody
    const payouts = rows.filter((r) => r.kind === "owner_payout");
    expect(payouts.map((r) => r.movedMinor).toSorted((a, b) => a - b)).toEqual([-60_000, 0]);
    expect(rows[0]).toMatchObject({
      ...{ propertyTitle: "Dar Sidi", reference: "R4455667788", currency: "TND" },
      ...{ category: null, note: null, bookingId: last.booking, method: "bank_transfer" },
    });
    expect(rows.find((r) => r.kind === "expense")).toMatchObject({
      ...{ category: "maintenance", method: null, note: "Leak 100% repaired", reference: null },
    });
    // what somebody sent to an owner by hand went by bank
    expect(rows.find((r) => r.kind === "owner_payout")?.method).toBe("bank_transfer");
  });

  it("add up over the whole filter and not over the page, each currency by itself", async () => {
    const { rows, sums } = await list({}, { limit: 2 });
    expect(rows).toHaveLength(2);
    expect(sums).toEqual([
      { currency: "EUR", count: 8, inMinor: 170_050, outMinor: 88_000 },
      { currency: "TND", count: 1, inMinor: 45_500, outMinor: 0 },
    ]);
    const december = await list({ from: "2026-12-01", to: "2027-01-01" });
    expect(december.sums).toEqual([
      { currency: "EUR", count: 7, inMinor: 50_050, outMinor: 88_000 },
    ]);
    expect((await list({ from: "2030-01-01" })).sums).toEqual([]);
  });

  it("are narrowed by what they are, how they were paid and which listing", async () => {
    expect(await said({ kind: "refund" })).toEqual(["Ana Silva -500", "Ana Silva -20000"]);
    expect(await said({ kind: "refund", moved: true })).toEqual(["Ana Silva -20000"]);
    expect(await said({ method: "cash" })).toEqual(["Rui Costa 4550"]);
    expect(await said({ propertyIds: [tunis] })).toEqual(["Rui Costa 45500"]);
    expect(await said({ propertyIds: [] })).toEqual([]);
    const ways = await book.run((tx) =>
      new DrizzleTransactionRepository(tx, book.org, book.crypto).methods(),
    );
    expect(ways).toEqual(["bank_transfer", "card", "cash"]);
  });

  it("are found by the guest, the code, the supplier, the owner, the listing and what it was for", async () => {
    const ana = ["Ana Silva -500", "Ana Silva -20000", "Ana Silva 120000"];
    expect(await said({ q: "silva ana" })).toEqual(ana);
    expect(await said({ q: ANA.email! })).toEqual(ana);
    expect(await said({ q: "hmana" })).toEqual(ana);
    expect(await said({ q: "reis" })).toEqual(["Canalizações Reis -8000"]);
    expect(await said({ q: "100%" })).toEqual(["Canalizações Reis -8000"]);
    expect(await said({ q: "carmo" })).toHaveLength(2);
    expect(await said({ q: "dar sidi" })).toEqual(["Rui Costa 45500"]);
    expect(await said({ q: "nobody" })).toEqual([]);
    // a word that means something to the database means itself here
    expect(await said({ q: "%" })).toEqual(["Canalizações Reis -8000"]);
    expect(await said({ q: "_" })).toEqual([]);
  });

  it("are found by an amount, read in the currency of each", async () => {
    expect(await said({ q: "45.50" })).toEqual(["Rui Costa 45500", "Rui Costa 4550"]);
    expect(await said({ q: "45,50 €", from: "2026-12-01", to: "2027-01-01" })).toEqual([
      "Rui Costa 4550",
    ]);
    // money out is looked for without its sign
    expect(await said({ q: "200" })).toEqual(["Ana Silva -20000"]);
    expect(await said({ q: "1.200,00" })).toEqual(["Ana Silva 120000"]);
  });

  it("leave guests unnamed for whoever may not read them, and never say what was erased", async () => {
    const hidden = await said({ kind: "payment" }, { names: false });
    expect(new Set(hidden.map((x) => x.split(" ")[0]))).toEqual(new Set(["?"]));
    const rui = await book.personOf(last.booking);
    await book.desk((desk) => forgetGuests(desk, [rui], book.now));
    expect(await said({ method: "cash" })).toEqual(["? 4550"]);
    expect(await said({ q: "costa" })).toEqual([]);
  });
});
