import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  byText,
  createProperty,
  FakeClock,
  FakePaymentProvider,
  FakePayoutProvider,
  Id,
  ingestProperty,
  type AgreementTerms,
  type Crypto,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleAnalyticsRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  writeAbsence,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import {
  autoSendStatements,
  executePayout,
  generateDueStatements,
  generateStatement,
  initiatePayout,
  pollPayouts,
  sendStatement,
} from "./owners.js";
import { moneyQueue } from "./financials.js";
import { guestsToChase } from "./guest-money/index.js";
import { financialOverview, guestPaymentStats } from "./financial-overview.js";
import { textPdf } from "./statement-pdf.js";

/**
 * M5 exit (spec 15, spec 17 §17.7): close a month. Agreement with a mid-month
 * version change, bookings across the month boundary, an approved expense with
 * markup, an owner stay; the draft regenerates byte-identical; approve → send
 * freezes it (INV-13); a cancellation after send restates on the next statement
 * (STMT-4); a payout above the threshold needs a second person (PAY-1) and the
 * fake provider settles it (PAY-2); no night is ever billed twice; RBAC-9: a
 * second owner cannot see the first owner's statement through the portal reads.
 */
let handle: DbHandle;
const ORG = Id.next();
const FINANCE = Id.next();
const FINANCE2 = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-05-03T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 5, rules: [] });
fake.nowSource = () => clock.now().toString();
const payouts = new FakePayoutProvider();
const payments = new FakePaymentProvider();
const mails: Array<{ to: string; template: string }> = [];
const deps = {
  clock,
  crypto,
  log,
  payouts,
  mailer: {
    send: async (m: { to: string; template: string }) => {
      mails.push(m);
    },
  },
};
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;
let unitId: string;
let ownerId: string;
let otherOwnerId: string;
let agreementKey: string;
const repo = <T>(fn: (r: DrizzleOwnerRepository) => Promise<T>) =>
  asSystem(handle.db, ORG, (tx) => fn(new DrizzleOwnerRepository(tx, ORG, crypto)));
const terms = (
  over: Partial<Omit<AgreementTerms, "id" | "version">> = {},
): Omit<AgreementTerms, "id" | "version"> & { createdBy: string } => ({
  ownerId,
  propertyId,
  unitIds: null,
  model: { kind: "commission_pct", rateBps: 2000 },
  commissionBasis: "net_of_ota_commission",
  deductibles: {
    maintenance: { kind: "marked_up", markupBps: 1000 },
    consumables: { kind: "absorbed" },
  },
  cleaningFees: { kind: "kept" },
  ownerStays: { kind: "rate", nightlyMinor: 3000 },
  ownerStayAllowanceNights: 1,
  payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
  vat: { onFee: false, rateBps: 0 },
  currency: "EUR",
  effectiveFrom: "2026-01-01",
  effectiveTo: null,
  createdBy: FINANCE,
  ...over,
});
async function ingest(): Promise<void> {
  const r = new BookingRepositoryPerCall(handle.db, ORG, crypto);
  await ingestProperty({ provider: fake, repo: r, clock, orgId: ORG, log }, propertyId, {
    dedupeKey: `t:${String(clock.now().epochMilliseconds)}`,
    requestId: "t",
  });
}
const APRIL = { from: "2026-04-01", to: "2026-05-01" };
const MAY = { from: "2026-05-01", to: "2026-06-01" };

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-own", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values([
      { id: FINANCE, email: "fin@example.com", name: "Fin", passwordHash: "x", locale: "en" },
      { id: FINANCE2, email: "fin2@example.com", name: "Fin Two", passwordHash: "x", locale: "en" },
    ]);
  });
  const created = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 120,
          webhookCredentials: async () => ({ token: "tok-own", secretSealed: "s:x" }),
        },
        { title: "Douro Flat", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  unitId = created.value.units[0]!.id;
  await asSystem(handle.db, ORG, (tx) =>
    tx.update(schema.property).set({ state: "live", channexPropertyId: propertyId }),
  );
  ownerId = (
    await repo((r) =>
      r.createOwner({
        type: "individual",
        name: "Rui Owner",
        email: "rui@example.com",
        phone: null,
        address: {},
        taxId: "PT123",
        locale: "pt",
        notes: null,
      }),
    )
  ).id;
  otherOwnerId = (
    await repo((r) =>
      r.createOwner({
        type: "company",
        name: "Other Co",
        email: null,
        phone: null,
        address: {},
        taxId: null,
        locale: "en",
        notes: null,
      }),
    )
  ).id;
});
afterAll(() => handle.close());

