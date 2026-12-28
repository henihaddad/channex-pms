import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  byCharacter,
  createProperty,
  FakeClock,
  FakePayoutProvider,
  Id,
  ingestProperty,
  type AgreementTerms,
  type Crypto,
  type Mailer,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleMessagingRepository,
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
import {
  approveStatements,
  autoSendStatements,
  carryOutLatePayouts,
  executePayout,
  generateDueStatements,
  generateStatement,
  initiatePayout,
  pollPayouts,
  sendStatement,
  sendStatements,
  takeBackStatementLine,
  writeStatementLine,
} from "./owners.js";
import { deliverOutbound } from "./messaging.js";
import { moneyQueue } from "./financials.js";
import { financialOverview, paymentRuleStats } from "./financial-overview.js";
import { movementPage, movementsCsv, type MovementPage } from "./money-movements.js";
import { paperFormat } from "./statement-document.js";
import { textPdf } from "./statement-pdf.js";
import { runSystemJob, type WorkerDeps, type WorkerWiring } from "./worker/runtime.js";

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
type Mail = Parameters<Mailer["send"]>[0];
const mails: Mail[] = [];
const deps = {
  clock,
  crypto,
  log,
  payouts,
  mailer: {
    send: async (m: Mail) => {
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
        rebillable: true,
        rebillReason: null,
        submittedBy: FINANCE,
      }),
    );
    // the paper itself is kept, beside its own home only, and a better one takes its place
    const paper = (text: string) => ({
      name: "boiler.pdf",
      type: "application/pdf",
      bytes: new TextEncoder().encode(text),
    });
    expect(
      await repo((r) => r.keepReceipt(expenseId, Id.next(), paper("%PDF-1.4 no"), FINANCE)),
    ).toBe(false);
    expect((await repo((r) => r.listExpenses({ id: expenseId })))[0]?.receipt).toBeNull();
    for (const text of ["%PDF-1.4 page 1", "%PDF-1.4 every page"])
      expect(await repo((r) => r.keepReceipt(expenseId, propertyId, paper(text), FINANCE))).toBe(
        true,
      );
    const kept = await repo((r) => r.receipt(expenseId));
    expect(kept).toMatchObject({ name: "boiler.pdf", type: "application/pdf" });
    expect(new TextDecoder().decode(kept!.bytes)).toBe("%PDF-1.4 every page");
    expect((await repo((r) => r.listExpenses({ id: expenseId })))[0]?.receipt).toBe("kept");
    expect([...(await repo((r) => r.withReceipt([Id.next(), expenseId])))]).toEqual([expenseId]);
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
    expect(st.lines.find((l) => l.kind === "expense")?.basis.receipt).toBe(true);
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
    // the paper travels with the mail, and it is the one that stands in the portal
    const mail = mails.find((m) => m.template === "owner_statement")!;
    expect(mail.params.attachment).toBe(frozen.pdfRef);
    expect(mail.params).toMatchObject({
      attachmentName: "statement-2026-04.pdf",
      netDue: paperFormat("pt", "EUR").money(Number(frozen.totals.netDue)),
    });
    expect(mail.params).not.toHaveProperty("carried");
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
    // and what comes in for April only now: a stay somebody forgot to write down, a bill from the plumber
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      otaName: "Direct",
      arrivalDate: "2026-04-05",
      departureDate: "2026-04-06",
      days: { "2026-04-05": 10_000 },
    });
    const bill = await repo((r) =>
      r.createExpense({
        propertyId,
        unitId: null,
        date: "2026-04-22",
        category: "maintenance",
        vendor: "Canalizador Silva",
        description: "Tap",
        amountMinor: 4_000,
        currency: "EUR",
        rebillable: true,
        rebillReason: null,
        submittedBy: FINANCE,
      }),
    );
    await repo((r) => r.approveExpense(bill, FINANCE2, true));
    clock.set("2026-06-02T09:00:00Z");
    await ingest();
    const may = await generateStatement({ db: handle.db, ...deps }, ORG, agreementKey, MAY);
    const st = (await repo((r) => r.statement(may!.id)))!;
    const adj = st.lines
      .filter((l) => l.kind === "adjustment")
      .sort((a, b) => a.amountMinor - b.amountMinor);
    // 300.00 less 45.00 for the channel and 51.00 for the manager: what the owner had been paid for it
    expect(adj.map((l) => [l.basis.why, l.amountMinor])).toEqual([
      ["gone", -20_400],
      ["added", 8_000],
    ]);
    expect(adj.map((l) => l.basis.period)).toEqual(["2026-04-01", "2026-04-01"]);
    expect(st.lines.filter((l) => l.expenseId).map((l) => [l.date, l.amountMinor])).toEqual([
      ["2026-04-22", -4_000],
      ["2026-04-22", -400],
    ]);
    expect(st.totals.netDue).toBe(-20_400 + 8_000 - 4_400);
    // the owner owes this month: nothing is paid out, and the next statement opens with it
    expect(st.totals).toMatchObject({ payable: 0, carriedForward: st.totals.netDue });
    const june = { from: "2026-06-01", to: "2026-07-01" };
    const next = await generateStatement({ db: handle.db, ...deps }, ORG, agreementKey, june);
    const opened = (await repo((r) => r.statement(next!.id)))!;
    expect(opened.lines.map((l) => [l.kind, l.amountMinor])).toEqual([
      ["balance_forward", st.totals.netDue],
    ]);
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(sql`update owner_statement set state = 'void' where id = ${next!.id}`),
    );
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

  it("takes lines written by hand: on a draft at once, for a statement that went out on the next one (STMT-10)", async () => {
    const d = { db: handle.db, ...deps };
    const [may, april] = await repo((r) => r.statements({ agreementKey }));
    expect([may!.state, april!.state]).toEqual(["draft", "sent"]);
    const before = Number(may!.totals.netDue);
    const by = FINANCE;
    const onMay = async () => (await repo((r) => r.statement(may!.id)))!;
    const byHand = async () =>
      (await onMay()).lines.filter((l) => l.kind === "adjustment" && l.basis.kind === "manual");

    const window = { text: "Window repaired by the owner", amountMinor: 4_500, by };
    expect(await writeStatementLine(d, ORG, { ...window, statementId: may!.id })).toBe("written");
    const key = { text: "Key lost in April", amountMinor: -2_000, by };
    expect(await writeStatementLine(d, ORG, { ...key, statementId: april!.id })).toBe("next");
    expect(
      (await byHand()).map((l) => [l.description, l.amountMinor, l.basis.originStatementId]),
    ).toEqual([
      [window.text, 4_500, null],
      [key.text, -2_000, april!.id],
    ]);
    expect((await onMay()).totals.netDue).toBe(before + 2_500);
    // April itself is as it was sent
    expect((await repo((r) => r.statement(april!.id)))!.totals).toEqual(april!.totals);

    // approved, it neither takes a line nor gives one back until it is a draft again
    const written = (await byHand()).map((l) => l.adjustmentId!);
    await repo((r) => r.approve(may!.id, FINANCE));
    expect(await writeStatementLine(d, ORG, { ...window, statementId: may!.id })).toBe("approved");
    expect(await takeBackStatementLine(d, ORG, written[0]!)).toBe(false);
    await repo((r) => r.reopen(may!.id));
    await expect(repo((r) => r.reopen(april!.id))).rejects.toThrow(/approved/);
    for (const id of written) expect(await takeBackStatementLine(d, ORG, id)).toBe(true);
    expect(await byHand()).toEqual([]);
    expect((await onMay()).totals.netDue).toBe(before);
    expect(await writeStatementLine(d, ORG, { ...window, statementId: Id.next() })).toBe(
      "not_found",
    );
  });

  it("brings the manager's answer to an owner who questions a statement (PORT-2)", async () => {
    const april = (await repo((r) => r.statements({ agreementKey }))).at(-1)!;
    const at = clock.now().toString();
    const threadId = await asSystem(handle.db, ORG, async (tx) => {
      const inbox = new DrizzleMessagingRepository(tx, ORG, crypto);
      const { threadId: id } = await inbox.upsertFromProvider(
        propertyId,
        {
          id: `dispute:${april.id}`,
          provider: "owner",
          guestName: "Rui Owner",
          kind: "inquiry",
          state: "open",
          updatedAt: at,
          messages: [
            {
              id: "q1",
              direction: "inbound",
              authorType: "guest",
              body: "The boiler was under warranty.",
              sentAt: at,
            },
          ],
        },
        at,
      );
      await new DrizzleOwnerRepository(tx, ORG, crypto).setDispute(april.id, "open", id);
      await inbox.queueGuestMessage(id, {
        authorType: "staff",
        authorId: FINANCE,
        body: "You are right, it comes off the next one.",
        sentAt: at,
      });
      return id;
    });
    const told = await deliverOutbound(
      { db: handle.db, ...deps, provider: fake, appUrl: "https://pms.example" },
      ORG,
    );
    expect(told).toMatchObject({ sent: 1, failed: 0 });
    expect(mails.at(-1)).toMatchObject({
      to: "rui@example.com",
      template: "owner_message",
      locale: "pt",
      params: {
        period: "2026-04",
        property: "Douro Flat",
        body: "You are right, it comes off the next one.",
        portalUrl: `https://pms.example/owner/statements/${april.id}`,
      },
    });
    await repo((r) => r.setDispute(april.id, "resolved", threadId));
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

  describe("a payout somebody asked for", () => {
    // the statement they lean on is paid for: the tests below must not see it as an open question
    afterAll(() =>
      asSystem(handle.db, ORG, (tx) =>
        tx.execute(
          sql`update owner_payout set state = 'paid' where org_id = ${ORG} and reference = 'wire 7'`,
        ),
      ),
    );

    /** One more payout on a statement, as the console stores it, asked for `days` ago. */
    const ask = async (method: "manual" | "fake", days = 0): Promise<string> => {
      const id = Id.next();
      await asSystem(handle.db, ORG, (tx) =>
        tx.execute(sql`insert into owner_payout (id, org_id, statement_id, owner_id, amount_minor, currency, method, reference, state, created_at, updated_at)
          select ${id}, org_id, id, owner_id, 12300, 'EUR', ${method}, 'wire 7', 'pending', now() - make_interval(days => ${days}), now() - make_interval(days => ${days})
          from owner_statement where org_id = ${ORG} order by period_from limit 1`),
      );
      return id;
    };
    const row = async (id: string) => (await repo((r) => r.payouts({}))).find((p) => p.id === id)!;
    const run = () => ({ db: handle.db, ...deps });
    /** The event the console writes, through the worker's own table of jobs. */
    const viaWorker = (payoutId: string) =>
      runSystemJob(
        { db: handle.db, log, clock } as unknown as WorkerWiring,
        { owner: run() } as unknown as WorkerDeps,
        "payout.execute",
        { type: "payout.execute", orgId: ORG, payload: { payoutId } },
        { id: "t", delay: async () => undefined },
        async () => undefined,
      );

    it("is carried out by the worker, once", async () => {
      const id = await ask("fake");
      const before = payouts.transfers.size;
      await viaWorker(id);
      expect((await row(id)).state).toBe("in_transit");
      await viaWorker(id); // the same event again
      expect(payouts.transfers.size).toBe(before + 1);
      payouts.settle();
      await pollPayouts(run(), ORG);
    });

    it("is found by the sweep when its event was lost", async () => {
      const id = await ask("fake");
      expect(await carryOutLatePayouts(run(), ORG)).toBe(0); // its event may still be on the way
      await asSystem(handle.db, ORG, (tx) =>
        tx.execute(
          sql`update owner_payout set updated_at = now() - interval '30 minutes' where id = ${id}`,
        ),
      );
      expect(await carryOutLatePayouts(run(), ORG)).toBe(1);
      expect((await row(id)).state).toBe("in_transit");
      payouts.settle();
      await pollPayouts(run(), ORG);
    });

    it("sends no money that was asked for days ago, and tells finance", async () => {
      const id = await ask("fake", 40);
      const before = payouts.transfers.size;
      expect(await carryOutLatePayouts(run(), ORG)).toBe(1);
      expect(payouts.transfers.size).toBe(before);
      expect(await row(id)).toMatchObject({ state: "failed" });
      const [notice] = await asSystem(handle.db, ORG, (tx) =>
        rawRows<{ payload: { params: Record<string, string> } }>(
          tx,
          sql`select payload from outbox_event where dedupe_key = ${`notify:payout_failed:${id}`}`,
        ),
      );
      expect(notice!.payload.params).toMatchObject({ amount: "123.00 EUR" });
      expect(notice!.payload.params.detail_fr).toMatch(/pas parti à temps/);
    });

    it("was paid on the day somebody recorded the transfer", async () => {
      const id = await ask("manual", 40);
      const asked = (await row(id)).updatedAt;
      expect(await carryOutLatePayouts(run(), ORG)).toBe(1);
      expect(await row(id)).toMatchObject({ state: "paid", paidAt: asked, providerRef: "wire 7" });
    });
  });

  it("RBAC-9 / OWN-3: another owner sees no statement of theirs", async () => {
    const mine = await repo((r) => r.statements({ ownerId }));
    const theirs = await repo((r) => r.statements({ ownerId: otherOwnerId }));
    expect(mine.length).toBeGreaterThan(0);
    expect(theirs).toHaveLength(0);
  });
});

