import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  agreeStayChange,
  createProperty,
  directBookingChange,
  FakeClock,
  FakePaymentProvider,
  followPlan,
  Id,
  LocalDate,
  NO_CONTACT,
  priceStayChange,
  UnconfiguredPaymentProvider,
  writeMail,
  type CancellationPolicy,
  type Crypto,
  type DomainEvent,
  type Mailer,
  type PaymentPlan,
  type PlanPart,
  type PricingDefaults,
} from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  drainOutbox,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleBookingRepository,
  DrizzleLetterheadRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePaymentScheduleRepository,
  DrizzlePricingDefaultsRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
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
import { answersFor } from "./answers.js";
import {
  applyDirectRevision,
  cancelFeeNow,
  cancelStay,
  createHold,
  enableDirectChannel,
  guestCancel,
  guestMessage,
  guestPortal,
  saveHoldGuest,
  type EngineDeps,
} from "./booking-engine.js";
import { addExtra, followMoney, followPayments, moneyByHand, stayCost } from "./booking-money.js";
import { confirmBooking, expireHolds } from "./checkout.js";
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
import { sweepPayments } from "./payments-sweep.js";
import { markNoShow, noShowCost, undoNoShow } from "./no-show.js";
import { giveBack, refundAsked } from "./refunds.js";
import { sendConfirmation } from "./guest-mail.js";
import { rememberDiscount, stayChangeBasis } from "./stay-change.js";
import {
  bookStaffStay,
  priceStaffStay,
  type StaffBooking,
  type StaffStay,
} from "./staff-booking.js";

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
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const payments = new FakePaymentProvider();
const mails: Array<Parameters<Mailer["send"]>[0]> = [];
let mailDown = false;
let deps: EngineDeps & { appUrl: string };
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;
const run = <T>(fn: (tx: Parameters<Parameters<typeof asSystem>[2]>[0]) => Promise<T>) =>
  asSystem(handle.db, ORG, fn);

const plan = (p: Partial<PaymentPlan> & Pick<PaymentPlan, "parts">): PaymentPlan => ({
  id: Id.next(),
  name: "House plan",
  keepCard: true,
  deposit: null,
  currency: null,
  propertyIds: [],
  channels: ["direct"],
  enabled: true,
  position: 0,
  ...p,
});
const deposit: PlanPart = {
  id: Id.next(),
  trigger: "confirmation",
  offsetDays: 0,
  amount: { kind: "percent", percentBps: 3000 },
};
const balance: PlanPart = {
  id: Id.next(),
  trigger: "before_arrival",
  offsetDays: 14,
  amount: { kind: "remainder" },
};
/** Which payment of the house plan it is; any other carries the name of its own plan. */
const called = (i: { ruleId: string | null; name: string }): string =>
  i.ruleId === deposit.id ? "Deposit" : i.ruleId === balance.id ? "Balance" : i.name;

/** What was asked for since the last look, as the queue would deliver it. */
const events = async (type: string): Promise<DomainEvent[]> => {
  const out: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void out.push(e) }, 1_000),
  );
  return out.filter((e) => e.type === type);
};
const refundEvents = () => events("payment.refund");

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
      paymentMethodToken: opts.token ?? "tok_visa",
    },
    run,
  );
  if (r.state !== "confirmed") throw new Error(r.state);
  return r.bookingId;
}

