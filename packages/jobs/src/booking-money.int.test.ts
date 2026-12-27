import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  directBookingChange,
  FakeClock,
  FakeLockProvider,
  FakePaymentProvider,
  Id,
  LocalDate,
  type BookingRevisionPayload,
  type Crypto,
  type PaymentRule,
  type PricingDefaults,
} from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzlePaymentRuleRepository,
  DrizzlePaymentScheduleRepository,
  DrizzlePricingDefaultsRepository,
  DrizzlePropertyRepository,
  DrizzleTermsRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type ScheduledPayment,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import {
  applyDirectRevision,
  confirmBooking,
  createHold,
  enableDirectChannel,
  guestCancel,
  guestPortal,
  saveHoldGuest,
  type EngineDeps,
} from "./booking-engine.js";
import { addExtra, followMoney, followPayments, stayCost } from "./booking-money.js";
import {
  askForPayment,
  cancelPayment,
  chargeKeptCard,
  collectDuePayments,
  paymentLink,
  paymentPage,
  payScheduled,
  requestPayment,
} from "./payments.js";
import { giveBack } from "./refunds.js";

/**
 * Spec 10 §10.2b and §10.4b: a direct booking carries its fees, extras and taxes on its folio
 * and its payments in a plan, and both follow the stay: dates that move, an extra, cash at the
 * desk, a cancellation. Money is taken once, asked for politely and given back to the card.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-03-02T10:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const payments = new FakePaymentProvider();
const mails: Array<{ to: string; template: string; params: Record<string, string> }> = [];
let mailDown = false;
let deps: EngineDeps & { appUrl: string };
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;
const run = <T>(fn: (tx: Parameters<Parameters<typeof asSystem>[2]>[0]) => Promise<T>) =>
  asSystem(handle.db, ORG, fn);

const rule = (r: Partial<PaymentRule> & Pick<PaymentRule, "amount" | "trigger">): PaymentRule => ({
  id: Id.next(),
  name: "Instalment",
  offsetDays: 0,
  propertyIds: [],
  channels: ["direct"],
  enabled: true,
  position: 0,
  ...r,
});
const deposit = rule({
  name: "Deposit",
  trigger: "confirmation",
  amount: { kind: "percent", percentBps: 3000 },
});
const balance = rule({
  name: "Balance",
  trigger: "before_arrival",
  offsetDays: 14,
  amount: { kind: "remainder" },
  position: 1,
});

const pricing = async (patch: Partial<PricingDefaults>): Promise<void> => {
  await run(async (tx) => {
    const repo = new DrizzlePricingDefaultsRepository(tx);
    await repo.save(propertyId, { ...(await repo.get(propertyId)), ...patch });
  });
};

/** A guest books on the site; nights cost €100. */
async function book(
  arrival: string,
  departure: string,
  opts: { token?: string; pets?: number; email?: string } = {},
): Promise<string> {
  const hold = await run((tx) =>
    createHold(deps, tx, ORG, {
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: arrival,
      departureDate: departure,
      adults: 2,
      children: 0,
      childAges: [],
      pets: opts.pets ?? 0,
      extras: [],
      promoCode: null,
      locale: "en",
    }),
  );
  await run((tx) =>
    saveHoldGuest(
      deps,
      tx,
      ORG,
      hold.holdId,
      {
        name: "Ana",
        surname: "Silva",
        email: opts.email ?? "ana@example.com",
        phone: null,
        language: "en",
        requests: null,
      },
      false,
    ),
  );
  const r = await confirmBooking(
    deps,
    ORG,
    {
      holdId: hold.holdId,
      idempotencyKey: hold.holdId,
      paymentMethodToken: opts.token ?? "tok_visa",
    },
    run,
  );
  if (r.state !== "confirmed") throw new Error(r.state);
  return r.bookingId;
}

/** The stay moves; every night, old or new, costs €100. */
async function move(bookingId: string, from: string, to: string): Promise<void> {
  await run(async (tx) => {
    const [last] = await rawRows<{ normalised: BookingRevisionPayload; n: number }>(
      tx,
      sql`select normalised, (select count(*)::int from booking_revision where booking_id = ${bookingId}) as n
          from booking_revision where booking_id = ${bookingId} order by inserted_at desc limit 1`,
    );
    const nightly: Record<string, number> = {};
    for (let d = LocalDate.parse(from); d.isBefore(LocalDate.parse(to)); d = d.plusDays(1))
      nightly[d.toString()] = 10_000;
    clock.advance({ minutes: 1 });
    await applyDirectRevision(
      deps,
      tx,
      ORG,
      directBookingChange(
        { ...last!.normalised, raw: {} },
        {
          status: "modified",
          arrivalDate: from,
          departureDate: to,
          nightly,
          nowIso: clock.now().toString(),
          sequence: last!.n + 1,
        },
      ),
      "direct_booking",
    );
  });
}