describe("closing April for one owner", () => {
  it("agreements version without overlapping (AGR-1, INV-12); bank details are sealed and masked (PAY-1)", async () => {
    const v1 = await repo((r) => r.saveAgreement(terms()));
    agreementKey = v1.agreementKey;
    // v2 from mid-April: 25 % on gross
    const v2 = await repo((r) =>
      r.saveAgreement({
        ...terms({
          model: { kind: "commission_pct", rateBps: 2500 },
          commissionBasis: "gross",
          effectiveFrom: "2026-04-16",
        }),
        agreementKey,
      }),
    );
    expect(v2.version).toBe(2);
    const versions = await repo((r) => r.segmentsFor(agreementKey, APRIL));
    expect(versions.map((v) => [v.version, v.effectiveFrom, v.effectiveTo])).toEqual([
      [1, "2026-01-01", "2026-04-16"],
      [2, "2026-04-16", null],
    ]);
    const chain = (e: unknown): string => {
      let out = "";
      let cur: unknown = e;
      for (let i = 0; i < 5 && cur instanceof Error; i++) {
        out += ` ${cur.message}`;
        cur = cur.cause;
      }
      return out;
    };
    const overlap = await repo((r) =>
      r.saveAgreement(terms({ ownerId: otherOwnerId, effectiveFrom: "2026-03-01" })),
    ).catch((e: unknown) => e);
    expect(chain(overlap)).toMatch(/INV-12|overlaps/);
    await repo((r) => r.setPayoutDetails(ownerId, "PT50 0002 0123 1234 5678 9015 4"));
    const o = (await repo((r) => r.owner(ownerId)))!;
    expect(o.payoutDetailsMasked).toBe("••••0154");
    expect(o.payoutDetailsMasked).not.toContain("0002");
  });

  it("bookings across the boundary, an expense with markup, an owner stay: the draft is explained line by line and regenerates byte-identical (STMT-1..3, OWN-1)", async () => {
    // 3 nights spanning March→April, 2 nights mid-April, 2 nights at the end of April
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-03-30",
      departureDate: "2026-04-02",
      days: { "2026-03-30": 10000, "2026-03-31": 10000, "2026-04-01": 12000 },
    });
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-04-10",
      departureDate: "2026-04-12",
      days: { "2026-04-10": 15000, "2026-04-11": 15000 },
    });
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-04-28",
      departureDate: "2026-04-30",
      days: { "2026-04-28": 20000, "2026-04-29": 20000 },
    });
    await ingest();
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(sql`update booking set ota_commission_minor = round(total_amount_minor * 0.15)`),
    );
    const expenseId = await repo((r) =>
      r.createExpense({
        propertyId,
        unitId: null,
        date: "2026-04-15",
        category: "maintenance",
        vendor: "Gas Co",
        description: "Boiler service",
        amountMinor: 8000,
        currency: "EUR",
        receiptRef: "data:image/jpeg;name=r.jpg",
        rebillable: true,
        rebillReason: null,
        submittedBy: FINANCE,
      }),
    );
    await repo((r) =>
      r.createExpense({
        propertyId,
        unitId: null,
        date: "2026-04-16",
        category: "consumables",
        vendor: null,
        description: "Soap",
        amountMinor: 900,
        currency: "EUR",
        receiptRef: null,
        rebillable: true,
        rebillReason: null,
        submittedBy: FINANCE,
      }),
    );
    // EXP-1: not on a statement until approved; four-eyes refuses the submitter
    await expect(repo((r) => r.approveExpense(expenseId, FINANCE, true))).rejects.toThrow(
      /four-eyes/,
    );
    await repo((r) => r.approveExpense(expenseId, FINANCE2, true));
    await asSystem(handle.db, ORG, (tx) =>
      new DrizzleOperationsRepository(tx, ORG).insertBlock({
        id: Id.next(),
        propertyId,
        roomTypeId,
        unitId,
        dateFrom: "2026-04-20",
        dateTo: "2026-04-22",
        reason: "owner_stay",
        reducesAvailability: true,
        ownerId,
        createdBy: FINANCE,
      }),
    );
    const first = await generateStatement({ db: handle.db, ...deps }, ORG, agreementKey, APRIL);
    const st = (await repo((r) => r.statement(first!.id)))!;
    const revenue = st.lines.filter((l) => l.kind === "booking_revenue");
    expect(revenue.map((l) => l.date)).toEqual([
      "2026-04-01",
      "2026-04-10",
      "2026-04-11",
      "2026-04-28",
      "2026-04-29",
    ]);
    expect(st.totals.grossRevenue).toBe(12000 + 30000 + 40000);
    // v1 governs 04-01..04-15 (net of commission, 20 %), v2 governs 04-16..04-30 (gross, 25 %)
    const fees = st.lines.filter((l) => l.kind === "management_fee");
    expect(fees.map((f) => f.agreementVersion)).toEqual([1, 2]);
    expect(fees[1]!.amountMinor).toBe(-10000);
    expect(st.lines.filter((l) => l.kind === "expense").map((l) => l.amountMinor)).toEqual([-8000]);
    expect(st.lines.filter((l) => l.kind === "expense_markup").map((l) => l.amountMinor)).toEqual([
      -800,
    ]);
    expect(st.lines.filter((l) => l.kind === "owner_stay").map((l) => l.amountMinor)).toEqual([
      0, -3000,
    ]);
    expect(
      st.lines.every(
        (l) =>
          l.bookingId || l.expenseId || l.blockId || l.adjustmentId || l.kind === "management_fee",
      ),
    ).toBe(true);
    expect(st.anomalies.some((a) => a.includes("receipt") || a.includes("estimated"))).toBe(false);
    // byte-identical regeneration
    const second = await generateStatement({ db: handle.db, ...deps }, ORG, agreementKey, APRIL);
    expect(second!.id).toBe(first!.id);
    expect(second!.changed).toBe(false);
    const again = (await repo((r) => r.statement(first!.id)))!;
    expect(JSON.stringify(again.lines.map((l) => [l.seq, l.kind, l.date, l.amountMinor]))).toBe(
      JSON.stringify(st.lines.map((l) => [l.seq, l.kind, l.date, l.amountMinor])),
    );
    expect(again.inputHash).toBe(st.inputHash);
    // the PDF is deterministic too
    const a = textPdf(["a", "b"], { title: "t" });
    const b = textPdf(["a", "b"], { title: "t" });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect(Buffer.from(a).toString("latin1")).toMatch(/^%PDF-1\.4/);
  });

  it("approve → send freezes the statement (INV-13) and mails the owner; the sweep drafts the same period once", async () => {
    const [st] = await repo((r) => r.statements({ agreementKey }));
    await repo((r) => r.approve(st!.id, FINANCE));
    const sent = await sendStatement({ db: handle.db, ...deps }, ORG, st!.id);
    expect(sent.mailedTo).toBe("rui@example.com");
    expect(sent.pdfBytes).toBeGreaterThan(500);
    const frozen = (await repo((r) => r.statement(st!.id)))!;
    expect(frozen.state).toBe("sent");
    expect(frozen.pdfRef).toMatch(/^data:application\/pdf;base64,/);
    await expect(
      asSystem(handle.db, ORG, (tx) =>
        tx.execute(
          sql`update owner_statement_line set amount_minor = 1 where statement_id = ${st!.id}`,
        ),
      ),
    ).rejects.toThrow();
    await expect(
      asSystem(handle.db, ORG, (tx) =>
        tx.execute(sql`update owner_statement set totals = '{}'::jsonb where id = ${st!.id}`),
      ),
    ).rejects.toThrow();
    await expect(
      generateStatement({ db: handle.db, ...deps }, ORG, agreementKey, APRIL),
    ).rejects.toThrow(/INV-13/);
    // the daily sweep (today 2026-05-03 → April) leaves the sent statement alone
    const sweep = await generateDueStatements({ db: handle.db, ...deps }, ORG);
    expect(sweep).toEqual({ generated: 0, refreshed: 0 });
  });

  it("a cancellation after send restates on the next statement with a link to the origin (STMT-4, OWN-2); nights are never billed twice", async () => {
    const cancelled = fake.ledger.emitted[1]!; // the 04-10..04-12 booking
    fake.cancelBooking(cancelled.bookingId);
    clock.set("2026-06-02T09:00:00Z");
    await ingest();
    const may = await generateStatement({ db: handle.db, ...deps }, ORG, agreementKey, MAY);
    const st = (await repo((r) => r.statement(may!.id)))!;
    const adj = st.lines.filter((l) => l.kind === "adjustment");
    expect(adj.map((l) => l.amountMinor)).toEqual([-15000, -15000]);
    expect(adj[0]!.basis.originStatementId).toBeDefined();
    expect(adj[0]!.bookingId).toBe(
      (
        await asSystem(handle.db, ORG, (tx) =>
          rawRows<{ id: string }>(
            tx,
            sql`select id from booking where channex_booking_id = ${cancelled.bookingId}`,
          ),
        )
      )[0]!.id,
    );
    expect(st.lines.filter((l) => l.kind === "booking_revenue")).toHaveLength(0);
    // the same night can never land on two live statements
    const [aprilSt] = await repo((r) => r.statements({ agreementKey, before: "2026-05-01" }));
    await expect(
      asSystem(handle.db, ORG, (tx) =>
        tx.execute(sql`insert into owner_statement_night (org_id, statement_id, booking_room_id, booking_id, date, amount_minor)
          select org_id, ${may!.id}, booking_room_id, booking_id, date, amount_minor from owner_statement_night where statement_id = ${aprilSt!.id} limit 1`),
      ),
    ).rejects.toThrow();
    // regenerating May applies the restatement once
    const again = await generateStatement({ db: handle.db, ...deps }, ORG, agreementKey, MAY);
    expect(
      (await repo((r) => r.statement(again!.id)))!.lines.filter((l) => l.kind === "adjustment"),
    ).toHaveLength(2);
  });

  it("payouts: four-eyes above the threshold, provider execution and settlement (PAY-1..3)", async () => {
    const [april] = await repo((r) => r.statements({ agreementKey, before: "2026-05-01" }));
    expect(april!.state).toBe("sent");
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(
        sql`update organization set settings = settings || '{"payout_four_eyes_minor": 10000}'::jsonb where id = ${ORG}`,
      ),
    );
    const p = await asSystem(handle.db, ORG, (tx) =>
      initiatePayout(tx, ORG, crypto, {
        statementId: april!.id,
        method: "provider",
        initiatedBy: FINANCE,
        reference: null,
        providerKind: "fake",
      }),
    );
    expect(p.awaitingApproval).toBe(true);
    expect(p.amountMinor).toBe(Number(april!.totals.payable));
    await expect(repo((r) => r.approvePayout(p.payoutId, FINANCE))).rejects.toThrow(/four-eyes/);
    await repo((r) => r.approvePayout(p.payoutId, FINANCE2));
    const r1 = await executePayout({ db: handle.db, ...deps }, ORG, p.payoutId);
    expect(r1.state).toBe("in_transit");
    expect(payouts.transfers.get(r1.providerRef!)!.req.destinationRef).toContain("PT50");
    payouts.settle();
    expect(await pollPayouts({ db: handle.db, ...deps }, ORG)).toEqual({ paid: 1, failed: 0 });
    const paid = (await repo((r) => r.statement(april!.id)))!;
    expect(paid.state).toBe("paid");
    expect(paid.payouts[0]!.state).toBe("paid");
    // executing twice is idempotent at the provider
    expect(
      await executePayout({ db: handle.db, ...deps }, ORG, p.payoutId).catch(
        (e: Error) => e.message,
      ),
    ).toMatch(/payout is paid/);
  });

  it("RBAC-9 / OWN-3: portal reads are scoped to the owner; another owner sees nothing of theirs", async () => {
    const mine = await repo((r) => r.statements({ ownerId }));
    const theirs = await repo((r) => r.statements({ ownerId: otherOwnerId }));
    expect(mine.length).toBeGreaterThan(0);
    expect(theirs).toHaveLength(0);
    expect(
      await repo((r) => r.portalBookings(otherOwnerId, "2026-04-01", "2026-06-01")),
    ).toHaveLength(0);
    const bookings = await repo((r) => r.portalBookings(ownerId, "2026-04-01", "2026-06-01"));
    expect(bookings.length).toBeGreaterThan(0);
    // PORT-1: first name only, no email, no totals
    expect(Object.keys(bookings[0]!)).not.toContain("email");
    expect(Object.keys(bookings[0]!)).not.toContain("totalMinor");
    const dash = await repo((r) => r.portalDashboard(ownerId, "2026-04-01", "2026-05-01"));
    expect(dash.nightsSold).toBe(3);
  });
});