/** The stay moves; every night, old or new, costs €100 unless told otherwise. */
async function move(
  bookingId: string,
  from: string,
  to: string,
  agreed?: Record<string, number>,
): Promise<void> {
  await run(async (tx) => {
    const last = await new DrizzleBookingRepository(tx, ORG, crypto).lastRevision(bookingId);
    const nightly: Record<string, number> = {};
    for (let d = LocalDate.parse(from); d.isBefore(LocalDate.parse(to)); d = d.plusDays(1))
      nightly[d.toString()] = agreed?.[d.toString()] ?? 10_000;
    clock.advance({ minutes: 1 });
    await applyDirectRevision(
      deps,
      tx,
      ORG,
      directBookingChange(last!.revision, {
        status: "modified",
        arrivalDate: from,
        departureDate: to,
        nightly,
        nowIso: clock.now().toString(),
        sequence: last!.count + 1,
      }),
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
    .map((p) => [called(p), p.dueOn, p.amountMinor]);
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
    await new DrizzlePaymentPlanRepository(tx, ORG).save(plan({ parts: [deposit, balance] }));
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
const alone = () =>
  run(async (tx) => {
    await tx.execute(sql`delete from payment_attempt`);
    await tx.execute(sql`delete from payment_schedule`);
  });

describe("a direct booking's own charges (BE-12, BE-13, BE-14)", () => {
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

/** The collecting job at this moment: what it did, and the letters it sent. */
async function collectAt(iso: string) {
  clock.set(iso);
  mails.length = 0;
  const did = await collectDuePayments(deps);
  return { did, letters: mails.map((m) => m.template) };
}

describe("payments after booking (PAY-6, PAY-7, PAY-8)", () => {
  beforeEach(alone);

  it("charges the card the guest left on the day, once, and sends a receipt", async () => {
    const id = await book("2026-07-20", "2026-07-22");
    // 2 × €100 and €8 of tax: €62.40 now, the rest on 6 July
    expect(await paid(id)).toBe(6_240);
    expect(await open(id)).toEqual([["Balance", "2026-07-06", 14_560]]);
    expect((await collectAt("2026-07-05T10:00:00Z")).did).toMatchObject({ charged: 0, asked: 0 });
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

  it("tells the guest three days before their card is charged, and once more when that changes", async () => {
    const id = await book("2026-06-20", "2026-06-22");
    expect((await collectAt("2026-06-02T10:00:00Z")).letters).toEqual([]);
    // five in the morning in Lisbon: a letter can wait
    expect((await collectAt("2026-06-03T04:00:00Z")).letters).toEqual([]);
    expect(await collectAt("2026-06-03T10:00:00Z")).toMatchObject({
      did: { told: 1, charged: 0, asked: 0 },
      letters: ["payment_soon"],
    });
    expect(mails[0]!.params).toMatchObject({ amount: "€145.60", dueOn: "2026-06-06" });
    expect(mails[0]!.params.url).toMatch(/^https:\/\/pms\.example\/pay\/[0-9a-f]+$/);
    expect((await collectAt("2026-06-04T10:00:00Z")).letters).toEqual([]);

    // a night more, so the card is charged for more than they were told
    await move(id, "2026-06-20", "2026-06-23");
    expect((await collectAt("2026-06-05T10:00:00Z")).letters).toEqual(["payment_soon"]);
    const [, , due] = (await open(id))[0]!;
    expect(due).toBeGreaterThan(14_560);
    expect(mails[0]!.params.amount).toBe(`€${(due / 100).toFixed(2)}`);
    expect((await collectAt("2026-06-06T10:00:00Z")).letters).toEqual(["payment_received"]);
    expect(await open(id)).toEqual([]);
  });

  it("says nothing about a charge the guest read of when they booked", async () => {
    // booked two days before the rest is due: the confirmation has just said so
    clock.set("2026-06-09T10:00:00Z");
    const id = await book("2026-06-25", "2026-06-27");
    expect(await open(id)).toEqual([["Balance", "2026-06-11", 14_560]]);
    expect((await collectAt("2026-06-10T10:00:00Z")).letters).toEqual([]);
    expect((await collectAt("2026-06-11T10:00:00Z")).letters).toEqual(["payment_received"]);
  });

  it("tries a refused card six times in two weeks, writes three times, and then it is the host's turn", async () => {
    const id = await book("2026-08-08", "2026-08-10", { token: "tok_later" });
    const log: Array<[string, number, string[]]> = [];
    for (let d = LocalDate.parse("2026-07-25"); d.isBefore(LocalDate.parse("2026-08-20"));) {
      const day = d.toString();
      const { did, letters } = await collectAt(`${day}T10:00:00Z`);
      if (did.failed + letters.length > 0) log.push([day, did.failed, letters]);
      d = d.plusDays(1);
    }
    expect(log).toEqual([
      ["2026-07-25", 1, ["payment_declined"]],
      ["2026-07-26", 1, []],
      ["2026-07-28", 1, ["payment_declined"]],
      ["2026-07-31", 1, []],
      // the letter says that the card was refused again, which they do not know yet
      ["2026-08-01", 0, ["payment_declined"]],
      ["2026-08-04", 1, []],
      ["2026-08-09", 1, []],
    ]);
    expect((await schedule(id)).find((p) => p.state === "scheduled")).toMatchObject({
      attempts: 6,
      asks: 3,
    });
  });

  it("does not write while the guest is paying, and once more when they gave up", async () => {
    const id = await book("2026-09-10", "2026-09-12");
    await run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).forgetCard(id));
    const [p] = (await schedule(id)).filter((x) => x.state === "scheduled");
    clock.set("2026-08-27T09:50:00Z");
    const begun = await payScheduled(
      deps,
      ORG,
      p!.id,
      { paymentMethodToken: "tok_3ds", keepCard: false, returnUrl: "" },
      run,
    );
    expect(begun.state).toBe("requires_action");
    expect((await collectAt("2026-08-27T10:00:00Z")).letters).toEqual([]);
    expect((await collectAt("2026-08-27T11:00:00Z")).letters).toEqual(["payment_due"]);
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

    const pay = (token: string) =>
      payScheduled(
        deps,
        ORG,
        p!.id,
        { paymentMethodToken: token, keepCard: false, returnUrl: link },
        run,
      );
    expect(await pay("tok_decline")).toEqual({ state: "declined", reason: "card_declined" });
    expect(await pay("tok_3ds")).toEqual({ state: "requires_action", nextAction: "3ds:fake" });
    // back from the bank: the same payment is finished, and a second click changes nothing
    expect(await pay("")).toEqual({ state: "paid" });
    expect(await pay("tok_visa")).toEqual({ state: "paid" });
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
      { paymentMethodToken: "tok_3ds", keepCard: false, returnUrl: "" },
      run,
    );
    expect(r.state).toBe("requires_action");
    // their bank has asked them, and they have said yes there
    const intent = [...payments.intents.values()].at(-1)!;
    expect(await sweepPayments(deps)).toEqual({ paid: 0, failed: 0, dropped: 0 });
    clock.advance({ minutes: 3 });
    expect(await sweepPayments(deps)).toEqual({ paid: 0, failed: 0, dropped: 0 });
    intent.status = "succeeded";
    expect(await sweepPayments(deps)).toEqual({ paid: 1, failed: 0, dropped: 0 });
    expect(await sweepPayments(deps)).toEqual({ paid: 0, failed: 0, dropped: 0 });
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
    const ask = async (amountMinor: number, note: string | null) => {
      const r = await run((tx) =>
        requestPayment(deps, tx, ORG, {
          ...{ bookingId: id, currency: "EUR", amountMinor, dueOn: "2026-03-05" },
          ...{ note, requestedBy: null },
        }),
      );
      return typeof r === "string" ? r : r.id;
    };
    const request = await ask(3_000, "The late checkout we agreed");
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
    const other = await ask(1_000, null);
    expect(await chargeKeptCard(deps, ORG, other, run)).toEqual({ state: "paid" });
    expect(await open(id)).toEqual([["Balance", "2026-09-26", 9_000]]);
  });

  it("money written down by hand is for what was asked for, or for what was to come first", async () => {
    const id = await book("2026-12-27", "2026-12-29");
    const ask = async (amountMinor: number, dueOn: string) => {
      const r = await run((tx) =>
        requestPayment(deps, tx, ORG, {
          ...{ bookingId: id, currency: "EUR", amountMinor, dueOn },
          ...{ note: null, requestedBy: null },
        }),
      );
      return typeof r === "string" ? r : r.id;
    };
    const cash = (amountMinor: number) =>
      run(async (tx) => {
        const billing = new DrizzleBillingRepository(tx, ORG);
        const paymentId = await billing.addPayment(await billing.ensureFolio(id), {
          method: "cash",
          amountMinor,
        });
        await moneyByHand(deps, tx, ORG, { bookingId: id, paymentId, amountMinor });
        return paymentId;
      });
    await ask(3_000, "2026-03-05");
    const second = await ask(2_000, "2026-03-20");
    const balance = async () => (await open(id)).at(-1)!;
    const [, , rest] = await balance();

    // to the cent what they were asked for second: that one is paid, and the first still open
    const paymentId = await cash(2_000);
    expect((await schedule(id)).find((p) => p.id === second)).toMatchObject({
      state: "paid",
      paymentId,
    });
    expect((await open(id)).slice(0, -1)).toEqual([["Payment request", "2026-03-05", 3_000]]);
    expect((await balance())[2]).toBe(rest);

    // a part of the first, and then more than is left of it: what is over is for the balance
    await cash(1_000);
    expect((await open(id)).slice(0, -1)).toEqual([["Payment request", "2026-03-05", 2_000]]);
    expect((await balance())[2]).toBe(rest);
    await cash(2_500);
    expect(await open(id)).toEqual([["Balance", "2026-12-13", rest - 500]]);
  });

  it("writes to a guest three times, by day, and not at all when they were not to be asked", async () => {
    const id = await book("2026-11-20", "2026-11-22");
    // no card kept: they paid another way
    await run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).forgetCard(id));
    const runs = (iso: string) => collectAt(iso).then((r) => r.letters);
    expect(await runs("2026-11-06T05:00:00Z")).toEqual([]);
    expect(await runs("2026-11-06T10:00:00Z")).toEqual(["payment_due"]);
    expect(await runs("2026-11-07T10:00:00Z")).toEqual([]);
    expect(await runs("2026-11-09T11:00:00Z")).toEqual(["payment_reminder"]);
    expect(await runs("2026-11-12T10:00:00Z")).toEqual([]);
    expect(await runs("2026-11-13T10:00:00Z")).toEqual(["payment_reminder"]);
    expect(await runs("2026-11-25T10:00:00Z")).toEqual([]);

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

describe("where no card can be charged (PAY-5)", () => {
  const WORDS = "By transfer to PT50 0002 0123 1234, with your booking number.";
  const plans = (fn: (repo: DrizzlePaymentPlanRepository) => Promise<void>) =>
    run((tx) => fn(new DrizzlePaymentPlanRepository(tx, ORG)));
  const runs = async (iso: string) => {
    clock.set(iso);
    mails.length = 0;
    await collectDuePayments(deps);
    return mails.map((m) => [m.template, m.params.howToPay, m.params.url]);
  };
  let online: typeof deps;
  beforeEach(async () => {
    await alone();
    online = deps;
    deps = { ...deps, payments: new UnconfiguredPaymentProvider() };
  });
  afterEach(async () => {
    deps = online;
    await plans(async (r) => {
      await r.setHowToPay("");
      await r.setReminders(true);
    });
  });

  it("the guest books, and reads the host's own words on how to pay", async () => {
    await plans((r) => r.setHowToPay(WORDS));
    const id = await book("2026-05-04", "2026-05-06");
    expect(await paid(id)).toBe(0);
    expect(await open(id)).toEqual([
      ["Deposit", "2026-03-02", 6_240],
      ["Balance", "2026-04-20", 14_560],
    ]);
    expect(mails).toMatchObject([
      { template: "booking_confirmation", params: { howToPay: WORDS } },
    ]);
    expect(JSON.parse(mails[0]!.params.toPay!)).toEqual([
      { on: "2026-03-02", amount: "€62.40" },
      { on: "2026-04-20", amount: "€145.60" },
    ]);
    const [due, later] = await schedule(id);
    expect((await run((tx) => paymentPage(deps, tx, ORG, due!.id)))?.howToPay).toBe(WORDS);
    expect((await run((tx) => guestPortal(deps, tx, ORG, id)))?.howToPay).toBe(WORDS);

    // the confirmation asked for what is due today: nobody writes again a quarter of an hour later
    expect(await runs("2026-03-02T10:15:00Z")).toEqual([]);
    expect(await runs("2026-03-05T11:00:00Z")).toEqual([["payment_reminder", WORDS, undefined]]);
    expect(await runs("2026-03-09T11:00:00Z")).toEqual([["payment_reminder", WORDS, undefined]]);
    expect(await runs("2026-03-20T11:00:00Z")).toEqual([]);
    expect(await runs("2026-04-20T10:00:00Z")).toEqual([["payment_due", WORDS, undefined]]);
    // the host can ask at any time, and nothing was ever taken from a card
    expect(await askForPayment(deps, ORG, later!.id, run)).toBe("asked");
    expect((await schedule(id)).map((p) => [p.asks, p.attempts])).toEqual([
      [3, 0],
      [2, 0],
    ]);
  });

  it("nobody is written to who could not be told how to pay", async () => {
    const id = await book("2026-05-11", "2026-05-13");
    expect(mails[0]?.params.howToPay).toBeUndefined();
    expect(await runs("2026-03-02T11:00:00Z")).toEqual([]);
    const [due] = await schedule(id);
    expect(await askForPayment(deps, ORG, due!.id, run)).toBe("no_way");
    // what is owed is there all the same, for the host to see
    expect(due).toMatchObject({ state: "scheduled", amountMinor: 6_240, asks: 0 });
    // and the letter goes out as soon as there is something to say
    await plans((r) => r.setHowToPay(WORDS));
    expect(await runs("2026-03-02T11:15:00Z")).toEqual([["payment_due", WORDS, undefined]]);
  });

  it("a host who writes to guests themselves is left to it, with and without cards", async () => {
    await plans(async (r) => {
      await r.setHowToPay(WORDS);
      await r.setReminders(false);
    });
    const id = await book("2026-05-18", "2026-05-20");
    expect(await runs("2026-03-06T11:00:00Z")).toEqual([]);
    const [due] = await schedule(id);
    expect(await askForPayment(deps, ORG, due!.id, run)).toBe("asked");

    deps = online;
    clock.set("2026-03-02T10:00:00Z");
    const card = await book("2026-05-25", "2026-05-27", { token: "tok_later" });
    clock.set("2026-05-11T10:00:00Z");
    mails.length = 0;
    expect(await collectDuePayments(deps)).toMatchObject({ failed: 1, asked: 0 });
    expect(mails).toEqual([]);
    expect((await schedule(card)).find((p) => p.state === "scheduled")).toMatchObject({
      attempts: 1,
      asks: 0,
    });
  });
});

describe("cancelling and giving money back (PAY-9)", () => {
  it("takes the charges off, stops the plan and refunds the card what the policy leaves", async () => {
    const id = await book("2027-01-10", "2027-01-12");
    expect(await paid(id)).toBe(6_240);
    const before = payments.refunds.length;
    // free until three days before: everything goes back
    expect(await run((tx) => guestCancel(deps, tx, ORG, id))).toEqual({
      feeMinor: 0,
      backMinor: 6_240,
    });
    // the booking is cancelled first; the processor is asked once that is written
    expect(payments.refunds.slice(before)).toEqual([]);
    const asked = await refundEvents();
    expect(asked).toHaveLength(1);
    expect(await refundAsked(deps, asked[0]!)).toMatchObject({
      refundedMinor: 6_240,
      leftMinor: 0,
    });
    // the queue may deliver it twice
    expect(await refundAsked(deps, asked[0]!)).toMatchObject({ refundedMinor: 0, leftMinor: 0 });
    expect(payments.refunds.slice(before)).toMatchObject([{ amountMinor: 6_240 }]);
    expect(await lines(id)).toEqual([]);
    expect(await open(id)).toEqual([]);
    const s = await stay(id);
    expect([stayCost(s), s.receivedMinor]).toEqual([0, 0]);
  });

  it("tells the guest what was kept and what goes back, once the cancellation is written", async () => {
    await run(async (tx) => {
      const heads = new DrizzleLetterheadRepository(tx, ORG);
      await heads.saveContact({
        email: "hello@o.example",
        phone: "+351 210 000 000",
        signature: "",
      });
    });
    // inside the fortnight everything is paid at once, and two days before it is too late to go free
    clock.set("2026-04-01T10:00:00Z");
    const id = await book("2026-04-08", "2026-04-10");
    clock.set("2026-04-06T10:00:00Z");
    const said = await run((tx) => guestCancel(deps, tx, ORG, id));
    expect(said.feeMinor).toBeGreaterThan(0);
    expect(said.backMinor).toBeGreaterThan(0);
    mails.length = 0;
    const e = (await events("guest.confirmation")).find((x) => x.aggregate.id === id)!;
    expect(await sendConfirmation(deps, e)).toBe(true);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({
      to: "ana@example.com",
      template: "booking_cancelled",
      params: {
        brand: "O",
        property: "Alfama Loft",
        replyTo: "hello@o.example",
        phone: "+351 210 000 000",
        arrival: "2026-04-08",
        departure: "2026-04-10",
        fee: `€${(said.feeMinor / 100).toFixed(2)}`,
        back: `€${(said.backMinor / 100).toFixed(2)}`,
      },
    });
    const { text } = writeMail(mails[0]!, { appUrl: "https://pms.example", product: "PMS" });
    expect(text).toContain(mails[0]!.params.back);
    clock.set("2026-03-02T10:00:00Z");
    await run((tx) => new DrizzleLetterheadRepository(tx, ORG).saveContact(NO_CONTACT));
  });

  it("gives back part today and the rest later, never more than was paid", async () => {
    const id = await book("2027-02-10", "2027-02-12");
    const before = payments.refunds.length;
    const back = (amountMinor: number) =>
      giveBack(deps, ORG, { bookingId: id, amountMinor, reason: "noise next door" }, run);
    expect(await back(2_000)).toMatchObject({ refundedMinor: 2_000, leftMinor: 0 });
    // the balance asks for it again: the stay still costs the same
    expect(await open(id)).toEqual([["Balance", "2027-01-27", 16_560]]);
    expect(await back(2_000)).toMatchObject({ refundedMinor: 2_000, leftMinor: 0 });
    expect(await back(9_999)).toMatchObject({ refundedMinor: 2_240, leftMinor: 7_759 });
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
    expect(await back(1_000)).toMatchObject({ refundedMinor: 1_000, leftMinor: 0 });
    const s = await stay(id);
    expect([stayCost(s), s.receivedMinor]).toEqual([20_800 - 2_000 - 560, 18_240]);
    expect(await open(id)).toEqual([]);
  });

  it("keeps the fee from what was paid when the guest cancels late", async () => {
    const id = await book("2026-03-04", "2026-03-06");
    // booked inside the fortnight: everything was due at once
    expect(await paid(id)).toBe(20_800);
    expect(await run((tx) => guestCancel(deps, tx, ORG, id))).toEqual({
      feeMinor: 20_000,
      backMinor: 800,
    });
    for (const e of await refundEvents()) await refundAsked(deps, e);
    const s = await stay(id);
    expect([stayCost(s), s.receivedMinor]).toEqual([20_000, 20_000]);
  });
});

describe("cancelling on the terms that were agreed (BE-14, BE-18)", () => {
  beforeEach(alone);
  const terms = (cancellation: CancellationPolicy) =>
    run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).setPolicy(propertyId, { cancellation }, () =>
        Id.next(),
      ),
    );
  const portal = (id: string) => run((tx) => guestPortal(deps, tx, ORG, id)).then((p) => p!);
  afterEach(() => terms({ type: "flexible", freeUntilDaysBefore: 3, lateFeePercent: 100 }));

  it("who has booked keeps what they accepted, and who books next gets the new terms", async () => {
    const before = await book("2027-01-10", "2027-01-12");
    await terms({ type: "non_refundable" });
    const after = await book("2027-01-20", "2027-01-22");
    expect((await portal(before)).cancellation).toMatchObject({
      policy: { type: "flexible", freeUntilDaysBefore: 3 },
      feeNowMinor: 0,
      allowed: true,
      channel: null,
    });
    expect((await portal(after)).cancellation).toMatchObject({
      policy: { type: "non_refundable" },
      feeNowMinor: 20_000,
    });
    // and a guest who never comes owes by them as well
    const fee = async (id: string) => {
      const d = (await run((tx) => new DrizzleReservationRepository(tx, ORG, crypto).detail(id)))!;
      return (await run((tx) => noShowCost(tx, ORG, d, d.rooms[0]!.id)))!.policy.type;
    };
    expect([await fee(before), await fee(after)]).toEqual(["flexible", "non_refundable"]);
  });

  it("what a guest saw before paying holds, also when the host changes it in that minute", async () => {
    const hold = await run((tx) =>
      createHold(deps, tx, ORG, {
        propertyId,
        roomTypeId,
        ratePlanId,
        arrivalDate: "2026-07-10",
        departureDate: "2026-07-12",
        adults: 2,
        children: 0,
        childAges: [],
        extras: [],
        promoCode: null,
        locale: "en",
      }),
    );
    await terms({ type: "first_night" });
    await run((tx) =>
      saveHoldGuest(
        deps,
        tx,
        ORG,
        hold.holdId,
        {
          name: "Ana",
          surname: "Silva",
          email: "ana@example.com",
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
      { holdId: hold.holdId, paymentMethodToken: "tok_visa" },
      run,
    );
    if (r.state !== "confirmed") throw new Error(r.state);
    expect((await portal(r.bookingId)).cancellation.policy.type).toBe("flexible");
  });

  it("figures that have changed since the page was opened are shown first", async () => {
    clock.set("2027-03-06T22:00:00Z");
    const id = await book("2027-03-10", "2027-03-12");
    const { feeNowMinor: feeMinor, backMinor } = (await portal(id)).cancellation;
    expect(feeMinor).toBe(0);
    // midnight passes in Lisbon: from here on it is too late to go free
    clock.set("2027-03-08T00:30:00Z");
    await expect(
      run((tx) => guestCancel(deps, tx, ORG, id, { feeMinor, backMinor })),
    ).rejects.toMatchObject({ code: "cost_changed" });
    expect((await stay(id)).status).not.toBe("cancelled");
    const now = (await portal(id)).cancellation;
    expect(now.feeNowMinor).toBe(20_000);
    await run((tx) =>
      guestCancel(deps, tx, ORG, id, { feeMinor: now.feeNowMinor, backMinor: now.backMinor }),
    );
    expect((await stay(id)).status).toBe("cancelled");
  });

  it("a stay a channel sold is cancelled there: the page says where, and pressing on changes nothing", async () => {
    const id = await book("2026-07-15", "2026-07-17");
    await run((tx) =>
      tx.execute(
        sql`update booking set ota_name = 'Airbnb', payment_collect = 'ota' where id = ${id}`,
      ),
    );
    expect((await portal(id)).cancellation).toMatchObject({ allowed: false, channel: "Airbnb" });
    await expect(run((tx) => guestCancel(deps, tx, ORG, id))).rejects.toMatchObject({
      code: "not_cancellable",
    });
    expect((await stay(id)).status).not.toBe("cancelled");
  });

  it("two who cancel at the same moment cancel once: one fee, one refund", async () => {
    clock.set("2026-07-30T10:00:00Z");
    const id = await book("2026-08-01", "2026-08-04");
    await refundEvents();
    const both = await Promise.allSettled([
      run((tx) => guestCancel(deps, tx, ORG, id)),
      run((tx) => guestCancel(deps, tx, ORG, id)),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    // the second one is told that it is done, and not that something went wrong
    expect(both.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "not_cancellable" },
    });
    expect((await lines(id)).filter(([kind]) => kind === "cancellation_fee")).toHaveLength(1);
    expect(await refundEvents()).toHaveLength(1);
  });
});

describe("a reduction on a stay that is cancelled (spec 08 §8.4)", () => {
  const sorry = (bookingId: string, amountMinor: number) =>
    giveBack(
      deps,
      ORG,
      { bookingId, amountMinor, reason: "The shower was cold", offThePrice: true },
      run,
    );
  const adjustments = async (bookingId: string) =>
    (await lines(bookingId)).filter(([kind]) => kind === "adjustment").map(([, minor]) => minor);

  it("goes with the nights it was for: nobody gets back more than they paid", async () => {
    const id = await book("2027-03-10", "2027-03-12");
    const deposit = await paid(id);
    await sorry(id, 2_000);
    expect(await run((tx) => guestCancel(deps, tx, ORG, id))).toEqual({
      feeMinor: 0,
      backMinor: deposit - 2_000,
    });
    for (const e of await refundEvents()) await refundAsked(deps, e);
    const s = await stay(id);
    expect([stayCost(s), s.receivedMinor]).toEqual([0, 0]);
    // both stay on the bill: what was said to the guest is not rewritten
    expect(await adjustments(id)).toEqual([-2_000, 2_000]);
  });

  it("lowers the fee of a late cancellation, which is part of what was left to pay", async () => {
    const id = await book("2026-03-04", "2026-03-06");
    expect(await paid(id)).toBe(20_800);
    await sorry(id, 2_000);
    const cost = await run((tx) => cancelFeeNow(deps, tx, ORG, id));
    expect(cost).toMatchObject({
      feeMinor: 18_000,
      goneMinor: 2_000,
      backMinor: 800,
      backWaivedMinor: 18_800,
    });
    // as a favour, without the fee: everything goes back that has not gone back yet
    const { backMinor } = await run((tx) =>
      cancelStay(deps, tx, ORG, id, { ...cost!, feeMinor: 0, reason: "Cancelled by the host" }),
    );
    expect(backMinor).toBe(18_800);
    for (const e of await refundEvents()) await refundAsked(deps, e);
    const s = await stay(id);
    expect([stayCost(s), s.receivedMinor]).toEqual([0, 0]);
  });

  it("asks a fee for the rooms that came, once a room of the party did not", async () => {
    const id = await book("2026-03-04", "2026-03-06");
    const second = Id.next();
    const party = Id.next();
    await run(async (tx) => {
      await tx.execute(sql`insert into booking_room (id, org_id, booking_id, room_type_id, rate_plan_id, checkin_date, checkout_date, occupancy, guest_names, amount_minor)
        select ${second}, org_id, booking_id, room_type_id, rate_plan_id, checkin_date, checkout_date, occupancy, guest_names, 14000 from booking_room where booking_id = ${id}`);
      await tx.execute(sql`insert into booking_room_day (org_id, booking_room_id, property_id, room_type_id, date, amount_minor)
        select d.org_id, ${second}, d.property_id, d.room_type_id, d.date, 7000 from booking_room_day d join booking_room r on r.id = d.booking_room_id where r.booking_id = ${id} and r.id <> ${second}`);
      // the cancellation is written from what the last revision says of the party
      await tx.execute(sql`insert into booking_revision (id, org_id, booking_id, channex_revision_id, system_id, revision_type, normalised, inserted_at, applied_at)
        select ${party}, org_id, booking_id, ${party}, ${party}, 'modified', jsonb_set(normalised, '{rooms}', (normalised->'rooms') || (normalised->'rooms')), inserted_at, now() from booking_revision where booking_id = ${id}`);
      await tx.execute(
        sql`update booking set total_amount_minor = total_amount_minor + 14000, last_revision_id = ${party} where id = ${id}`,
      );
      await followMoney(deps, tx, ORG, id);
    });
    // half the price once it is late: €100 for the first room, €70 for the second
    await run(async (tx) => {
      const repo = new DrizzleTermsRepository(tx, ORG);
      await repo.save(id, {
        ...(await repo.get(id))!,
        cancellation: { type: "flexible", freeUntilDaysBefore: 3, lateFeePercent: 50 },
      });
    });
    const fee = () => run((tx) => cancelFeeNow(deps, tx, ORG, id)).then((c) => c!.feeMinor);
    expect(await fee()).toBe(17_000);
    await run((tx) =>
      markNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId: second, by: "u:1" }),
    );
    // the second room owes its €70 already
    expect(await fee()).toBe(10_000);
    await run((tx) => guestCancel(deps, tx, ORG, id));
    const s = await stay(id);
    // half for the room that would have come, and the no-show's half for the other
    expect(stayCost(s)).toBe(10_000 + 7_000);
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
    confirmBooking(deps, ORG, { holdId, paymentMethodToken: "tok_visa" }, run);

  it("two clicks at the same moment make one booking and one payment", async () => {
    const id = await hold("2027-03-01", "2027-03-03");
    const before = payments.intents.size;
    // the one that comes second waits for the first, and hears of it a moment later
    const first = await Promise.all([confirm(id), confirm(id)]);
    expect(first.map((r) => r.state)).toContain("confirmed");
    const both = [...first, await confirm(id)].flatMap((r) =>
      r.state === "confirmed" ? [r.bookingId] : [],
    );
    expect(new Set(both).size).toBe(1);
    expect(payments.intents.size).toBe(before + 1);
    expect(await paid(both[0]!)).toBe(6_240);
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
      new DrizzlePaymentPlanRepository(tx, ORG).save(
        plan({
          name: "Booking.com guests",
          parts: [
            {
              id: Id.next(),
              trigger: "before_arrival",
              offsetDays: 3,
              amount: { kind: "remainder" },
            },
          ],
          channels: ["booking_com"],
        }),
      ),
    );
    // a direct booking turned into Booking.com's, as the feed would have written it
    const id = await book("2027-03-28", "2027-03-30");
    await run(async (tx) => {
      await tx.execute(sql`delete from booking_terms where booking_id = ${id}`);
      await tx.execute(sql`delete from payment_instrument where booking_id = ${id}`);
      await tx.execute(sql`delete from payment_attempt where booking_id = ${id}`);
      await tx.execute(
        sql`delete from payment where folio_id in (select id from folio where booking_id = ${id})`,
      );
      await tx.execute(
        sql`update booking set ota_name = 'BookingCom', payment_collect = 'property' where id = ${id}`,
      );
      await followPayments(deps, tx, ORG, id);
    });
    expect(await open(id)).toEqual([["Booking.com guests", "2027-03-25", 20_800]]);
    clock.set("2027-03-25T10:00:00Z");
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

describe("a booking the host takes on the phone (spec 08 §8.11)", () => {
  const once = { includedGuests: null, minNights: null, maxNights: null, name: null } as const;
  beforeAll(() =>
    pricing({
      fees: [
        { id: "clean", kind: "cleaning", amountMinor: 6_000, per: "stay", ...once },
        { id: "pet", kind: "pet", amountMinor: 2_500, per: "stay", ...once },
      ],
    }),
  );
  /** The nights go back on sale for the next test. */
  const free = (id: string) =>
    run((tx) =>
      cancelStay(deps, tx, ORG, id, {
        feeMinor: 0,
        goneMinor: 0,
        today: "2026-03-02",
        reason: "test",
      }),
    );
  const stayFor = (o: Partial<StaffStay> = {}): StaffStay => ({
    propertyId,
    roomTypeId,
    ratePlanId,
    arrivalDate: "2026-04-06",
    departureDate: "2026-04-13",
    adults: 2,
    children: 0,
    pets: 0,
    waived: [],
    totalMinor: null,
    ...o,
  });
  const price = (o: Partial<StaffStay> = {}) =>
    run((tx) => priceStaffStay(deps, tx, ORG, stayFor(o)));
  const take = async (o: Partial<StaffBooking> = {}) => {
    const r = await run((tx) =>
      bookStaffStay(deps, tx, ORG, {
        ...stayFor(o),
        guest: { name: "Joana", surname: "Reis" },
        payment: "later",
        allowBroken: false,
        askGuest: true,
        confirm: false,
        source: "phone",
        createdBy: Id.next(),
        ...o,
      }),
    );
    if (!r.ok) throw new Error(r.error);
    return r.bookingId;
  };

  it("asks what the website asks for the same stay, to the cent", async () => {
    const site = await run((tx) =>
      createHold(deps, tx, ORG, {
        propertyId,
        roomTypeId,
        ratePlanId,
        arrivalDate: "2026-04-06",
        departureDate: "2026-04-13",
        adults: 2,
        children: 0,
        childAges: [],
        pets: 1,
        extras: [],
        promoCode: null,
        locale: "en",
      }),
    );
    await run((tx) =>
      tx.execute(
        sql`update booking_hold set expires_at = '2026-01-01T00:00:00Z' where id = ${site.holdId}`,
      ),
    );
    await expireHolds(deps, ORG);
    const p = await price({ pets: 1 });
    // a week with a dog: 7 × €100 less 10 %, €60 cleaning, €25 for the dog, €28 city tax
    expect(p.priced?.totalMinor).toBe(74_300);
    expect(p.priced?.totalMinor).toBe(site.quote.totalMinor);
    expect(p.priced?.discount).toMatchObject({ kind: "weekly", amountMinor: 7_000 });
    expect(p.plan.map((i) => [called(i), i.dueOn, i.amountMinor])).toEqual([
      ["Deposit", "2026-03-02", 22_290],
      ["Balance", "2026-03-23", 52_010],
    ]);
    expect(p.charges.map((c) => [c.id, c.amountMinor, c.waived])).toEqual([
      ["clean", 6_000, false],
      ["pet", 2_500, false],
      ["city_tax", 2_800, false],
    ]);
  });

  it("writes the same price on the folio, and the plan the guest will follow", async () => {
    const id = await take({ pets: 1, email: "joana@example.com", language: "pt" });
    const s = await stay(id);
    expect([s.nightsMinor, stayCost(s)]).toEqual([63_000, 74_300]);
    expect(await open(id)).toEqual([
      ["Deposit", "2026-03-02", 22_290],
      ["Balance", "2026-03-23", 52_010],
    ]);
    // the guest can be written to from the inbox, and gets the automatic messages
    const [t] = await run((tx) =>
      rawRows<{ provider: string; language: string }>(
        tx,
        sql`select provider, guest_language as language from message_thread where booking_id = ${id}`,
      ),
    );
    expect(t).toEqual({ provider: "direct", language: "pt" });
    await free(id);
  });

  it("leaves a fee and the city tax off when the host says so, also after the dates move", async () => {
    const id = await take({ waived: ["clean", "city_tax"] });
    expect(stayCost(await stay(id))).toBe(63_000);
    await move(id, "2026-04-06", "2026-04-09");
    expect(await lines(id)).toEqual([]);
    expect(stayCost(await stay(id))).toBe(30_000);
    await free(id);
  });

  it("a figure agreed on the phone is the whole price, fees and taxes inside", async () => {
    const p = await price({ totalMinor: 60_000 });
    expect([p.priced?.totalMinor, p.listMinor, p.leastMinor]).toEqual([60_000, 71_800, 8_800]);
    expect(p.priced?.discount).toBeNull();
    const id = await take({ totalMinor: 60_000 });
    const s = await stay(id);
    expect([s.nightsMinor, stayCost(s)]).toEqual([51_200, 60_000]);
    await free(id);
    // less than the fees and the tax alone: the form says what the least is
    const low = await price({ totalMinor: 8_000 });
    expect([low.priced, low.leastMinor, low.blocked]).toEqual([null, 8_800, []]);
    await expect(take({ totalMinor: 8_000 })).rejects.toThrow(/fees and taxes alone/);
  });

  it("money received at the desk pays everything, and nothing more is asked", async () => {
    const id = await take({ payment: "cash" });
    const s = await stay(id);
    expect([stayCost(s), s.receivedMinor]).toEqual([71_800, 71_800]);
    expect(await open(id)).toEqual([]);
    await free(id);
  });

  it("a host may break their own rules, never sell a night twice", async () => {
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = values || jsonb_build_object('minStayArrival', 5) where date = '2026-04-20'`,
      ),
    );
    const short = { arrivalDate: "2026-04-20", departureDate: "2026-04-22" };
    const p = await price(short);
    expect([p.blocked, p.broken, p.minStay]).toEqual([[], ["minimum stay 5 nights"], 5]);
    expect(p.priced?.totalMinor).toBe(20_000 + 6_000 + 800);
    await expect(take(short)).rejects.toThrow("minimum stay 5 nights");
    const id = await take({ ...short, allowBroken: true });
    const taken = await price(short);
    expect(taken.blocked).toEqual([
      "no availability on 2026-04-20",
      "no availability on 2026-04-21",
    ]);
    await expect(take({ ...short, allowBroken: true })).rejects.toThrow(/no availability/);
    await free(id);
  });

  it("a night without a price can be sold at an agreed figure", async () => {
    await run((tx) =>
      tx.execute(sql`update rate_day set values = values - 'rate' where date = '2026-04-26'`),
    );
    const dates = { arrivalDate: "2026-04-25", departureDate: "2026-04-28" };
    expect((await price(dates)).blocked).toEqual(["no rate for 2026-04-26"]);
    const p = await price({ ...dates, totalMinor: 40_000 });
    expect([p.blocked, p.priced?.totalMinor, p.listMinor]).toEqual([[], 40_000, null]);
    expect(Object.values(p.nightly)).toEqual([10_933, 10_933, 10_934]);
  });

  it("says when the room is too small", async () => {
    const [rt] = await run((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select max_occupancy::int as n from room_type where id = ${roomTypeId}`,
      ),
    );
    expect((await price({ adults: rt!.n })).crowded).toBeNull();
    expect((await price({ adults: rt!.n, children: 1 })).crowded).toEqual({
      guests: rt!.n + 1,
      sleeps: rt!.n,
    });
  });

  it("mails the confirmation with a link that works, once the booking is written", async () => {
    const id = await take({ confirm: true, email: "joana@example.com", language: "fr" });
    expect(mails).toEqual([]);
    const e = (await events("guest.confirmation")).find((x) => x.aggregate.id === id);
    expect(JSON.stringify(e!.payload)).not.toContain("token");
    expect(await sendConfirmation(deps, e!)).toBe(true);
    expect(mails[0]).toMatchObject({
      to: "joana@example.com",
      template: "booking_confirmation",
      locale: "fr",
      params: { name: "Joana", property: "Alfama Loft", brand: "O" },
    });
    expect(mails[0]!.params.total!.replace(/\s/g, " ")).toBe("718,00 €");
    const token = new URL(mails[0]!.params.portalUrl!).searchParams.get("token")!;
    const [session] = await run((tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select booking_id as id from guest_session where token_hash = ${crypto.sha256Hex(token)}`,
      ),
    );
    expect(session!.id).toBe(id);
    await free(id);
    // a booking cancelled in the meantime is not confirmed to anybody
    expect(await sendConfirmation(deps, e!)).toBe(false);
  });
});

describe("a guest who never came (spec 08 §8.4)", () => {
  const free = (from: string, to: string) =>
    run((tx) =>
      rawRows<{ date: string; available: number }>(
        tx,
        sql`select date::text, available from availability_day where room_type_id = ${roomTypeId} and date >= ${from} and date < ${to} order by date`,
      ),
    ).then((rows) => rows.map((r) => r.available));
  const room = (bookingId: string) =>
    run((tx) => new DrizzleReservationRepository(tx, ORG, crypto).detail(bookingId)).then(
      (d) => d!.rooms[0]!,
    );

  it("owes what the policy says, not the nights and a fee; the nights left are sold again", async () => {
    await run((tx) =>
      new DrizzlePropertyRepository(tx, ORG).setPolicy(
        propertyId,
        { cancellation: { type: "first_night" } },
        () => Id.next(),
      ),
    );
    const id = await book("2026-10-02", "2026-10-05");
    // nights 300, cleaning 60, city tax 2 × 2 × 3 = 12
    expect(stayCost(await stay(id))).toBe(37_200);
    const { id: bookingRoomId } = await room(id);
    clock.set("2026-10-03T09:00:00Z");
    const cost = await run(async (tx) =>
      noShowCost(
        tx,
        ORG,
        (await new DrizzleReservationRepository(tx, ORG, crypto).detail(id))!,
        bookingRoomId,
      ),
    );
    expect(cost).toMatchObject({ feeMinor: 10_000, notChargedMinor: 20_000, channelPays: false });
    expect(await free("2026-10-02", "2026-10-05")).toEqual([0, 0, 0]);
    await run((tx) => markNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId, by: "u:1" }));
    const s = await stay(id);
    expect(s.absent).toBe(true);
    expect(stayCost(s)).toBe(10_000);
    // last night is gone, the two to come are free again
    expect(await free("2026-10-02", "2026-10-05")).toEqual([0, 1, 1]);
    // nobody cleans up after somebody who never came
    const stays = await run((tx) =>
      new DrizzleOperationsRepository(tx, ORG).staysForProperty(
        propertyId,
        "2026-10-02",
        "2026-10-05",
      ),
    );
    expect(stays.some((x) => x.bookingId === id)).toBe(false);

    // they stand at the door after all
    const back = await run((tx) =>
      undoNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId, by: "u:1" }),
    );
    expect(back).toEqual({ overbooked: false, lostRoom: false });
    expect(stayCost(await stay(id))).toBe(37_200);
    expect(await free("2026-10-02", "2026-10-05")).toEqual([0, 0, 0]);
    // once more, and this time as a favour
    await run((tx) =>
      markNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId, by: "u:1", waiveFee: true }),
    );
    expect(stayCost(await stay(id))).toBe(0);
    await run((tx) => undoNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId, by: "u:1" }));
  });

  it("follows a stay whose dates the channel moves, and corrects what is on an invoice", async () => {
    const id = await book("2026-10-16", "2026-10-18");
    const { id: bookingRoomId } = await room(id);
    await run((tx) => markNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId, by: "u:1" }));
    expect(stayCost(await stay(id))).toBe(10_000);
    // a night more is not the guest's to pay either
    await move(id, "2026-10-16", "2026-10-19");
    expect(stayCost(await stay(id))).toBe(10_000);
    const folio = await run((tx) => new DrizzleBillingRepository(tx, ORG).ensureFolio(id));
    await run((tx) =>
      new DrizzleBillingRepository(tx, ORG).issueInvoice(folio, {
        year: 2026,
        issuedBy: "u:1",
        kind: "invoice",
      }),
    );
    await run((tx) => undoNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId, by: "u:1" }));
    // nights 300, cleaning 60, city tax 12: the invoiced line stands, its opposite is beside it
    expect(stayCost(await stay(id))).toBe(37_200);
    expect((await lines(id)).filter(([kind]) => kind === "adjustment")).toEqual([
      ["adjustment", -20_000, "2026-10-16"],
      ["adjustment", 20_000, "2026-10-16"],
    ]);
  });

  it("a reduction given before counts towards what they owe", async () => {
    const id = await book("2026-10-25", "2026-10-28");
    const { id: bookingRoomId } = await room(id);
    await giveBack(
      deps,
      ORG,
      { bookingId: id, amountMinor: 4_000, reason: "No parking", offThePrice: true },
      run,
    );
    const mark = (waiveFee: boolean) =>
      run((tx) => markNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId, by: "u:1", waiveFee }));
    // the first night, not the first night less €40 they were let off for a stay they never had
    expect(await mark(false)).toEqual({ feeMinor: 10_000 });
    expect(stayCost(await stay(id))).toBe(10_000);
    await run((tx) => undoNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId, by: "u:1" }));
    expect(stayCost(await stay(id))).toBe(37_200 - 4_000);
    await mark(true);
    expect(stayCost(await stay(id))).toBe(0);
  });

  it("charges nothing here when the guest paid the channel", async () => {
    const id = await book("2026-10-14", "2026-10-16");
    await run((tx) => tx.execute(sql`update booking set payment_collect = 'ota' where id = ${id}`));
    const { id: bookingRoomId } = await room(id);
    const r = await run((tx) =>
      markNoShow(deps, tx, ORG, { bookingId: id, bookingRoomId, by: "u:1" }),
    );
    expect(r).toEqual({ feeMinor: 0 });
    expect(stayCost(await stay(id))).toBe(0);
  });
});

describe("other dates for a stay sold here (spec 08 §8.4, RES-8)", () => {
  const rates = (from: string, to: string) =>
    run((tx) => new DrizzlePropertyRepository(tx, ORG).rateCells(ratePlanId, from, to)).then(
      (cells) => new Map(cells.map((c) => [c.date, c.values.rate!])),
    );
  const sold = (bookingId: string) =>
    run((tx) =>
      rawRows<{ date: string; minor: string }>(
        tx,
        sql`select d.date::text, d.amount_minor as minor from booking_room_day d join booking_room br on br.id = d.booking_room_id where br.booking_id = ${bookingId}`,
      ),
    ).then((rows) => Object.fromEntries(rows.map((r) => [r.date, Number(r.minor)])));
  const basis = async (bookingId: string, from: string, to: string) => {
    const change = { bookingId, nightly: await sold(bookingId), rates: await rates(from, to) };
    return run((tx) => stayChangeBasis(deps, tx, ORG, { ...change, from, to }));
  };

  it("says beforehand what the booking and its payments say afterwards, to the cent", async () => {
    // five nights: 5 × €100, €60 cleaning, €2 × 2 guests × 5; 30 % paid with a card that is kept
    const id = await book("2026-11-02", "2026-11-07");
    expect([stayCost(await stay(id)), await paid(id)]).toEqual([58_000, 17_400]);
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = jsonb_build_object('rate', 12000) where date between '2026-11-07' and '2026-11-08'`,
      ),
    );
    const b = await basis(id, "2026-11-02", "2026-11-09");
    const p = priceStayChange(b.price);
    expect(p.before.totalMinor).toBe(58_000);
    // two more nights at €120 less the week's 10 %, and the city tax of seven nights
    expect(p.after).toMatchObject({
      nightsMinor: 50_000 + 2 * 10_800,
      feesMinor: 6_000,
      cityTaxMinor: 2_800,
      totalMinor: 80_400,
    });
    expect(b.freshMinor).toBe(74_000 - 7_400 + 6_000 + 2_800);
    expect([b.asks, b.canTell]).toEqual(["card", true]);
    const plan = followPlan({ ...b.payment, totalMinor: p.after.totalMinor });
    expect(plan.map((i) => [called(i), i.dueOn, i.amountMinor])).toEqual([
      ["Balance", "2026-10-19", 63_000],
    ]);

    await move(id, "2026-11-02", "2026-11-09", p.nightly);
    expect(stayCost(await stay(id))).toBe(80_400);
    expect(await open(id)).toEqual([["Balance", "2026-10-19", 63_000]]);
    // what the bill shows as off the nights, and what it was before, for the undo
    const was = await run((tx) => rememberDiscount(tx, ORG, id, p.discount));
    expect([was, p.discount]).toEqual([
      null,
      { kind: "weekly", bps: 1000, code: null, amountMinor: 2_400 },
    ]);
    const terms = await run((tx) => new DrizzleTermsRepository(tx, ORG).get(id));
    expect(terms).toMatchObject({ discount: p.discount, fees: b.price.terms!.fees });
  });

  it("counts what was written on the bill by hand, and says who asks the guest for the rest", async () => {
    const id = await book("2026-11-16", "2026-11-18", { token: "tok_visa" });
    await run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      const folio = await billing.ensureFolio(id);
      const line = { kind: "extra", description: "Parking", date: "2026-11-16" } as const;
      await billing.addLine(folio, { ...line, amountMinor: 1_500 });
      await billing.addLine(folio, { ...line, kind: "adjustment", amountMinor: -500 });
      await tx.execute(sql`delete from payment_instrument where booking_id = ${id}`);
    });
    const b = await basis(id, "2026-11-16", "2026-11-19");
    const p = priceStayChange(b.price);
    expect(p.before.totalMinor).toBe(stayCost(await stay(id)));
    expect(p.after.totalMinor).toBe(p.before.totalMinor + 10_000 + 400);
    expect(b.asks).toBe("mail");
    // the total agreed on the phone is everything, the parking too
    const agreed = agreeStayChange(b.price, 30_000)!;
    await move(id, "2026-11-16", "2026-11-19", agreed.nightly);
    expect(stayCost(await stay(id))).toBe(30_000);
  });

  it("tells a guest who asks what one more night adds to everything they pay", async () => {
    // six nights; the seventh earns the week's 10 % on itself, and the city tax of two adults
    const id = await book("2026-12-07", "2026-12-13");
    const say = (body: string) =>
      run(async (tx) => {
        await guestMessage(deps, tx, ORG, id, body);
        const inbox = new DrizzleMessagingRepository(tx, ORG, crypto);
        const thread = (await inbox.threadForBooking(id))!;
        const detail = (await inbox.detail(thread.id, clock.now().toString()))!;
        return answersFor({ tx, orgId: ORG, crypto, clock }, detail);
      });
    const a = await say("Hi! Could we stay one more night?");
    expect(a.stay!.extraNight).toEqual({ free: true, priceMinor: 9_000 + 400 });
    expect(a.draft).toContain("costs €94, taxes and fees included. Shall I add it");
    const b = await basis(id, "2026-12-07", "2026-12-14");
    const p = priceStayChange(b.price);
    expect(p.after.totalMinor - p.before.totalMinor).toBe(9_400);
  });

  it("corrects a night already on the bill, beside its line and once", async () => {
    clock.set("2026-11-23T10:00:00Z");
    const id = await book("2026-11-23", "2026-11-27");
    const close = (date: string) =>
      run((tx) => new DrizzleBillingRepository(tx, ORG).closeDay(propertyId, date));
    const rooms = async () => (await lines(id)).filter(([kind]) => kind === "room");
    await close("2026-11-23");
    await close("2026-11-24");
    clock.set("2026-11-25T10:00:00Z");
    // one night more for the same price: every night is worth €80 now, the two slept ones too
    const b = await basis(id, "2026-11-23", "2026-11-28");
    const p = agreeStayChange(b.price, priceStayChange(b.price).before.totalMinor + 400)!;
    expect(Object.values(p.nightly)).toEqual([8_000, 8_000, 8_000, 8_000, 8_000]);
    await move(id, "2026-11-23", "2026-11-28", p.nightly);
    expect((await rooms()).sort()).toEqual([
      ["room", -2_000, "2026-11-23"],
      ["room", -2_000, "2026-11-24"],
      ["room", 10_000, "2026-11-23"],
      ["room", 10_000, "2026-11-24"],
    ]);
    await run((tx) => followMoney(deps, tx, ORG, id));
    expect(await rooms()).toHaveLength(4);
    for (const date of ["2026-11-25", "2026-11-26", "2026-11-27"]) await close(date);
    const posted = (await rooms()).reduce((n, [, minor]) => n + Number(minor), 0);
    expect(posted).toBe(40_000);
    expect(stayCost(await stay(id))).toBe(p.after.totalMinor);

    // the guest leaves after three nights and pays for three: the last two come off again
    await move(id, "2026-11-23", "2026-11-26", p.nightly);
    expect((await rooms()).reduce((n, [, minor]) => n + Number(minor), 0)).toBe(24_000);
  });
});