const lines = (bookingId: string) =>
  run(async (tx) =>
    (await new DrizzleBillingRepository(tx, ORG).foliosForBooking(bookingId)).flatMap((f) =>
      f.lines.map((l) => [l.kind, l.amountMinor, l.date]),
    ),
  );
const open = async (bookingId: string): Promise<Array<[string, string, number]>> =>
  (await run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).list(bookingId)))
    .filter((p) => p.state === "scheduled")
    .map((p) => [p.name, p.dueOn, p.amountMinor]);
const schedule = (bookingId: string): Promise<ScheduledPayment[]> =>
  run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).list(bookingId));
const stay = (bookingId: string) =>
  run((tx) => new DrizzleTermsRepository(tx, ORG).stay(bookingId)).then((s) => s!);
const paid = (bookingId: string) => stay(bookingId).then((s) => s.receivedMinor);

beforeAll(async () => {
  handle = await createTestDb();
  deps = {
    db: handle.db,
    clock,
    crypto,
    log,
    mailer: {
      send: async (m) => {
        if (mailDown) throw new Error("mail server is down");
        mails.push(m);
      },
    },
    payments,
    lock: new FakeLockProvider(() => 0.42),
    appUrl: "https://pms.example",
  };
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-money", country: "PT", defaultCurrency: "EUR" }),
  );
  const created = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 400,
          webhookCredentials: async () => ({ token: "tok-money", secretSealed: "s:x" }),
        },
        { title: "Alfama Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  await run(async (tx) => {
    await tx.update(schema.property).set({ state: "live" });
    await tx.execute(sql`update rate_day set values = jsonb_build_object('rate', 10000)`);
    await new DrizzleBookingEngineRepository(tx, ORG, crypto).saveSettings(propertyId, {
      guarantee: { kind: "pay_at_property" },
      taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 200, cityTaxMaxNights: 7 },
    });
    await enableDirectChannel(deps, tx, ORG, propertyId, true);
    const rules = new DrizzlePaymentRuleRepository(tx, ORG);
    for (const r of await rules.listRules()) await rules.deleteRule(r.id);
    await rules.saveRule(deposit);
    await rules.saveRule(balance);
  });
  await pricing({
    discounts: {
      weeklyBps: 1000,
      monthlyBps: null,
      earlyBirdDays: 60,
      earlyBirdBps: null,
      lastMinuteDays: 3,
      lastMinuteBps: null,
    },
    fees: [
      {
        id: "clean",
        kind: "cleaning",
        name: null,
        amountMinor: 6_000,
        per: "stay",
        includedGuests: null,
        minNights: null,
        maxNights: null,
      },
      {
        id: "pet",
        kind: "pet",
        name: null,
        amountMinor: 2_500,
        per: "stay",
        includedGuests: null,
        minNights: null,
        maxNights: null,
      },
    ],
  });
});
afterAll(() => handle.close());
beforeEach(() => {
  mails.length = 0;
  mailDown = false;
  clock.set("2026-03-02T10:00:00Z");
});
/** The other tests' bookings must not fall due when this one moves the clock. */
const alone = () => run((tx) => tx.execute(sql`delete from payment_schedule`));