/** Spec 11 §11.6: the money queue reads the same rows these tests just created. */
describe("what money needs from a person today", () => {
  const queue = () =>
    asSystem(handle.db, ORG, (tx) => moneyQueue({ crypto, clock, payments }, tx, ORG));

  it("lists every statement by the state it is actually in, with the statement's own net", async () => {
    const q = await queue();
    const all = await repo((r) => r.statements({}));
    const byState = (state: string) => all.filter((s) => s.state === state);
    expect(q.statementsToApprove.map((s) => s.id).sort()).toEqual(
      byState("draft")
        .map((s) => s.id)
        .sort(),
    );
    expect(q.statementsToSend.map((s) => s.id).sort()).toEqual(
      byState("approved")
        .map((s) => s.id)
        .sort(),
    );
    for (const row of [...q.statementsToApprove, ...q.statementsToSend]) {
      const source = all.find((s) => s.id === row.id)!;
      expect(row.netMinor).toBe(Number(source.totals.netDue ?? 0));
      expect(row.currency).toBe(source.currency);
      expect(row.period).toBe(source.periodFrom.slice(0, 7));
    }
  });

  it("stops asking about an owner once a payout is recorded against their statement", async () => {
    const q = await queue();
    const paid = await repo((r) => r.payouts({ state: "paid" }));
    expect(paid.length).toBeGreaterThan(0);
    for (const p of paid) expect(q.payoutsToRecord.map((x) => x.id)).not.toContain(p.statementId);
    // and a sent statement with nothing against it is still asked about
    const sentStatements = await repo((r) => r.statements({ state: "sent" }));
    const settled = new Set(
      (
        await Promise.all(
          ["paid", "pending", "awaiting_approval", "failed"].map((st) =>
            repo((r) => r.payouts({ state: st })),
          ),
        )
      )
        .flat()
        .map((p) => p.statementId),
    );
    for (const st of sentStatements.filter((x) => !settled.has(x.id)))
      expect(q.payoutsToRecord.find((x) => x.id === st.id)).toMatchObject({
        state: "unrecorded",
        amountMinor: Number(st.totals.netDue ?? 0),
      });
  });

  /** A stay with a folio of its own, that owes exactly `minor` from the day of arrival. */
  const owes = async (
    minor: number,
  ): Promise<{ id: string; folioId: string; currency: string }> => {
    const [b] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; currency: string; total: number }>(
        tx,
        sql`select b.id, b.currency, b.total_amount_minor::float8 as total from booking b
            where b.status <> 'cancelled' and b.arrival_date <= '2026-05-01'
              and not exists (select 1 from folio f where f.booking_id = b.id) order by b.id limit 1`,
      ),
    );
    const folioId = Id.next();
    await asSystem(handle.db, ORG, async (tx) => {
      await tx.execute(
        sql`insert into folio (id, org_id, property_id, booking_id, label, currency)
            select ${folioId}, ${ORG}, property_id, id, 'Main', ${b!.currency} from booking where id = ${b!.id}`,
      );
      await tx.execute(
        sql`insert into folio_line (id, org_id, folio_id, kind, description, date, amount_minor)
            values (${Id.next()}, ${ORG}, ${folioId}, 'extra', 'Late checkout', '2026-05-02', ${minor})`,
      );
      // the room itself was paid at the desk
      await tx.execute(
        sql`insert into payment (id, org_id, folio_id, method, amount_minor, state, received_at)
            values (${Id.next()}, ${ORG}, ${folioId}, 'cash', ${b!.total}, 'captured', '2026-05-01T12:00:00Z')`,
      );
    });
    return { id: b!.id, folioId, currency: b!.currency };
  };

  it("finds a guest who still owes something, and drops them once they have paid", async () => {
    const b = await owes(4500);
    const row = (await queue()).guestsOwing.rows.find((g) => g.bookingId === b.id);
    // nobody agreed a day for it, so it is for a person to ask
    expect(row).toMatchObject({ amountMinor: 4500, currency: b.currency, asks: 0, next: "person" });
    const pay = (minor: number, state: string) =>
      asSystem(handle.db, ORG, (tx) =>
        tx.execute(
          sql`insert into payment (id, org_id, folio_id, method, amount_minor, state, provider_ref, received_at)
              values (${Id.next()}, ${ORG}, ${b.folioId}, 'card', ${minor}, ${state}, 'pi_1', '2026-05-03T08:00:00Z')`,
        ),
      );
    // the host's assistant reads the same list, for one listing when it wants
    const listed = (q: { limit: number; propertyId?: string }) =>
      asSystem(handle.db, ORG, (tx) => guestsToChase({ crypto, clock, payments }, tx, ORG, q));
    const first = await listed({ limit: 1, propertyId: row!.propertyId });
    expect(first.rows).toHaveLength(1);
    expect(first.total).toBeGreaterThanOrEqual(1);
    expect(await listed({ limit: 5, propertyId: Id.next() })).toEqual({ rows: [], total: 0 });
    await pay(4500, "captured");
    expect((await queue()).guestsOwing.rows.find((g) => g.bookingId === b.id)).toBeUndefined();
    expect((await queue()).toGiveBack.rows.find((g) => g.bookingId === b.id)).toBeUndefined();
    // paid twice: now the host owes the guest, and says so until it is on its way back
    await pay(4500, "captured");
    expect((await queue()).toGiveBack.rows.find((g) => g.bookingId === b.id)).toMatchObject({
      amountMinor: 4500,
    });
    await pay(-4500, "refunding");
    expect((await queue()).toGiveBack.rows.find((g) => g.bookingId === b.id)).toBeUndefined();
  });

  it("lists an instalment due today, says it is asked for by itself, and ignores one due later", async () => {
    const [b] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; currency: string }>(
        tx,
        sql`insert into booking (id, org_id, property_id, channex_booking_id, ota_name, status, currency, total_amount_minor,
              arrival_date, departure_date, last_revision_inserted_at, mapping_state)
            select ${Id.next()}, org_id, property_id, 'bk-instalments', 'direct', 'new', currency, 11100,
              '2026-08-01', '2026-08-04', last_revision_inserted_at, mapping_state from booking limit 1
            returning id, currency`,
      ),
    );
    const add = (dueOn: string, amount: number, position: number) =>
      asSystem(handle.db, ORG, (tx) =>
        tx.execute(
          sql`insert into payment_schedule (id, org_id, booking_id, rule_id, name, position, due_on, amount_minor, currency, state)
              values (${Id.next()}, ${ORG}, ${b!.id}, null, 'Balance', ${position}, ${dueOn}, ${amount}, ${b!.currency}, 'scheduled')`,
        ),
      );
    const today = clock.today("UTC").toString();
    await add(today, 1200, 0);
    await add("2099-01-01", 9900, 1);
    expect((await queue()).guestsOwing.rows.find((g) => g.bookingId === b!.id)).toMatchObject({
      amountMinor: 1200,
      currency: b!.currency,
      since: today,
      next: "ask",
    });
  });
});

