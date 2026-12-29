import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  FakePayoutProvider,
  Id,
  ingestProperty,
  type AgreementTerms,
  type Crypto,
  type DomainEvent,
  type Mailer,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  drainOutbox,
  DrizzleBillingRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { sendAccountMail } from "./account-mail.js";
import {
  autoSendStatements,
  executePayout,
  generateDueStatements,
  generateStatement,
  initiatePayout,
  pollPayouts,
  sendStatement,
} from "./owners.js";
import type { JobControl } from "./worker/ari-push.js";
import { runSystemJob, type WorkerDeps, type WorkerWiring } from "./worker/runtime.js";
import { moneyQueue } from "./financials.js";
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
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 5, rules: [] });
fake.nowSource = () => clock.now().toString();
const payouts = new FakePayoutProvider();
const mails: Array<Parameters<Mailer["send"]>[0]> = [];
const mailer: Mailer = {
  send: async (m) => {
    mails.push(m);
  },
};
const deps = { clock, crypto, log, payouts };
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
    // the owner is written to once that is committed, under the host's own name
    expect(mails).toEqual([]);
    const asked: DomainEvent[] = [];
    await withoutTenant(handle.db, (tx) =>
      drainOutbox(tx, { publish: async (e) => void asked.push(e) }, 1_000),
    );
    const mail = asked.filter((e) => e.type === "account.mail");
    expect(mail).toHaveLength(1);
    expect(JSON.stringify(mail[0]!.payload)).not.toContain("rui@example.com");
    expect(
      await sendAccountMail(
        { db: handle.db, clock, crypto, mailer, appUrl: "https://pms.example/" },
        mail[0]!,
      ),
    ).toBe(true);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({
      to: "rui@example.com",
      template: "owner_statement",
      params: {
        period: "2026-04",
        portalUrl: `https://pms.example/owner/statements/${st!.id}`,
      },
    });
    expect(mails[0]!.params.brand).toBeTruthy();
    expect(mails[0]!.params.netDue).toMatch(/€/);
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
    // the approval leaves an event; the worker carries it out (it used to reach nobody)
    const owner = { db: handle.db, ...deps };
    await runSystemJob(
      { log, db: handle.db } as unknown as WorkerWiring,
      { owner } as unknown as WorkerDeps,
      "payout.execute",
      { type: "payout.execute", orgId: ORG, payload: { payoutId: p.payoutId } },
      { id: "job-1" } as JobControl,
      async () => undefined,
    );
    const r1 = await executePayout(owner, ORG, p.payoutId);
    expect(r1.state).toBe("in_transit");
    expect(payouts.transfers.get(r1.providerRef!)!.req.destinationRef).toContain("PT50");
    payouts.settle();
    expect(await pollPayouts({ db: handle.db, ...deps }, ORG)).toEqual({ paid: 1, failed: 0 });
    const paid = (await repo((r) => r.statement(april!.id)))!;
    expect(paid.state).toBe("paid");
    expect(paid.payouts[0]!.state).toBe("paid");
    // the queue may deliver it twice: nothing is sent again
    expect(await executePayout({ db: handle.db, ...deps }, ORG, p.payoutId)).toEqual({
      state: "paid",
      providerRef: r1.providerRef,
    });
    expect(payouts.transfers.size).toBe(1);
  });

  it("an order to pay that waited for days pays nobody: the owner may have their money already", async () => {
    const owner = { db: handle.db, ...deps };
    const now = clock.now().epochMilliseconds;
    const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
    const [april] = await repo((r) => r.statements({ agreementKey, before: "2026-05-01" }));
    /** A payout as it stands when its order was given `days` ago and nobody came for it. */
    const order = async (method: "fake" | "manual", days: number): Promise<string> => {
      const id = Id.next();
      await asSystem(handle.db, ORG, (tx) =>
        tx.execute(sql`insert into owner_payout (id, org_id, statement_id, owner_id, amount_minor, currency, method, state, reference, updated_at)
          values (${id}, ${ORG}, ${april!.id}, ${ownerId}, 1000, 'EUR', ${method}, 'pending', ${method === "manual" ? "SEPA 77" : null}, ${ago(days)})`),
      );
      return id;
    };
    const stands = async (id: string) => {
      const p = (await repo((r) => r.payouts({}))).find((x) => x.id === id)!;
      return [p.state, p.failureReason];
    };
    const before = payouts.transfers.size;

    const late = await order("fake", 3);
    expect(await executePayout(owner, ORG, late, ago(3))).toMatchObject({ state: "failed" });
    expect(await stands(late)).toEqual(["failed", "never_sent"]);

    // an order that was lost: nothing comes for it, and the hourly look says so. What somebody paid
    // by hand is written down as they said.
    const lost = await order("fake", 3);
    const byHand = await order("manual", 9);
    const fresh = await order("fake", 1);
    expect(await pollPayouts(owner, ORG)).toEqual({ paid: 1, failed: 1 });
    expect(await stands(lost)).toEqual(["failed", "never_sent"]);
    expect(await stands(byHand)).toEqual(["paid", null]);
    expect(await stands(fresh)).toEqual(["pending", null]);
    expect(payouts.transfers.size).toBe(before);
    expect(await executePayout(owner, ORG, fresh, ago(1))).toMatchObject({ state: "in_transit" });
    expect(payouts.transfers.size).toBe(before + 1);
    payouts.settle();
    await pollPayouts(owner, ORG);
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

/** What the guest of one booking pays below: the stay and what was added to it. */
let paidByGuest = 0;

/** Spec 11 §11.6: the money queue reads the same rows these tests just created. */
describe("what money needs from a person today", () => {
  const queue = () => asSystem(handle.db, ORG, (tx) => moneyQueue({ crypto, clock }, tx, ORG));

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

  it("a guest who has arrived owes the whole stay and its extras, until they are paid", async () => {
    const [b] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; currency: string; total: number }>(
        tx,
        sql`select id, currency, total_amount_minor::int as total from booking
            where status <> 'cancelled' and arrival_date <= ${clock.today("UTC").toString()} limit 1`,
      ),
    );
    const folioId = Id.next();
    await asSystem(handle.db, ORG, (tx) =>
      rawRows(
        tx,
        sql`insert into folio (id, org_id, property_id, booking_id, label, currency)
            select ${folioId}, ${ORG}, property_id, id, 'Main', ${b!.currency} from booking where id = ${b!.id}`,
      ),
    );
    await asSystem(handle.db, ORG, (tx) =>
      rawRows(
        tx,
        sql`insert into folio_line (id, org_id, folio_id, kind, description, date, amount_minor)
            values (${Id.next()}, ${ORG}, ${folioId}, 'extra', 'Late checkout', '2026-05-02', 4500)`,
      ),
    );
    const owing = async () => (await queue()).unpaidFolios.find((f) => f.bookingId === b!.id);
    const collects = (who: "ota" | "property") =>
      asSystem(handle.db, ORG, (tx) =>
        rawRows(tx, sql`update booking set payment_collect = ${who} where id = ${b!.id}`),
      );
    paidByGuest = b!.total + 4500;
    expect(await owing()).toMatchObject({ balanceMinor: paidByGuest, currency: b!.currency });
    // what a channel collects for the nights is not the guest's to pay here
    await collects("ota");
    expect(await owing()).toMatchObject({ balanceMinor: 4500 });
    await collects("property");

    // paying it clears the row; a refund row is negative, so counting it would put it back
    await asSystem(handle.db, ORG, (tx) =>
      rawRows(
        tx,
        sql`insert into payment (id, org_id, folio_id, method, amount_minor, state)
            values (${Id.next()}, ${ORG}, ${folioId}, 'card', ${paidByGuest}, 'captured')`,
      ),
    );
    expect(await owing()).toBeUndefined();
  });

  it("lists an instalment due today and ignores one due later", async () => {
    const [b] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string }>(tx, sql`select id from booking limit 1`),
    );
    const add = (dueOn: string, amount: number) =>
      asSystem(handle.db, ORG, (tx) =>
        rawRows(
          tx,
          sql`insert into payment_schedule (id, org_id, booking_id, rule_id, name, due_on, amount_minor, currency, state)
              values (${Id.next()}, ${ORG}, ${b!.id}, null, 'Balance', ${dueOn}, ${amount}, 'EUR', 'scheduled')`,
        ),
      );
    const today = clock.today("UTC").toString();
    await add(today, 1200);
    await add("2099-01-01", 9900);
    const due = (await queue()).instalmentsDue;
    expect(due.map((d) => d.amountMinor)).toContain(1200);
    expect(due.map((d) => d.amountMinor)).not.toContain(9900);
    expect(due.every((d) => d.dueOn <= today)).toBe(true);
    expect(due.find((d) => d.amountMinor === 1200)?.currency).toBe("EUR");
  });
});