describe("a direct booking's own charges (BE-9, BE-10, BE-11)", () => {
  let bookingId: string;

  it("puts the fees and the city tax on the folio, and the discount in the nights", async () => {
    // a week with a dog: 7 × €100 less 10 %, €60 cleaning, €25 for the dog, €2 × 2 guests × 7
    bookingId = await book("2026-06-01", "2026-06-08", { pets: 1 });
    expect(await stay(bookingId)).toMatchObject({
      nightsMinor: 63_000,
      otherChargesMinor: 6_000 + 2_500 + 2_800,
    });
    expect(await lines(bookingId)).toEqual([
      ["cleaning_fee", 6_000, "2026-06-01"],
      ["pet_fee", 2_500, "2026-06-01"],
      ["tourist_tax", 2_800, "2026-06-01"],
    ]);
  });

  it("took 30 % of everything and plans the rest for a fortnight before arrival", async () => {
    expect(await paid(bookingId)).toBe(22_290);
    expect(await open(bookingId)).toEqual([["Balance", "2026-05-18", 52_010]]);
    const portal = await run((tx) => guestPortal(deps, tx, ORG, bookingId));
    expect(portal!.folio).toMatchObject({ totalMinor: 74_300, balanceMinor: 52_010 });
    expect(portal!.toPay).toMatchObject([{ dueOn: "2026-05-18", amountMinor: 52_010 }]);
    expect(portal!.cardKept).toBe(true);
  });

  it("moves the charges and the plan with the dates", async () => {
    // nine nights a week later: the tax still stops at seven nights, the fees do not move
    await move(bookingId, "2026-06-08", "2026-06-17");
    expect(await lines(bookingId)).toEqual([
      ["cleaning_fee", 6_000, "2026-06-08"],
      ["pet_fee", 2_500, "2026-06-08"],
      ["tourist_tax", 2_800, "2026-06-08"],
    ]);
    expect(await open(bookingId)).toEqual([["Balance", "2026-05-25", 90_000 + 11_300 - 22_290]]);
    // two nights: less tax, and less still to pay
    await move(bookingId, "2026-06-08", "2026-06-10");
    expect((await lines(bookingId)).at(-1)).toEqual(["tourist_tax", 800, "2026-06-08"]);
    expect(await open(bookingId)).toEqual([["Balance", "2026-05-25", 20_000 + 9_300 - 22_290]]);
  });

  it("prices an extra for the stay and asks for it with the balance", async () => {
    await run((tx) =>
      addExtra(
        deps,
        tx,
        ORG,
        bookingId,
        { id: "b", name: "Breakfast", priceMinor: 900, per: "person" },
        "breakfast-1",
      ),
    );
    expect((await lines(bookingId)).filter(([k]) => k === "extra")).toEqual([
      ["extra", 1_800, "2026-06-08"],
    ]);
    expect((await open(bookingId))[0]![2]).toBe(20_000 + 9_300 + 1_800 - 22_290);
  });

  it("leaves an invoiced line alone and writes the difference beside it", async () => {
    await run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      const folio = await billing.ensureFolio(bookingId);
      await billing.issueInvoice(folio, { year: 2026 });
    });
    await move(bookingId, "2026-06-08", "2026-06-12");
    expect((await lines(bookingId)).filter(([k]) => k === "tourist_tax")).toEqual([
      ["tourist_tax", 800, "2026-06-08"],
      ["tourist_tax", 800, "2026-06-08"],
    ]);
    // doing it again changes nothing
    await run((tx) => followMoney(deps, tx, ORG, bookingId));
    expect((await lines(bookingId)).filter(([k]) => k === "tourist_tax")).toHaveLength(2);
  });

  it("keeps the price it was sold at when the property's fees go up", async () => {
    await pricing({
      fees: [
        {
          id: "clean",
          kind: "cleaning",
          name: null,
          amountMinor: 9_900,
          per: "stay",
          includedGuests: null,
          minNights: null,
          maxNights: null,
        },
      ],
    });
    await run((tx) => followMoney(deps, tx, ORG, bookingId));
    expect((await lines(bookingId)).find(([k]) => k === "cleaning_fee")![1]).toBe(6_000);
    await pricing({ fees: [] });
  });
});