/** Spec 11 §11.5b: the overview reads the same rows, keeps currencies apart and loses no money. */
describe("the financials overview", () => {
  const overview = () =>
    asSystem(handle.db, ORG, (tx) => financialOverview({ crypto, clock }, tx, ORG));

  it("owes what the money queue owes and owes the owners what their statements say", async () => {
    const o = await overview();
    const q = await asSystem(handle.db, ORG, (tx) =>
      moneyQueue({ crypto, clock, payments }, tx, ORG),
    );
    expect(o.balanceDueCount).toBeGreaterThan(0);
    expect(o.balanceDueCount).toBe(q.guestsOwing.total);
    const owed = q.guestsOwing.rows.reduce((a, g) => a + g.amountMinor, 0);
    expect(o.balanceDue.reduce((a, c) => a + c.minor, 0)).toBe(owed);
    const open = [
      ...(await repo((r) => r.statements({ state: "draft" }))),
      ...(await repo((r) => r.statements({ state: "approved" }))),
    ];
    expect(o.draftStatements).toBe(open.filter((st) => st.state === "draft").length);
    expect(o.ownerPayable.reduce((a, c) => a + c.minor, 0)).toBe(
      open.reduce((a, st) => a + Number(st.totals.payable ?? st.totals.netDue ?? 0), 0),
    );
    expect(o.revenueByMonth).toHaveLength(7);
    expect(o.revenueByMonth.at(-1)?.month).toBe(clock.today("UTC").toString().slice(0, 7));
  });

  it("lists payments in and expenses out, signed, newest first", async () => {
    const o = await overview();
    const payment = o.transactions.find((t) => t.kind === "payment" && t.method === "card");
    expect(payment).toMatchObject({ amountMinor: 4500, state: "captured" });
    for (const t of o.transactions.filter((x) => x.kind === "expense" || x.kind === "owner_payout"))
      expect(t.amountMinor).toBeLessThanOrEqual(0);
  });

  it("counts what guests paid online, what is late, held and given back", async () => {
    const stats = () => asSystem(handle.db, ORG, (tx) => guestPaymentStats({ clock }, tx, ORG));
    const eur = (xs: Array<{ currency: string; minor: number }>) =>
      xs.find((x) => x.currency === "EUR")?.minor ?? 0;
    const before = await stats();
    const [f] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; booking_id: string }>(
        tx,
        sql`select id, booking_id from folio where currency = 'EUR' limit 1`,
      ),
    );
    const row = (minor: number, state: string, ref: string | null) =>
      asSystem(handle.db, ORG, (tx) =>
        tx.execute(
          sql`insert into payment (id, org_id, folio_id, method, amount_minor, state, provider_ref, received_at)
              values (${Id.next()}, ${ORG}, ${f!.id}, 'card', ${minor}, ${state}, ${ref}, '2026-05-03T08:30:00Z')`,
        ),
      );
    await row(3000, "captured", "pi_2");
    // a card on the terminal in the lobby is not a payment online
    await row(700, "captured", null);
    await row(-1000, "refunded", "re_2");
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(
        sql`insert into deposit (id, org_id, booking_id, amount_minor, currency, opens_days_before, return_days_after,
              state, how, provider_ref, held_at, return_on)
            values (${Id.next()}, ${ORG}, ${f!.booking_id}, 25000, 'EUR', 2, 1,
              'held', 'charge', 'pi_3', '2026-05-01T12:00:00Z', '2026-05-09')`,
      ),
    );
    const after = await stats();
    expect(after.onlineCount).toBe(before.onlineCount + 1);
    expect(eur(after.online)).toBe(eur(before.online) + 3000);
    expect(after.refundsCount).toBe(before.refundsCount + 1);
    expect(eur(after.refunds)).toBe(eur(before.refunds) + 1000);
    expect(eur(after.held)).toBe(eur(before.held) + 25_000);
    expect(after.lateCount).toBe((await overview()).balanceDueCount);
  });
});