/** Spec 11 §11.6: the money queue reads the same rows these tests just created. */
describe("what money needs from a person today", () => {
  const queue = () => asSystem(handle.db, ORG, (tx) => moneyQueue({ crypto, clock }, tx, ORG));

  it("lists every statement by the state it is actually in, with the statement's own net", async () => {
    const q = await queue();
    const all = await repo((r) => r.statements({}));
    const byState = (state: string) => all.filter((s) => s.state === state);
    expect(q.statementsToApprove.map((s) => s.id).sort(byCharacter)).toEqual(
      byState("draft")
        .map((s) => s.id)
        .sort(byCharacter),
    );
    expect(q.statementsToSend.map((s) => s.id).sort(byCharacter)).toEqual(
      byState("approved")
        .map((s) => s.id)
        .sort(byCharacter),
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

  it("finds a guest who still owes something, and drops them once it is paid", async () => {
    const [b] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; currency: string; total: number }>(
        tx,
        sql`select id, currency, total_amount_minor as total from booking where status <> 'cancelled' limit 1`,
      ),
    );
    // the nights are owed from the booking on, not from the night that posts them to the bill
    expect((await queue()).unpaidFolios.find((f) => f.bookingId === b!.id)?.balanceMinor).toBe(
      Number(b!.total),
    );
    // paid to the channel: here only what is charged on top can be owed
    await asSystem(handle.db, ORG, (tx) =>
      rawRows(tx, sql`update booking set payment_collect = 'ota' where id = ${b!.id}`),
    );
    expect((await queue()).unpaidFolios.find((f) => f.bookingId === b!.id)).toBeUndefined();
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
    const owing = (await queue()).unpaidFolios.find((f) => f.bookingId === b!.id);
    expect(owing).toMatchObject({ balanceMinor: 4500, currency: b!.currency });

    // paying it clears the row; a refund row is negative, so counting it would put it back
    await asSystem(handle.db, ORG, (tx) =>
      rawRows(
        tx,
        sql`insert into payment (id, org_id, folio_id, method, amount_minor, state)
            values (${Id.next()}, ${ORG}, ${folioId}, 'card', 4500, 'captured')`,
      ),
    );
    expect((await queue()).unpaidFolios.find((f) => f.bookingId === b!.id)).toBeUndefined();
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
    expect(payment).toMatchObject({ amountMinor: 4500, method: "card", state: "captured" });
    for (const t of o.transactions.filter((x) => x.kind === "expense" || x.kind === "owner_payout"))
      expect(t.amountMinor).toBeLessThanOrEqual(0);
  });

  it("adds up a month, a home or a kind of money, and turns the pages without losing a row", async () => {
    const page = (f: Parameters<typeof movementPage>[2] = {}) =>
      asSystem(handle.db, ORG, (tx) => movementPage({ crypto }, tx, f));
    const all = await page();
    expect(all.count).toBe(all.rows.length);
    expect(all.next).toBeNull();
    const [folio] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; property: string; booking: string }>(
        tx,
        sql`select id, property_id as property, booking_id as booking from folio where currency = 'EUR' limit 1`,
      ),
    );
    // one instant for all of them, as an import writes it: the id decides what comes next
    await asSystem(handle.db, ORG, (tx) =>
      tx.insert(schema.payment).values(
        Array.from({ length: 120 }, (_, i) => ({
          id: Id.next(),
          orgId: ORG,
          folioId: folio!.id,
          method: "cash",
          amountMinor: i === 0 ? -500 : 100,
          state: i === 0 ? "refunded" : i === 1 ? "held" : "captured",
          receivedAt: "2025-03-31T10:00:00.123456Z",
        })),
      ),
    );
    const march = { month: "2025-03" };
    const seen: string[] = [];
    let after: string | null = null;
    let pages = 0;
    do {
      const p: MovementPage = await page({ ...march, after });
      expect(p.count).toBe(120);
      // what is only held has not come in, and what went back is no income below zero
      expect(p.totals).toEqual([{ currency: "EUR", inMinor: 11_800, outMinor: 500 }]);
      seen.push(...p.rows.map((r) => r.id));
      after = p.next;
      pages++;
    } while (after !== null);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(120);

    expect((await page({ ...march, kind: "refund" })).rows).toMatchObject([
      { kind: "refund", amountMinor: -500, bookingId: folio!.booking },
    ]);
    expect((await page({ ...march, propertyId: folio!.property })).count).toBe(120);
    expect((await page({ ...march, propertyId: Id.next() })).count).toBe(0);
    expect((await page({ month: "2025-04" })).count).toBe(0);
    // a place that nobody could have come from is the beginning
    expect((await page({ ...march, after: "nonsense" })).rows).toHaveLength(50);

    const file = await asSystem(handle.db, ORG, (tx) =>
      movementsCsv({ crypto }, tx, { ...march, kind: "refund" }),
    );
    const [head, line, ...rest] = file.split("\n");
    expect(head).toBe("date,type,method,party,guest,property,reference,amount,currency,state");
    expect(line).toContain('"2025-03-31","refund","cash"');
    expect(line).toContain('"-5.00","EUR","refunded"');
    expect(rest).toEqual([]);
  });

  it("counts what the rules collected, what failed and what is retrying", async () => {
    const [b] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string }>(tx, sql`select id from booking limit 1`),
    );
    const add = (state: string, attempts: number, amount: number) =>
      asSystem(handle.db, ORG, (tx) =>
        rawRows(
          tx,
          sql`insert into payment_schedule (id, org_id, booking_id, rule_id, name, due_on, amount_minor, currency, state, attempts, settled_at)
              values (${Id.next()}, ${ORG}, ${b!.id}, null, ${`Deposit ${state}`}, ${clock.today("UTC").toString()}, ${amount}, 'EUR', ${state}, ${attempts},
                      ${state === "paid" ? clock.now().toString() : null})`,
        ),
      );
    const before = await asSystem(handle.db, ORG, (tx) => paymentRuleStats({ clock }, tx));
    await add("paid", 1, 3000);
    await add("failed", 1, 700);
    await add("scheduled", 2, 800);
    const after = await asSystem(handle.db, ORG, (tx) => paymentRuleStats({ clock }, tx));
    expect(after.collectedCount).toBe(before.collectedCount + 1);
    const eur = (xs: Array<{ currency: string; minor: number }>) =>
      xs.find((x) => x.currency === "EUR")?.minor ?? 0;
    expect(eur(after.collected30d)).toBe(eur(before.collected30d) + 3000);
    expect(after.failed).toBe(before.failed + 1);
    expect(after.retrying).toBe(before.retrying + 1);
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

  it("approves the drafts nothing is odd about, and one refused mail holds nobody else back", async () => {
    // two more homes of two owners, a statement each
    const homes = [
      { owner: "Vera", email: "vera@example.com", rate: 1000 },
      { owner: "Nils", email: "refused@example.com", rate: 1500 },
    ];
    const drafts: string[] = [];
    for (const o of homes) {
      const created = await asSystem(handle.db, ORG, (tx) =>
        createProperty(
          {
            repo: new DrizzlePropertyRepository(tx, ORG),
            clock,
            orgId: ORG,
            horizonDays: 30,
            webhookCredentials: async () => ({ token: Id.next(), secretSealed: "s:x" }),
          },
          {
            title: `${o.owner}'s`,
            kind: "single_unit",
            currency: "EUR",
            timezone: "Europe/Lisbon",
          },
        ),
      );
      if (!created.ok) throw created.error;
      const { id } = await repo((r) =>
        r.createOwner({
          type: "individual",
          name: o.owner,
          email: o.email,
          phone: null,
          address: {},
          taxId: null,
          locale: "en",
          notes: null,
        }),
      );
      const { agreementKey: key } = await repo((r) =>
        r.saveAgreement(
          terms({
            ownerId: id,
            propertyId: created.value.property.id,
            model: { kind: "commission_pct", rateBps: o.rate },
          }),
        ),
      );
      const st = await generateStatement({ db: handle.db, ...deps }, ORG, key, APRIL);
      drafts.push(st!.id);
    }
    const flagged = drafts[0]!;
    const all = { db: handle.db, ...deps };
    const state = async (id: string) => (await repo((r) => r.statement(id)))!.state;
    const approve = () =>
      asSystem(handle.db, ORG, (tx) => approveStatements(all, tx, ORG, drafts, FINANCE));

    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(
        sql`update owner_statement set anomalies = '["the net due dropped by half"]' where id = ${flagged}`,
      ),
    );
    expect(await approve()).toBe(1);
    expect(await state(flagged)).toBe("draft");
    // somebody has read it
    await repo((r) => r.approve(flagged, FINANCE));

    mails.length = 0;
    const mailer: Mailer = {
      send: async (m) => {
        if (m.to === "refused@example.com") throw new Error("no such address");
        await deps.mailer.send(m);
      },
    };
    const send = (ids: string[]) =>
      asSystem(handle.db, ORG, (tx) =>
        sendStatements({ ...all, mailer }, ORG, ids, (fn) => tx.transaction(fn)),
      );
    expect(await send([drafts[1]!, flagged])).toEqual({ sent: 1, failed: 1 });
    expect(mails.map((m) => m.to)).toEqual(["vera@example.com"]);
    expect([await state(drafts[1]!), await state(flagged)]).toEqual(["approved", "sent"]);
  });

  it("runs the sweep inside the caller's transaction, as the Owners page does", async () => {
    const r = await asSystem(handle.db, ORG, (tx) =>
      generateDueStatements({ db: handle.db, ...deps }, ORG, (fn) => fn(tx)),
    );
    expect(r).toEqual({ generated: expect.any(Number), refreshed: expect.any(Number) });
  });
});