describe("payments after booking (PAY-6, PAY-7, PAY-8)", () => {
  beforeEach(alone);

  it("charges the card the guest left on the day, once, and sends a receipt", async () => {
    const id = await book("2026-07-20", "2026-07-22");
    // 2 × €100 and €8 of tax: €62.40 now, the rest on 6 July
    expect(await paid(id)).toBe(6_240);
    expect(await open(id)).toEqual([["Balance", "2026-07-06", 14_560]]);
    clock.set("2026-07-05T10:00:00Z");
    expect(await collectDuePayments(deps)).toMatchObject({ charged: 0, asked: 0 });
    clock.set("2026-07-06T10:00:00Z");
    mails.length = 0;
    expect(await collectDuePayments(deps)).toMatchObject({ charged: 1, failed: 0 });
    expect(await collectDuePayments(deps)).toMatchObject({ charged: 0 });
    expect(await paid(id)).toBe(20_800);
    expect(await open(id)).toEqual([]);
    expect(mails.map((m) => [m.template, m.params.amount])).toEqual([
      ["payment_received", "€145.60"],
    ]);
  });

  it("tells the guest when the bank refuses the card, and takes the payment on their page", async () => {
    // the card is good today and refused later
    const id = await book("2026-08-20", "2026-08-22", { token: "tok_later" });
    clock.set("2026-08-06T10:00:00Z");
    mails.length = 0;
    expect(await collectDuePayments(deps)).toMatchObject({ charged: 0, failed: 1 });
    const [p] = (await schedule(id)).filter((x) => x.state === "scheduled");
    expect(p).toMatchObject({ attempts: 1, asks: 1, lastError: "card_declined" });
    expect(mails.map((m) => m.template)).toEqual(["payment_declined"]);
    const link = mails[0]!.params.url!;
    expect(link).toMatch(/^https:\/\/pms\.example\/pay\/[0-9a-f]+$/);
    // the same address every time it is asked for
    expect(await run((tx) => paymentLink(deps, tx, ORG, p!.id))).toBe(link);
    const page = await run((tx) => paymentPage(deps, tx, ORG, p!.id));
    expect(page).toMatchObject({ state: "open", amountMinor: 14_560, costMinor: 20_800 });

    const pay = (token: string, key: string) =>
      payScheduled(
        deps,
        ORG,
        p!.id,
        { idempotencyKey: key, paymentMethodToken: token, keepCard: false, returnUrl: link },
        run,
      );
    expect(await pay("tok_decline", "a")).toEqual({ state: "declined", reason: "card_declined" });
    expect(await pay("tok_3ds", "b")).toEqual({
      state: "requires_action",
      nextAction: "3ds:fake",
    });
    // back from the bank: the same payment is finished, and a second click changes nothing
    expect(await pay("", "b")).toEqual({ state: "paid" });
    expect(await pay("tok_visa", "c")).toEqual({ state: "paid" });
    expect(await paid(id)).toBe(20_800);
    expect((await run((tx) => paymentPage(deps, tx, ORG, p!.id)))?.state).toBe("paid");
  });

  it("finds a payment the guest finished without coming back", async () => {
    const id = await book("2026-09-20", "2026-09-22");
    const [p] = (await schedule(id)).filter((x) => x.state === "scheduled");
    const r = await payScheduled(
      deps,
      ORG,
      p!.id,
      { idempotencyKey: "x", paymentMethodToken: "tok_3ds", keepCard: false, returnUrl: "" },
      run,
    );
    expect(r.state).toBe("requires_action");
    expect(await collectDuePayments(deps)).toMatchObject({ found: 0 });
    clock.advance({ minutes: 15 });
    expect(await collectDuePayments(deps)).toMatchObject({ found: 1 });
    expect(await paid(id)).toBe(20_800);
  });

  it("asks for less when the guest pays cash, and for what a person asks by hand", async () => {
    const id = await book("2026-10-10", "2026-10-12");
    await run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      await billing.addPayment(await billing.ensureFolio(id), {
        method: "cash",
        amountMinor: 4_560,
      });
      await followPayments(deps, tx, ORG, id);
    });
    expect(await open(id)).toEqual([["Balance", "2026-09-26", 10_000]]);
    const request = await run((tx) =>
      requestPayment(deps, tx, ORG, {
        bookingId: id,
        currency: "EUR",
        amountMinor: 3_000,
        dueOn: "2026-03-05",
        note: "The late checkout we agreed",
        requestedBy: null,
      }),
    );
    expect(await open(id)).toEqual([
      ["Payment request", "2026-03-05", 3_000],
      ["Balance", "2026-09-26", 7_000],
    ]);
    expect(await askForPayment(deps, ORG, request, run)).toBe("asked");
    expect(mails.at(-1)).toMatchObject({
      template: "payment_due",
      params: { amount: "€30.00", note: "The late checkout we agreed", dueOn: "2026-03-05" },
    });
    const [p] = (await schedule(id)).filter((x) => x.id === request);
    await run((tx) => cancelPayment(deps, tx, ORG, p!));
    expect(await open(id)).toEqual([["Balance", "2026-09-26", 10_000]]);
    // a request can also go straight on the card the guest left
    const other = await run((tx) =>
      requestPayment(deps, tx, ORG, {
        bookingId: id,
        currency: "EUR",
        amountMinor: 1_000,
        dueOn: "2026-03-05",
        note: null,
        requestedBy: null,
      }),
    );
    expect(await chargeKeptCard(deps, ORG, other, run)).toEqual({ ok: true });
    expect(await open(id)).toEqual([["Balance", "2026-09-26", 9_000]]);
  });

  it("writes to a guest twice, in the day, and not at all when they were not to be asked", async () => {
    const id = await book("2026-11-20", "2026-11-22");
    // no card kept: they paid another way
    await run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).forgetCard(id));
    const runs = async (iso: string): Promise<string[]> => {
      clock.set(iso);
      mails.length = 0;
      await collectDuePayments(deps);
      return mails.map((m) => m.template);
    };
    expect(await runs("2026-11-06T05:00:00Z")).toEqual([]);
    expect(await runs("2026-11-06T10:00:00Z")).toEqual(["payment_due"]);
    expect(await runs("2026-11-07T10:00:00Z")).toEqual([]);
    expect(await runs("2026-11-09T11:00:00Z")).toEqual(["payment_reminder"]);
    expect(await runs("2026-11-13T10:00:00Z")).toEqual([]);

    clock.set("2026-03-02T10:00:00Z");
    const quiet = await book("2026-12-20", "2026-12-22");
    await run(async (tx) => {
      const terms = new DrizzleTermsRepository(tx, ORG);
      await terms.save(quiet, { ...(await terms.get(quiet))!, askGuest: false });
      await new DrizzlePaymentScheduleRepository(tx, ORG).forgetCard(quiet);
    });
    expect(await runs("2026-12-06T10:00:00Z")).toEqual([]);
  });
});