/** STMT-5: the statement schedule a manager sets on the Owners page is the one the worker reads. */
describe("the statement schedule", () => {
  it("turns automatic sending off and on, with its delay", async () => {
    await repo((r) => r.setStatementAutoSend(false, 7));
    expect(await repo((r) => r.orgSetting("statement_auto_send"))).toBe("off");
    expect(await autoSendStatements({ db: handle.db, ...deps }, ORG)).toBe(0);
    await repo((r) => r.setStatementAutoSend(true, 3));
    expect(await repo((r) => r.orgSetting("statement_auto_send"))).toBe("on");
    expect(await repo((r) => r.orgSetting("statement_auto_send_days"))).toBe("3");
    await expect(repo((r) => r.setStatementAutoSend(true, 1.5))).rejects.toThrow();
  });

  it("runs the sweep inside the caller's transaction, as the Owners page does", async () => {
    const r = await asSystem(handle.db, ORG, (tx) =>
      generateDueStatements({ db: handle.db, ...deps }, ORG, (fn) => fn(tx)),
    );
    expect(r).toEqual({ generated: expect.any(Number), refreshed: expect.any(Number) });
  });
});

/** Channels list taxes and cleaning in the currency's smallest unit, whatever that is. */
describe("a listing in Tunisian dinars", () => {
  it("passes the cleaning fee on and takes the withheld tax off at what they really are", async () => {
    const tnd = await withTenant(
      handle.db,
      { orgId: ORG, actor: { type: "system", id: "t" } },
      (tx) =>
        createProperty(
          {
            repo: new DrizzlePropertyRepository(tx, ORG),
            clock,
            orgId: ORG,
            horizonDays: 60,
            webhookCredentials: async () => ({ token: "tok-tnd", secretSealed: "s:x" }),
          },
          { title: "Dar Sidi", kind: "single_unit", currency: "TND", timezone: "Africa/Tunis" },
        ),
    );
    if (!tnd.ok) throw tnd.error;
    const place = tnd.value.property.id;
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(
        sql`update property set state = 'live', channex_property_id = ${place} where id = ${place}`,
      ),
    );
    const { agreementKey: key } = await repo((r) =>
      r.saveAgreement(
        terms({
          propertyId: place,
          currency: "TND",
          commissionBasis: "net_of_tax",
          cleaningFees: { kind: "passed" },
        }),
      ),
    );
    fake.emitBooking({
      propertyId: place,
      roomTypeId: tnd.value.roomTypes[0]!.id,
      ratePlanId: tnd.value.ratePlans[0]!.id,
      arrivalDate: "2026-04-06",
      departureDate: "2026-04-08",
      days: { "2026-04-06": 180_500, "2026-04-07": 180_500 },
      currency: "TND",
      services: [{ name: "Cleaning fee", amount: 55_250, isInclusive: false, type: "cleaning" }],
      taxes: [
        { name: "Sales tax", amount: 12_000, isInclusive: true, withheldByOta: true },
        // taken from the guest on top of the price: nothing the owner ever had
        { name: "City tax", amount: 6_000, isInclusive: false, withheldByOta: true },
      ],
    });
    await ingestProperty(
      {
        provider: fake,
        repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
        clock,
        orgId: ORG,
        log,
      },
      place,
      { dedupeKey: "t:tnd", requestId: "t" },
    );
    const made = await generateStatement({ db: handle.db, ...deps }, ORG, key, APRIL);
    const { totals } = (await repo((r) => r.statement(made!.id)))!;
    expect(totals).toMatchObject({ grossRevenue: 361_000, withheldTax: 12_000, cleaning: 55_250 });
    // and the reports read the same tax from the same revision
    const [fact] = await asSystem(handle.db, ORG, async (tx) => {
      await new DrizzleAnalyticsRepository(tx, ORG).rebuild(APRIL.from, APRIL.to);
      return rawRows<{ withheld: number }>(
        tx,
        sql`select sum(withheld_tax_minor)::int as withheld from fact_room_night where property_id = ${place}`,
      );
    });
    expect(fact!.withheld).toBe(12_000);
  });
});