/** Spec 11 §11.5b: the overview reads the same rows, keeps currencies apart and loses no money. */
describe("the financials overview", () => {
  const overview = () =>
    asSystem(handle.db, ORG, (tx) => financialOverview({ crypto, clock }, tx, ORG));

  it("owes what the money queue owes and owes the owners what their statements say", async () => {
    const o = await overview();
    const q = await asSystem(handle.db, ORG, (tx) => moneyQueue({ crypto, clock }, tx, ORG));
    expect(o.balanceDueCount).toBe(q.unpaidFolios.length);
    const owed = q.unpaidFolios.reduce((a, f) => a + f.balanceMinor, 0);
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
    const payment = o.transactions.find((t) => t.kind === "payment");
    expect(payment).toMatchObject({ amountMinor: paidByGuest, method: "card", state: "captured" });
    for (const t of o.transactions.filter((x) => x.kind === "expense" || x.kind === "owner_payout"))
      expect(t.amountMinor).toBeLessThanOrEqual(0);
  });

  it("counts what guests paid online, what is late, what is held and what went back", async () => {
    const stats = () => asSystem(handle.db, ORG, (tx) => guestPaymentStats({ clock }, tx, ORG));
    const now = clock.now().toString();
    const [b] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; folio: string }>(
        tx,
        sql`select b.id, f.id as folio from booking b join folio f on f.booking_id = b.id
            where b.currency = 'EUR' and b.status <> 'cancelled' limit 1`,
      ),
    );
    const pays = (amount: number, state: string, ref: string | null) =>
      asSystem(handle.db, ORG, (tx) =>
        rawRows(
          tx,
          sql`insert into payment (id, org_id, folio_id, method, amount_minor, state, provider_ref, received_at)
              values (${Id.next()}, ${ORG}, ${b!.folio}, 'card', ${amount}, ${state}, ${ref}, ${now})`,
        ),
      );
    const eur = (xs: Array<{ currency: string; minor: number }>) =>
      xs.find((x) => x.currency === "EUR")?.minor ?? 0;
    const before = await stats();
    await pays(3000, "captured", "pi_1");
    // cash at the desk did not come in online
    await pays(500, "captured", null);
    await pays(-1000, "refunded", null);
    await asSystem(handle.db, ORG, (tx) =>
      rawRows(
        tx,
        sql`insert into deposit (id, org_id, booking_id, amount_minor, currency, opens_days_before, return_days_after, state, how, method, provider_ref, held_at)
            values (${Id.next()}, ${ORG}, ${b!.id}, 700, 'EUR', 2, 1, 'held', 'hold', 'card', 'pi_2', ${now})`,
      ),
    );
    const paid = await stats();
    expect(eur(paid.online)).toBe(eur(before.online) + 3000);
    expect(paid.onlineCount).toBe(before.onlineCount + 1);
    expect(eur(paid.refunds)).toBe(eur(before.refunds) + 1000);
    expect(eur(paid.held)).toBe(eur(before.held) + 700);
    // an amount whose day has gone by, of a stay that owes nothing else
    await asSystem(handle.db, ORG, (tx) =>
      rawRows(
        tx,
        sql`insert into payment_schedule (id, org_id, booking_id, name, due_on, amount_minor, currency)
            values (${Id.next()}, ${ORG}, ${b!.id}, 'Balance', (${now}::timestamptz - interval '2 days')::date, 800, 'EUR')`,
      ),
    );
    const late = await stats();
    expect(eur(late.late)).toBe(eur(paid.late) + 800);
    expect(late.lateCount).toBe(paid.lateCount + 1);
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

/** STMT-1: what a booking carries beside its nights reaches the owner's statement, once. */
describe("fees and taxes beside the nights", () => {
  const JUNE = { from: "2026-06-01", to: "2026-07-01" };
  it("reads the channel's cleaning fee and withheld tax, and our own fee from the folio", async () => {
    const stay = (arrivalDate: string, departureDate: string, nights: string[]) => ({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate,
      departureDate,
      days: Object.fromEntries(nights.map((d) => [d, 10_000])),
    });
    const theirs = fake.emitBooking({
      ...stay("2026-06-10", "2026-06-12", ["2026-06-10", "2026-06-11"]),
      otaName: "Booking.com",
      taxes: [
        { name: "Cleaning fee", amount: 5_000, isInclusive: false },
        // a fee that is already inside the price of the nights is not money on top of them
        { name: "Cleaning (included)", amount: 1_000, isInclusive: true },
        { name: "Withholding tax", amount: 401, isInclusive: true, withheldByOta: true },
        // on top of the price and paid by the channel itself: it was never in the owner's money
        { name: "City tax", amount: 900, isInclusive: false, withheldByOta: true },
      ],
    });
    const ours = fake.emitBooking(stay("2026-06-20", "2026-06-21", ["2026-06-20"]));
    await ingest();
    await asSystem(handle.db, ORG, async (tx) => {
      const [b] = await rawRows<{ id: string }>(
        tx,
        sql`select id from booking where channex_booking_id = ${ours.bookingId}`,
      );
      const billing = new DrizzleBillingRepository(tx, ORG);
      await billing.addLine(await billing.ensureFolio(b!.id), {
        kind: "cleaning_fee",
        description: "Cleaning fee",
        date: "2026-06-20",
        amountMinor: 6_000,
      });
    });
    const nights = await repo((r) => r.nightsFor({ ...terms(), id: "x", version: 1 }, JUNE));
    const of = (date: string) => nights.find((n) => n.date === date)!;
    expect(of("2026-06-10")).toMatchObject({ cleaningFeeMinor: 5_000, channel: "booking_com" });
    expect(of("2026-06-11").cleaningFeeMinor).toBe(0);
    expect(of("2026-06-10").withheldTaxMinor + of("2026-06-11").withheldTaxMinor).toBe(401);
    expect(of("2026-06-20")).toMatchObject({ cleaningFeeMinor: 6_000, withheldTaxMinor: 0 });
    // a cancelled stay takes its fees with it
    fake.cancelBooking(theirs.bookingId);
    await ingest();
    const left = await repo((r) => r.nightsFor({ ...terms(), id: "x", version: 1 }, JUNE));
    expect(left.map((n) => n.date)).toEqual(["2026-06-20"]);
  });
});