describe("cancelling and giving money back (PAY-9)", () => {
  it("takes the charges off, stops the plan and refunds the card what the policy leaves", async () => {
    const id = await book("2027-01-10", "2027-01-12");
    expect(await paid(id)).toBe(6_240);
    const before = payments.refunds.length;
    // free until three days before: everything goes back
    expect(await guestCancel(deps, ORG, id, run)).toEqual({ feeMinor: 0, refundedMinor: 6_240 });
    expect(payments.refunds.slice(before)).toEqual([
      { intentId: expect.any(String), amountMinor: 6_240 },
    ]);
    expect(await lines(id)).toEqual([]);
    expect(await open(id)).toEqual([]);
    const s = await stay(id);
    expect([stayCost(s), s.receivedMinor]).toEqual([0, 0]);
  });

  it("gives back part today and the rest later, never more than was paid", async () => {
    const id = await book("2027-02-10", "2027-02-12");
    const before = payments.refunds.length;
    const back = (amountMinor: number) =>
      giveBack(deps, ORG, { bookingId: id, amountMinor, reason: "noise next door" }, run);
    expect(await back(2_000)).toEqual({ refundedMinor: 2_000, leftMinor: 0 });
    // the balance asks for it again: the stay still costs the same
    expect(await open(id)).toEqual([["Balance", "2027-01-27", 16_560]]);
    expect(await back(2_000)).toEqual({ refundedMinor: 2_000, leftMinor: 0 });
    expect(await back(9_999)).toEqual({ refundedMinor: 2_240, leftMinor: 7_759 });
    expect(payments.refunds.slice(before).map((r) => r.amountMinor)).toEqual([2_000, 2_000, 2_240]);
    expect(await paid(id)).toBe(0);
    const rows = await run((tx) =>
      rawRows<{ of: string | null; amount: number }>(
        tx,
        sql`select p.refund_of as "of", p.amount_minor::int as amount from payment p join folio f on f.id = p.folio_id
            where f.booking_id = ${id} and p.amount_minor < 0 order by p.received_at`,
      ),
    );
    expect(rows.map((r) => r.amount)).toEqual([-2_000, -2_000, -2_240]);
    expect(new Set(rows.map((r) => r.of)).size).toBe(1);
  });

  it("a goodwill lowers the price, so nobody is charged for it again", async () => {
    const id = await book("2027-02-20", "2027-02-22");
    const back = (amountMinor: number) =>
      giveBack(
        deps,
        ORG,
        { bookingId: id, amountMinor, reason: "The heating was off", offThePrice: true },
        run,
      );
    await back(2_000);
    expect(await lines(id)).toContainEqual(["adjustment", -2_000, "2026-03-02"]);
    expect(await open(id)).toEqual([["Balance", "2027-02-06", 14_560]]);
    // money the guest had paid too much goes back without making the stay any cheaper
    await run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      await billing.addPayment(await billing.ensureFolio(id), {
        method: "bank_transfer",
        amountMinor: 15_000,
      });
      await followPayments(deps, tx, ORG, id);
    });
    expect(await back(1_000)).toEqual({ refundedMinor: 1_000, leftMinor: 0 });
    const s = await stay(id);
    expect([stayCost(s), s.receivedMinor]).toEqual([20_800 - 2_000 - 560, 18_240]);
    expect(await open(id)).toEqual([]);
  });

  it("keeps the fee from what was paid when the guest cancels late", async () => {
    const id = await book("2026-03-04", "2026-03-06");
    // booked inside the fortnight: everything was due at once
    expect(await paid(id)).toBe(20_800);
    expect(await guestCancel(deps, ORG, id, run)).toEqual({
      feeMinor: 20_000,
      refundedMinor: 800,
    });
    const s = await stay(id);
    expect([stayCost(s), s.receivedMinor]).toEqual([20_000, 20_000]);
  });
});