/** Spec 17 §17.2: an owner is paid for the rooms that were slept in, whoever else booked with them. */
describe("two rooms, and nobody came for one of them", () => {
  it("the owner gets the other room, and what an earlier statement paid too much comes off the next", async () => {
    const made = await withTenant(
      handle.db,
      { orgId: ORG, actor: { type: "system", id: "t" } },
      (tx) =>
        createProperty(
          {
            repo: new DrizzlePropertyRepository(tx, ORG),
            clock,
            orgId: ORG,
            horizonDays: 60,
            webhookCredentials: async () => ({ token: "tok-two", secretSealed: "s:x" }),
          },
          {
            title: "Casa Dupla",
            kind: "multi_unit",
            currency: "EUR",
            timezone: "Europe/Lisbon",
            roomTypes: [{ title: "Double", countOfRooms: 2, occAdults: 2, occChildren: 0 }],
            ratePlans: [{ title: "Standard", baseRateMinor: 10_000 }],
          },
        ),
    );
    if (!made.ok) throw made.error;
    const place = made.value.property.id;
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(
        sql`update property set state = 'live', channex_property_id = ${place} where id = ${place}`,
      ),
    );
    const { agreementKey: key } = await repo((r) =>
      r.saveAgreement(terms({ propertyId: place, commissionBasis: "gross" })),
    );
    const { bookingId: ref } = fake.emitBooking({
      propertyId: place,
      roomTypeId: made.value.roomTypes[0]!.id,
      ratePlanId: made.value.ratePlans[0]!.id,
      arrivalDate: "2026-04-29",
      departureDate: "2026-05-02",
      days: { "2026-04-29": 10_000, "2026-04-30": 10_000, "2026-05-01": 10_000 },
      rooms: 2,
    });
    await ingestProperty(
      {
        provider: fake,
        repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
        clock,
        orgId: ORG,
        log,
      },
      place,
      { dedupeKey: "t:two", requestId: "t" },
    );
    const april = await generateStatement({ db: handle.db, ...deps }, ORG, key, APRIL);
    expect((await repo((r) => r.statement(april!.id)))!.totals.grossRevenue).toBe(40_000);
    await repo((r) => r.approve(april!.id, FINANCE));
    await sendStatement({ db: handle.db, ...deps }, ORG, april!.id);

    // only now somebody writes down that the second room stayed empty
    await asSystem(handle.db, ORG, async (tx) => {
      const [room] = await rawRows<{ bookingId: string; bookingRoomId: string }>(
        tx,
        sql`select b.id as "bookingId", br.id as "bookingRoomId" from booking b join booking_room br on br.booking_id = b.id
            where b.channex_booking_id = ${ref} order by br.id desc limit 1`,
      );
      await writeAbsence(tx, ORG, {
        ...{ ...room!, absent: true, by: FINANCE, at: clock.now().toString() },
      });
    });
    const may = await generateStatement({ db: handle.db, ...deps }, ORG, key, MAY);
    const st = (await repo((r) => r.statement(may!.id)))!;
    const of = (kind: string) =>
      st.lines.filter((l) => l.kind === kind).map((l) => [l.date, l.amountMinor]);
    expect(of("booking_revenue")).toEqual([["2026-05-01", 10_000]]);
    expect(of("adjustment").map(([, minor]) => minor)).toEqual([-10_000, -10_000]);

    // the reports count the same nights, and a stay that took place
    await asSystem(handle.db, ORG, async (tx) => {
      await new DrizzleAnalyticsRepository(tx, ORG).rebuild(APRIL.from, MAY.to);
      const [sum] = await rawRows<{ nights: number; minor: number; booked: string }>(
        tx,
        sql`select sum(rooms)::int as nights, sum(room_revenue_minor)::int as minor,
              (select min(status) from fact_booking where property_id = ${place}) as booked
            from fact_room_night where property_id = ${place} and status = 'confirmed'`,
      );
      expect(sum).toEqual({ nights: 3, minor: 30_000, booked: "confirmed" });
    });
    // the owner's own list shows the stay, and the room that stayed empty as what it is
    const rows = await repo((r) => r.portalBookings(ownerId, "2026-04-29", "2026-05-03"));
    expect(
      rows
        .filter((r) => r.propertyId === place)
        .map((r) => r.status)
        .sort(byText),
    ).toEqual(["new", "no_show"]);
  });
});