describe("a booking is made once and never lost", () => {
  const hold = async (arrival: string, departure: string): Promise<string> => {
    const h = await run((tx) =>
      createHold(deps, tx, ORG, {
        propertyId,
        roomTypeId,
        ratePlanId,
        arrivalDate: arrival,
        departureDate: departure,
        adults: 2,
        children: 0,
        childAges: [],
        extras: [],
        promoCode: null,
        locale: "en",
      }),
    );
    await run((tx) =>
      saveHoldGuest(
        deps,
        tx,
        ORG,
        h.holdId,
        {
          name: "Rui",
          surname: "Costa",
          email: "rui@example.com",
          phone: null,
          language: "en",
          requests: null,
        },
        false,
      ),
    );
    return h.holdId;
  };
  const confirm = (holdId: string) =>
    confirmBooking(
      deps,
      ORG,
      { holdId, idempotencyKey: `click-${holdId}`, paymentMethodToken: "tok_visa" },
      run,
    );

  it("two clicks at the same moment make one booking and one payment", async () => {
    const id = await hold("2027-03-01", "2027-03-03");
    const [a, b] = await Promise.all([confirm(id), confirm(id)]);
    expect([a.state, b.state]).toEqual(["confirmed", "confirmed"]);
    const ids = [a, b].map((r) => (r.state === "confirmed" ? r.bookingId : ""));
    expect(new Set(ids).size).toBe(1);
    expect(await paid(ids[0]!)).toBe(6_240);
  });

  it("a mail server that is down does not undo a paid booking", async () => {
    const id = await hold("2027-03-10", "2027-03-12");
    mailDown = true;
    const r = await confirm(id);
    expect(r.state).toBe("confirmed");
    expect(await paid(r.state === "confirmed" ? r.bookingId : "")).toBe(6_240);
  });

  it("charges the price the guest saw, even when the calendar changes under them", async () => {
    const id = await hold("2027-03-20", "2027-03-22");
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = '{"rate": 15000}'::jsonb where date >= '2027-03-20' and date < '2027-03-22'`,
      ),
    );
    const r = await confirm(id);
    expect((await stay(r.state === "confirmed" ? r.bookingId : "")).nightsMinor).toBe(20_000);
  });
});

describe("a channel's booking that is paid here", () => {
  beforeEach(alone);

  it("has its instalments listed, and nobody writes to the guest about them", async () => {
    await run((tx) =>
      new DrizzlePaymentRuleRepository(tx, ORG).saveRule(
        rule({
          name: "On arrival",
          trigger: "before_arrival",
          amount: { kind: "remainder" },
          channels: ["BookingCom"],
        }),
      ),
    );
    // a direct booking turned into Booking.com's, as the feed would have written it
    const id = await book("2027-03-28", "2027-03-30");
    await run(async (tx) => {
      await tx.execute(sql`delete from booking_terms where booking_id = ${id}`);
      await tx.execute(sql`delete from payment_instrument where booking_id = ${id}`);
      await tx.execute(
        sql`delete from payment where folio_id in (select id from folio where booking_id = ${id})`,
      );
      await tx.execute(
        sql`update booking set ota_name = 'BookingCom', payment_collect = 'property' where id = ${id}`,
      );
      await followPayments(deps, tx, ORG, id);
    });
    expect(await open(id)).toEqual([["On arrival", "2027-03-28", 20_800]]);
    clock.set("2027-03-28T10:00:00Z");
    mails.length = 0;
    await collectDuePayments(deps);
    expect(mails).toEqual([]);
    await run(async (tx) => {
      await tx.execute(sql`update booking set payment_collect = 'ota' where id = ${id}`);
      await tx.execute(
        sql`delete from folio_line where folio_id in (select id from folio where booking_id = ${id})`,
      );
      await followPayments(deps, tx, ORG, id);
    });
    // the channel has the money: nothing is asked for here
    expect(await open(id)).toEqual([]);
  });
});
