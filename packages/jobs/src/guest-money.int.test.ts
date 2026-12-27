import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  FakeLockProvider,
  FakePaymentProvider,
  Id,
  ingestProperty,
  LocalDate,
  READY_PLANS,
  UnconfiguredPaymentProvider,
  type Crypto,
  type DomainEvent,
  type KeptCardCharge,
  type PaymentIntent,
  type PaymentIntentRequest,
  type PaymentPlan,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleChannelRepository,
  DrizzleGuestMoneyRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  drainOutbox,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import {
  confirmBooking,
  createHold,
  expireHolds,
  guestCancel,
  guestPortal,
  saveHoldGuest,
  type EngineDeps,
} from "./booking-engine.js";
import {
  askDeposit,
  askToPay,
  cancellationToday,
  chargeByHand,
  chargeKeptCard,
  closeDeposit,
  collectPayments,
  finishCancellation,
  finishPayment,
  followStayMoney,
  forgetKeptCard,
  giveBack,
  guestMoneyView,
  guestsOwing,
  noShowToday,
  payByGuest,
  recordPayment,
  staffMoneyView,
  sweepGuestMoney,
  takeDepositInCash,
  writeCancellation,
  writeNoShow,
  type MoneyActor,
  type PayRequest,
} from "./guest-money/index.js";

/**
 * Guest money end to end (spec 08 §8.9, §8.9b; spec 10 §10.4c, §10.4d) against a card processor
 * that loses its answers when told to: what is agreed at the checkout is what is charged, asked
 * for, shown and given back; nobody pays twice; nothing that moved is forgotten.
 */
class Processor extends FakePaymentProvider {
  /** The next calls do what they are asked and then the line breaks: the worst case there is. */
  loseAnswers = 0;
  /** The next calls never arrive. */
  loseCalls = 0;
  calls = 0;
  private async line<T>(work: () => Promise<T>): Promise<T> {
    this.calls++;
    if (this.loseCalls > 0) {
      this.loseCalls--;
      throw new Error("ECONNREFUSED");
    }
    const answer = await work();
    if (this.loseAnswers > 0) {
      this.loseAnswers--;
      throw new Error("ECONNRESET");
    }
    return answer;
  }
  override createIntent(req: PaymentIntentRequest): Promise<PaymentIntent> {
    return this.line(() => super.createIntent(req));
  }
  override chargeKept(req: KeptCardCharge): Promise<PaymentIntent> {
    return this.line(() => super.chargeKept(req));
  }
  override refund(id: string, minor: number, key?: string) {
    return this.line(() => super.refund(id, minor, key));
  }
  override capture(id: string, minor?: number): Promise<PaymentIntent> {
    return this.line(() => super.capture(id, minor));
  }
  /** Everything the guests of this test have been charged, less what went back. */
  get netMinor(): number {
    const taken = [...this.intents.values()].reduce(
      (n, i) =>
        n + (i.status === "succeeded" && i.req.capture !== "manual" ? i.req.amountMinor : 0),
      0,
    );
    const kept = this.keptCharges.reduce((n, c) => n + (c.ok ? c.amountMinor : 0), 0);
    const caught = this.captures.reduce((n, c) => n + c.amountMinor, 0);
    return taken + kept + caught - this.refunds.reduce((n, r) => n + r.amountMinor, 0);
  }
}

let handle: DbHandle;
const ORG = Id.next();
const STAFF: MoneyActor = { type: "user", id: Id.next() };
const log = createLogger({ level: process.env.TEST_LOG ?? "silent", service: "test" });
const clock = new FakeClock("2026-01-10T10:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const channel = new FakeProvider({ seed: 21, rules: [] });
channel.nowSource = () => clock.now().toString();
let payments = new Processor();
let deps: EngineDeps;
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;

const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const money = (tx: Tx) => new DrizzleGuestMoneyRepository(tx, ORG);
const plans = (tx: Tx) => new DrizzlePaymentPlanRepository(tx, ORG);
const at = (iso: string) => clock.set(iso);
const day = (iso: string, days: number) => LocalDate.parse(iso).plusDays(days).toString();

const PLAN: PaymentPlan = {
  id: Id.next(),
  name: "30 % now, the rest 30 days before",
  parts: READY_PLANS.part_now,
  keepCard: true,
  deposit: null,
  currency: "EUR",
  propertyIds: [],
  channels: [],
  enabled: true,
  position: 0,
};
const usePlan = (p: Partial<PaymentPlan>) => run((tx) => plans(tx).save({ ...PLAN, ...p }));

/** Three nights at 100.00, held, with the guest's name on them. */
async function holdFor(
  arrival: string,
  opts: { nights?: number; language?: string } = {},
): Promise<string> {
  const hold = await run((tx) =>
    createHold(deps, tx, ORG, {
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: arrival,
      departureDate: day(arrival, opts.nights ?? 3),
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
      hold.holdId,
      {
        name: "Ana",
        surname: "Silva",
        email: "ana@example.com",
        phone: null,
        language: opts.language ?? "en",
        requests: null,
      },
      false,
    ),
  );
  return hold.holdId;
}

/** A direct booking through the checkout. */
async function book(
  arrival: string,
  opts: { token?: string; nights?: number; language?: string } = {},
): Promise<string> {
  const holdId = await holdFor(arrival, opts);
  const r = await confirmBooking(
    deps,
    ORG,
    { holdId, idempotencyKey: `k-${holdId}`, paymentMethodToken: opts.token ?? "tok_visa" },
    run,
  );
  if (r.state !== "confirmed") throw new Error(`not confirmed: ${JSON.stringify(r)}`);
  return r.bookingId;
}

/** A booking on a channel, read and followed up as the worker does. */
async function bookOn(
  otaName: string,
  arrival: string,
  paymentCollect?: "property" | "ota",
): Promise<{ id: string; ref: string }> {
  const nights = [0, 1, 2].map((n) => day(arrival, n));
  const rev = channel.emitBooking({
    propertyId,
    roomTypeId,
    ratePlanId,
    arrivalDate: arrival,
    departureDate: day(arrival, 3),
    days: Object.fromEntries(nights.map((d) => [d, 10_000])),
    otaName,
    ...(paymentCollect ? { paymentCollect } : {}),
  });
  await follow();
  const [b] = await run((tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select id from booking where channex_booking_id = ${rev.bookingId}`,
    ),
  );
  return { id: b!.id, ref: rev.bookingId };
}

async function follow(): Promise<void> {
  await ingestProperty(
    {
      provider: channel,
      repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
      clock,
      orgId: ORG,
      log,
    },
    propertyId,
    { dedupeKey: `t:${randomBytes(6).toString("hex")}`, requestId: "t" },
  );
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 500),
  );
  for (const e of events)
    if (e.type === "booking.revision_applied") {
      await followStayMoney(deps, e);
      // the queue delivers at least once
      await followStayMoney(deps, e);
    }
}

const view = async (bookingId: string) =>
  (await run((tx) => staffMoneyView(deps, tx, ORG, bookingId)))!;
const pay = (bookingId: string, more: Partial<PayRequest> = {}) =>
  payByGuest(
    deps,
    ORG,
    {
      bookingId,
      purpose: "stay",
      token: "tok_visa",
      returnUrl: "https://pms.example/pay",
      ...more,
    },
    run,
  );
const messages = (bookingId: string) =>
  run((tx) =>
    rawRows<{ body: string; rule: string | null; author: string }>(
      tx,
      sql`select substr(m.body_enc, 3) as body, m.automation_rule_name as rule, m.author_type as author from message m
          join message_thread t on t.id = m.thread_id
          where t.booking_id = ${bookingId} and m.direction = 'outbound' order by m.sent_at, m.id`,
    ),
  );
const lastMessage = async (bookingId: string) => (await messages(bookingId)).at(-1)?.body ?? "";
const lines = async (bookingId: string) =>
  (await view(bookingId)).owed.lines.map((l) => [l.dueOn, l.amountMinor, l.state]);
const only = (n: Partial<Awaited<ReturnType<typeof collectPayments>>>) => ({
  charged: 0,
  refused: 0,
  asked: 0,
  noticed: 0,
  deposits: 0,
  returned: 0,
  ...n,
});
/** Nothing an earlier test left behind may show up in the counts of the next one. */
async function clean(): Promise<void> {
  await run(async (tx) => {
    for (const t of [
      "payment_request",
      "payment_attempt",
      "deposit",
      "payment_schedule",
      "payment_instrument",
      "payment_plan",
      "payment",
      "folio_line",
    ])
      await tx.execute(sql.raw(`delete from ${t}`));
    await tx.execute(sql`update booking set status = 'cancelled', total_amount_minor = 0`);
    await tx.execute(sql`update booking_hold set state = 'released' where state = 'held'`);
    await tx.execute(sql`update availability_day set available = 1, taken = 0`);
    await tx.execute(sql`delete from booking_room_day`);
    await tx.execute(sql`delete from booking_room`);
    await tx.execute(
      sql`update organization set settings = settings - 'payment_reminders' - 'how_to_pay'`,
    );
  });
  payments = new Processor();
  deps.payments = payments;
}

beforeAll(async () => {
  handle = await createTestDb();
  deps = {
    db: handle.db,
    clock,
    crypto,
    log,
    mailer: { send: async () => undefined },
    payments,
    lock: new FakeLockProvider(() => 0.42),
    appUrl: "https://pms.example",
  };
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-gm", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values({
      id: STAFF.id,
      email: "front@example.com",
      name: "Front",
      passwordHash: "x",
      locale: "en",
    });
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
          horizonDays: 400,
          webhookCredentials: async () => ({ token: "tok-gm", secretSealed: "s:x" }),
        },
        { title: "Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  await run(async (tx) => {
    await tx.update(schema.property).set({ state: "live" });
    await tx.execute(sql`update rate_day set values = jsonb_set(values, '{rate}', '10000')`);
    await new DrizzleBookingEngineRepository(tx, ORG, crypto).saveSettings(propertyId, {
      guarantee: { kind: "pay_at_property" },
      taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: 0 },
    });
  });
});
afterAll(() => handle.close());
beforeEach(async () => {
  await clean();
  at("2026-01-10T10:00:00Z");
});

describe("the checkout agrees a plan and keeps the card (spec 10 §10.4c)", () => {
  it("takes the first part now, writes down the rest with its day, and shows both sides the same", async () => {
    await usePlan({});
    const id = await book("2026-04-10");
    const v = await view(id);
    expect(v).toMatchObject({
      balance: { kind: "due", dueMinor: 21_000 },
      billMinor: 30_000,
      paidMinor: 9_000,
      card: { label: "visa •••• 4242", expiry: "12/34" },
      agreed: true,
      plan: null,
      next: {
        amountMinor: 21_000,
        chargeOn: "2026-03-11",
        noticeOn: "2026-03-08",
        askOn: null,
      },
    });
    expect(await lines(id)).toEqual([
      ["2026-01-10", 9_000, "paid"],
      ["2026-03-11", 21_000, "later"],
    ]);
    const guest = (await run((tx) => guestMoneyView(deps, tx, ORG, id)))!;
    expect(guest.owed).toEqual(v.owed);
    expect(guest.balance).toEqual(v.balance);
    expect((await run((tx) => guestPortal(deps, tx, ORG, id)))!.money.owed).toEqual(v.owed);
  });

  it("tells the guest three days before, charges on the day, thanks them, and does each of it once", async () => {
    await usePlan({});
    const id = await book("2026-04-10");
    // before nine in the morning where the property is nobody is written to
    at("2026-03-08T07:30:00Z");
    expect(await collectPayments(deps)).toEqual(only({}));
    at("2026-03-08T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({ noticed: 1 }));
    expect(await collectPayments(deps)).toEqual(only({}));
    expect(await lastMessage(id)).toMatch(/visa •••• 4242/);
    expect(await lastMessage(id)).toMatch(/€210/);
    expect(await lastMessage(id)).toMatch(/https:\/\/pms\.example\/guest\?token=\w+&to=pay/);
    at("2026-03-11T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({ charged: 1 }));
    expect(await collectPayments(deps)).toEqual(only({}));
    expect(payments.keptCharges.map((c) => c.amountMinor)).toEqual([21_000]);
    expect(payments.netMinor).toBe(30_000);
    const v = await view(id);
    expect(v.balance).toEqual({ kind: "paid" });
    expect(v.next).toBeNull();
    expect((await messages(id)).map((m) => [m.author, m.rule])).toEqual([
      ["automation", "payments"],
      ["automation", "payments"],
    ]);
  });

  it("asks for another way to pay in the same minute when the bank refuses, tries again, then leaves it to a person", async () => {
    await usePlan({});
    const id = await book("2026-04-10", { token: "tok_once" });
    at("2026-03-11T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({ refused: 1 }));
    expect(await lastMessage(id)).toMatch(/visa •••• 4242/);
    const told = (await messages(id)).length;
    // an hour later nothing new happens
    at("2026-03-11T11:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({}));
    at("2026-03-12T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({ refused: 1 }));
    expect((await messages(id)).length).toBe(told);
    for (let d = LocalDate.parse("2026-03-13"); d.toString() <= "2026-04-09"; d = d.plusDays(1)) {
      at(`${d.toString()}T10:00:00Z`);
      await collectPayments(deps);
    }
    expect(payments.keptCharges).toHaveLength(6);
    expect((await messages(id)).length).toBe(told + 2);
    const v = await view(id);
    expect(v.next).toMatchObject({ chargeOn: null, askOn: null });
    expect(v.history).toMatchObject({ asks: 3, refusals: 6, lastFailure: "card_declined" });
    // the guest pays with another card and everything is forgotten
    expect(await pay(id)).toMatchObject({ state: "paid", amountMinor: 21_000 });
    expect((await view(id)).history).toMatchObject({ asks: 0, refusals: 0 });
    expect(payments.netMinor).toBe(30_000);
  });

  it("an extra night grows the last payment, a discount shrinks it", async () => {
    await usePlan({});
    const id = await book("2026-04-10");
    await run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      await billing.addLine(await billing.ensureFolio(id), {
        kind: "adjustment",
        description: "Sorry about the lift",
        date: "2026-01-10",
        amountMinor: -5_000,
      });
      await money(tx).refreshAgreement(id, clock.now().toString());
    });
    expect(await lines(id)).toEqual([
      ["2026-01-10", 9_000, "paid"],
      ["2026-03-11", 16_000, "later"],
    ]);
  });

  it("books without a card where none can be charged, and the plan stands all the same", async () => {
    await usePlan({ parts: READY_PLANS.part_now });
    deps.payments = new UnconfiguredPaymentProvider();
    await run((tx) => plans(tx).setHowToPay("IBAN PT50 0000, Casa Lda."));
    const id = await book("2026-04-10");
    const v = await view(id);
    expect(v.online).toBeNull();
    expect(v.howToPay).toBe("IBAN PT50 0000, Casa Lda.");
    expect(v.owed).toMatchObject({ nowMinor: 9_000, laterMinor: 21_000 });
    // the guest is asked, and reads the host's own words on the page the link leads to
    expect(await collectPayments(deps)).toEqual(only({ asked: 1 }));
    // the transfer arrives and is written down at the desk
    await run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      await billing.addPayment(await billing.ensureFolio(id), {
        method: "bank_transfer",
        amountMinor: 9_000,
        state: "captured",
        receivedAt: clock.now().toString(),
      });
      await money(tx).refreshAgreement(id, clock.now().toString());
    });
    expect((await lines(id))[0]).toEqual(["2026-01-10", 9_000, "paid"]);
  });
});

describe("the guest pays from their own page (spec 10 §10.4d)", () => {
  const due = async () => {
    await usePlan({ parts: READY_PLANS.before_arrival, keepCard: false });
    const id = await book("2026-04-10");
    at("2026-03-28T10:00:00Z");
    return id;
  };

  it("is asked when it falls due, three days later and four days after that, then a person takes over", async () => {
    const id = await due();
    at("2026-03-26T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({}));
    const asked: string[] = [];
    for (let d = LocalDate.parse("2026-03-27"); d.toString() <= "2026-04-12"; d = d.plusDays(1)) {
      at(`${d.toString()}T10:00:00Z`);
      if ((await collectPayments(deps)).asked === 1) asked.push(d.toString());
    }
    expect(asked).toEqual(["2026-03-27", "2026-03-30", "2026-04-03"]);
    expect((await view(id)).next).toMatchObject({ amountMinor: 30_000, askOn: null });
    expect(payments.netMinor).toBe(0);
  });

  it("nobody is written to while reminders are off or the listing is silenced", async () => {
    await due();
    await run((tx) => plans(tx).setReminders(false));
    expect(await collectPayments(deps)).toEqual(only({}));
    await run((tx) => plans(tx).setReminders(true));
    await run((tx) =>
      tx.execute(
        sql`update property set settings = settings || '{"automation_kill_switch": true}'`,
      ),
    );
    expect(await collectPayments(deps)).toEqual(only({}));
    await run((tx) =>
      tx.execute(sql`update property set settings = settings - 'automation_kill_switch'`),
    );
    expect(await collectPayments(deps)).toEqual(only({ asked: 1 }));
  });

  it("charges what is due and nothing else, whatever happened before", async () => {
    const id = await due();
    expect(await pay(id, { token: "tok_decline" })).toMatchObject({ state: "declined" });
    expect((await view(id)).balance).toEqual({ kind: "due", dueMinor: 30_000 });
    expect(await pay(id)).toMatchObject({ state: "paid", amountMinor: 30_000 });
    expect(await pay(id)).toEqual({ state: "nothing" });
    expect(payments.netMinor).toBe(30_000);
    const audit = await run((tx) =>
      rawRows<{ action: string; who: string }>(
        tx,
        sql`select action, actor->>'type' as who from audit_log where subject->>'id' = ${id} and action like 'payment:%'`,
      ),
    );
    expect(audit).toEqual([{ action: "payment:capture", who: "guest" }]);
  });

  it("goes through the guest's bank and comes back; a second return changes nothing", async () => {
    const id = await due();
    const r = await pay(id, { token: "tok_3ds" });
    if (r.state !== "action") throw new Error(r.state);
    expect((await view(id)).underWay).toBe(true);
    const back = () => finishPayment(deps, ORG, { bookingId: id, attemptId: r.attemptId }, run);
    expect(await back()).toMatchObject({ state: "paid", amountMinor: 30_000 });
    expect(await back()).toMatchObject({ state: "paid", amountMinor: 30_000 });
    expect((await view(id)).moves).toHaveLength(1);
    // somebody else's booking cannot be asked about with this try
    const other = Id.next();
    expect(
      await finishPayment(deps, ORG, { bookingId: other, attemptId: r.attemptId }, run),
    ).toEqual({ state: "nothing" });
  });

  it("a payment whose answer got lost is found again and never taken twice", async () => {
    const id = await due();
    payments.loseAnswers = 2;
    // the page asks after this try by itself
    expect(await pay(id)).toEqual({ state: "waiting", attemptId: expect.any(String) });
    expect((await view(id)).balance).toEqual({ kind: "due", dueMinor: 30_000 });
    // the guest presses again at once: the payment that went through is found
    expect(await pay(id)).toMatchObject({ state: "paid", amountMinor: 30_000 });
    expect(payments.netMinor).toBe(30_000);
  });

  it("one that never reached the card processor is let go after two minutes", async () => {
    const id = await due();
    payments.loseCalls = 2;
    const first = await pay(id);
    expect(first).toEqual({ state: "waiting", attemptId: expect.any(String) });
    // pressed again: the same try, not a second one
    expect(await pay(id)).toEqual(first);
    clock.advance({ minutes: 3 });
    expect(await sweepGuestMoney(deps)).toMatchObject({ paid: 0, failed: 1 });
    expect(await pay(id)).toMatchObject({ state: "paid" });
    expect(payments.netMinor).toBe(30_000);
  });

  it("the sweep writes down what a guest paid before closing the tab", async () => {
    const id = await due();
    payments.loseAnswers = 2;
    await pay(id);
    clock.advance({ minutes: 3 });
    expect(await sweepGuestMoney(deps)).toMatchObject({ paid: 1 });
    expect(await sweepGuestMoney(deps)).toMatchObject({ paid: 0 });
    expect((await view(id)).balance).toEqual({ kind: "paid" });
  });

  it("two tabs in the same moment take the money once", async () => {
    const id = await due();
    const [a, b] = await Promise.all([pay(id), pay(id)]);
    const states = [a.state, b.state].sort();
    expect(["nothing", "paid", "waiting"]).toContain(states[0]);
    expect(states).toContain("paid");
    expect(payments.netMinor).toBe(30_000);
    expect((await view(id)).moves).toHaveLength(1);
  });

  it("keeps a card at the checkout with nothing to pay yet, and takes the money on its day", async () => {
    await usePlan({ parts: READY_PLANS.before_arrival });
    const id = await book("2026-06-10");
    // nothing has been taken, and the card is there for the 27th
    expect(await view(id)).toMatchObject({
      moves: [],
      paidMinor: 0,
      card: { label: "visa •••• 4242" },
      next: { amountMinor: 30_000, chargeOn: "2026-05-27" },
    });
    expect(payments.netMinor).toBe(0);
    at("2026-05-27T09:00:00Z");
    expect(await collectPayments(deps)).toMatchObject({ charged: 1, asked: 0 });
    expect((await view(id)).balance).toEqual({ kind: "paid" });
    expect(payments.netMinor).toBe(30_000);
  });

  it("a card its bank will not keep stops the booking, and the room stays held for another", async () => {
    await usePlan({ parts: READY_PLANS.before_arrival });
    const hold = await holdFor("2026-06-10");
    const go = (key: string, token: string) =>
      confirmBooking(
        deps,
        ORG,
        { holdId: hold, idempotencyKey: key, paymentMethodToken: token },
        run,
      );
    expect(await go("k-setup-1", "tok_decline")).toMatchObject({ state: "declined" });
    expect(await go("k-setup-2", "tok_visa")).toMatchObject({ state: "confirmed" });
  });

  it("keeps the card for the rest only with the guest's yes, and only while there is a rest", async () => {
    await usePlan({ parts: READY_PLANS.part_now, keepCard: false });
    const id = await book("2026-06-10");
    expect((await view(id)).card).toBeNull();
    at("2026-05-11T10:00:00Z");
    // the last payment: nothing to keep a card for
    expect(await pay(id, { keepCard: true })).toMatchObject({ state: "paid" });
    expect((await view(id)).card).toBeNull();
  });

  it("pays everything at once when the guest wants to", async () => {
    await usePlan({ keepCard: false });
    const id = await book("2026-06-10");
    expect(await pay(id, { all: true })).toMatchObject({ state: "paid", amountMinor: 21_000 });
    expect((await view(id)).balance).toEqual({ kind: "paid" });
  });

  it("staff ask for it with one press, in the guest's language, and never on Airbnb", async () => {
    await usePlan({ keepCard: false });
    const id = await book("2026-06-10", { language: "pt" });
    const r = await run((tx) => askToPay(deps, tx, ORG, { bookingId: id, by: STAFF }));
    expect(r.amountMinor).toBe(21_000);
    expect(await lastMessage(id)).toMatch(/Ana/);
    expect(await lastMessage(id)).toMatch(/210/);
    expect((await messages(id)).at(-1)).toMatchObject({ author: "staff", rule: null });
    const airbnb = await bookOn("Airbnb", "2026-07-10", "property");
    await expect(
      run((tx) => askToPay(deps, tx, ORG, { bookingId: airbnb.id, by: STAFF })),
    ).rejects.toMatchObject({ code: "not_allowed" });
    expect(await view(airbnb.id)).toMatchObject({ canAsk: false, quiet: "channel", next: null });
  });

  it("staff charge the kept card before its day, and the guest gets a receipt", async () => {
    await usePlan({});
    const id = await book("2026-06-10");
    expect(await chargeByHand(deps, ORG, { bookingId: id, by: STAFF }, run)).toMatchObject({
      state: "paid",
      amountMinor: 21_000,
      card: "visa •••• 4242",
    });
    expect((await view(id)).moves.at(-1)).toMatchObject({ amountMinor: 21_000, state: "done" });
    expect(await messages(id)).toHaveLength(1);
    expect(await lastMessage(id)).toMatch(/210/);
  });

  it("a card the guest takes back is never charged again: they are asked instead", async () => {
    await usePlan({});
    const id = await book("2026-06-10");
    const guest: MoneyActor = { type: "guest", id };
    const forget = () => run((tx) => forgetKeptCard(deps, tx, ORG, { bookingId: id, by: guest }));
    expect((await view(id)).card).not.toBeNull();
    expect(await forget()).toBe(true);
    expect(await forget()).toBe(false);
    expect((await view(id)).card).toBeNull();
    await expect(
      chargeKeptCard(deps, ORG, { bookingId: id, by: STAFF }, run),
    ).rejects.toMatchObject({ code: "no_card" });
    at("2026-05-11T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({ asked: 1 }));
  });

  it("a part paid on arrival is never charged or asked for by itself", async () => {
    await usePlan({ parts: READY_PLANS.on_arrival });
    const id = await book("2026-04-10");
    expect((await view(id)).owed).toMatchObject({ nowMinor: 0, onArrivalMinor: 30_000 });
    for (const day of ["2026-04-07", "2026-04-09", "2026-04-10", "2026-04-11", "2026-04-20"]) {
      at(`${day}T10:00:00Z`);
      expect(await collectPayments(deps)).toEqual(only({}));
    }
    expect(await messages(id)).toHaveLength(0);
    // they owe it once they are there, and it is a person's turn
    const [late] = await run((tx) => guestsOwing(deps, tx, ORG));
    expect(late).toMatchObject({ amountMinor: 30_000, turn: "person" });
  });
});

describe("what somebody here was given (spec 08 §8.9)", () => {
  const note = (bookingId: string, more: Partial<Parameters<typeof recordPayment>[3]> = {}) =>
    run((tx) =>
      recordPayment(deps, tx, ORG, {
        bookingId,
        method: "bank_transfer",
        amountMinor: 9_000,
        by: STAFF,
        ...more,
      }),
    );

  it("pays the oldest part first, on the day it came in, and stops the reminders", async () => {
    await usePlan({ keepCard: false, parts: READY_PLANS.part_now });
    const b = await bookOn("Booking.com", "2026-04-10", "property");
    expect(await lines(b.id)).toEqual([
      ["2026-01-10", 9_000, "due"],
      ["2026-03-11", 21_000, "later"],
    ]);
    at("2026-01-14T23:30:00Z");
    await note(b.id, { on: "2026-01-12" });
    expect(await lines(b.id)).toEqual([
      ["2026-01-10", 9_000, "paid"],
      ["2026-03-11", 21_000, "later"],
    ]);
    expect((await view(b.id)).moves).toMatchObject([
      { on: "2026-01-12", method: "bank_transfer", amountMinor: 9_000, state: "done" },
    ]);
    at("2026-01-15T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({}));
    // it was not paid by card, so somebody has to hand it back
    expect((await view(b.id)).back).toMatchObject({ cardMinor: 0, handMinor: 9_000 });
  });

  it("goes on the bill it is for, and never on the bill of another stay", async () => {
    await usePlan({ keepCard: false, parts: READY_PLANS.on_arrival });
    const mine = await book("2026-04-10");
    const other = await book("2026-05-10");
    const bill = await run((tx) => new DrizzleBillingRepository(tx, ORG).ensureFolio(other));
    await expect(note(mine, { folioId: bill })).rejects.toMatchObject({ code: "not_found" });
    await expect(note(mine, { amountMinor: 0 })).rejects.toMatchObject({ code: "amount" });
    await expect(note(mine, { amountMinor: 10.5 })).rejects.toMatchObject({ code: "amount" });
    await note(other, { folioId: bill, amountMinor: 30_000 });
    expect((await view(other)).balance).toEqual({ kind: "paid" });
    expect((await view(mine)).balance).toEqual({ kind: "due", dueMinor: 30_000 });
  });
});

describe("money goes back (spec 08 §8.9)", () => {
  const paid = async () => {
    await usePlan({ parts: READY_PLANS.all_now });
    return book("2026-04-10");
  };
  const back = (id: string, amountMinor: number, lowerPrice = true) =>
    giveBack(
      deps,
      ORG,
      { bookingId: id, amountMinor, reason: "No hot water", lowerPrice, by: STAFF },
      run,
    );

  it("reaches the card it came from and is not owed again", async () => {
    const id = await paid();
    expect(await back(id, 5_000)).toEqual({
      toCardMinor: 5_000,
      byHandMinor: 0,
      refusedMinor: 0,
      discountMinor: 5_000,
    });
    expect(payments.refunds).toMatchObject([{ amountMinor: 5_000 }]);
    const v = await view(id);
    expect(v.balance).toEqual({ kind: "paid" });
    expect(v.billMinor).toBe(25_000);
    expect(v.back).toMatchObject({
      cardMinor: 25_000,
      handMinor: 0,
      from: [{ leftMinor: 25_000, toCard: true, on: "2026-01-10" }],
    });
    // the guest reads the same, with the reason
    const g = (await run((tx) => guestMoneyView(deps, tx, ORG, id)))!;
    expect(g.moves.at(-1)).toMatchObject({ amountMinor: -5_000, reason: "No hot water" });
  });

  it("without lowering the price the guest owes it again, because they will pay another way", async () => {
    const id = await paid();
    await back(id, 5_000, false);
    expect((await view(id)).balance).toEqual({ kind: "due", dueMinor: 5_000 });
  });

  it("cannot be more than was paid, however often it is pressed", async () => {
    const id = await paid();
    await back(id, 20_000);
    await expect(back(id, 20_000)).rejects.toMatchObject({ code: "too_much" });
    expect(payments.netMinor).toBe(10_000);
    const two = await Promise.allSettled([back(id, 10_000), back(id, 10_000)]);
    expect(two.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(payments.netMinor).toBe(0);
  });

  it("one the card processor refuses is still owed to the guest, and says so", async () => {
    const id = await paid();
    payments.refuseRefunds = true;
    expect(await back(id, 5_000)).toMatchObject({ toCardMinor: 0, refusedMinor: 5_000 });
    const v = await view(id);
    expect(v.balance).toEqual({ kind: "back", backMinor: 5_000 });
    expect(v.moves.at(-1)).toMatchObject({ state: "refused" });
    // the guest is not told about our troubles
    const g = (await run((tx) => guestMoneyView(deps, tx, ORG, id)))!;
    expect(g.moves.every((m) => m.state !== "refused")).toBe(true);
    payments.refuseRefunds = false;
    // the second try gives back what is owed; the price is not lowered twice
    expect(await back(id, 5_000)).toMatchObject({ toCardMinor: 5_000, discountMinor: 0 });
    expect((await view(id)).balance).toEqual({ kind: "paid" });
  });

  it("one whose answer got lost is finished by the sweep with the same key, once", async () => {
    const id = await paid();
    payments.loseAnswers = 2;
    expect(await back(id, 5_000)).toMatchObject({ toCardMinor: 5_000 });
    expect((await view(id)).moves.at(-1)).toMatchObject({ state: "sending" });
    clock.advance({ minutes: 3 });
    expect(await sweepGuestMoney(deps)).toMatchObject({ refunds: 1 });
    expect((await view(id)).moves.at(-1)).toMatchObject({ state: "done", amountMinor: -5_000 });
    expect(payments.refunds).toHaveLength(1);
  });

  it("one nobody heard of for a day is handed to a person instead of being sent again", async () => {
    const id = await paid();
    payments.loseAnswers = 2;
    await back(id, 5_000);
    clock.advance({ hours: 21 });
    const calls = payments.calls;
    expect(await sweepGuestMoney(deps)).toMatchObject({ refunds: 0, refusedRefunds: 1 });
    expect(payments.calls).toBe(calls);
    expect((await view(id)).moves.at(-1)).toMatchObject({ state: "refused" });
  });

  it("takes from the card first and leaves the cash for somebody to hand over", async () => {
    await usePlan({ parts: READY_PLANS.part_now });
    const id = await book("2026-04-10");
    await run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      await billing.addPayment(await billing.ensureFolio(id), {
        method: "cash",
        amountMinor: 21_000,
        state: "captured",
        receivedAt: clock.now().toString(),
      });
    });
    expect((await view(id)).back).toMatchObject({ cardMinor: 9_000, handMinor: 21_000 });
    expect(await back(id, 10_000)).toMatchObject({ toCardMinor: 9_000, byHandMinor: 1_000 });
  });

  it("a cancellation gives back what the policy leaves, and the deposit with it", async () => {
    await usePlan({
      parts: READY_PLANS.all_now,
      deposit: { amountMinor: 20_000, opensDaysBefore: 90, returnDaysAfter: 2 },
    });
    const id = await book("2026-04-10");
    expect(await pay(id, { purpose: "deposit" })).toMatchObject({
      state: "paid",
      amountMinor: 20_000,
    });
    expect(payments.netMinor).toBe(50_000);
    const r = await guestCancel(deps, ORG, id, run);
    expect(r).toMatchObject({ feeMinor: 0, refundedMinor: 30_000 });
    expect(payments.netMinor).toBe(0);
    const v = await view(id);
    expect(v.balance).toEqual({ kind: "none" });
    expect(v.deposit).toMatchObject({ state: "returned" });
    expect(await lines(id)).toEqual([]);
  });

  const extra = (id: string, date: string, amountMinor: number, kind = "extra") =>
    run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      await billing.addLine(await billing.ensureFolio(id), {
        kind: kind as "extra",
        description: "Added at the desk",
        date,
        amountMinor,
      });
    });
  const cancel = async (id: string, feeMinor: number) => {
    const written = await run(async (tx) => {
      await tx.execute(sql`update booking set status = 'cancelled' where id = ${id}`);
      return writeCancellation(deps, tx, ORG, { bookingId: id, feeMinor, by: STAFF });
    });
    await finishCancellation(deps, ORG, written, STAFF, run);
  };
  const ending = async (id: string) => (await run((tx) => cancellationToday(deps, tx, ORG, id)))!;
  const roomOf = async (id: string) =>
    (
      await run((tx) =>
        rawRows<{ id: string }>(tx, sql`select id from booking_room where booking_id = ${id}`),
      )
    )[0]!.id;
  const markRoom = async (id: string, state: "checked_in" | "no_show") => {
    const room = await roomOf(id);
    await run((tx) =>
      new DrizzleReservationRepository(tx, ORG, crypto).setStayState(room, state, STAFF.id),
    );
    return room;
  };

  it("what the dialog says a cancellation leaves is what it leaves, extras and discount included", async () => {
    const id = await paid();
    await extra(id, "2026-04-11", 1_200);
    await extra(id, "2026-01-10", -5_000, "adjustment");
    await extra(id, "2026-01-10", 2_000, "damage");
    // free to cancel, and the most a fee can be is the price after the discount
    expect(await ending(id)).toMatchObject({ feeMinor: 0, mostMinor: 25_000, restMinor: 2_000 });
    await cancel(id, 4_000);
    const v = await view(id);
    expect(v.billMinor).toBe(6_000);
    expect(v.balance).toEqual({ kind: "paid" });
    expect(payments.netMinor).toBe(6_000);
    // cancelling twice, or the worker reading the same news, changes nothing
    await cancel(id, 4_000);
    expect((await view(id)).billMinor).toBe(6_000);
  });

  it("a guest who leaves early pays for the nights and the breakfasts they had", async () => {
    const id = await paid();
    await markRoom(id, "checked_in");
    await extra(id, "2026-04-10", 1_200);
    await extra(id, "2026-04-12", 1_200);
    await run((tx) => new DrizzleBillingRepository(tx, ORG).closeDay(propertyId, "2026-04-10"));
    at("2026-04-11T10:00:00Z");
    expect(await ending(id)).toMatchObject({
      feeMinor: 20_000,
      mostMinor: 20_000,
      restMinor: 11_200,
    });
    await cancel(id, 0);
    const v = await view(id);
    expect(v.billMinor).toBe(11_200);
    expect(v.balance).toEqual({ kind: "paid" });
    expect(payments.netMinor).toBe(11_200);
  });

  it("a guest who never came owes the fee and nothing else", async () => {
    const id = await paid();
    await extra(id, "2026-04-11", 1_200);
    at("2026-04-11T10:00:00Z");
    const room = await roomOf(id);
    const terms = (await run((tx) =>
      noShowToday(deps, tx, ORG, { bookingId: id, bookingRoomId: room }),
    ))!;
    expect(terms).toMatchObject({ roomMinor: 30_000, feeMinor: 30_000, restMinor: 0 });
    await markRoom(id, "no_show");
    const { written, over } = await run((tx) =>
      writeNoShow(deps, tx, ORG, {
        bookingId: id,
        bookingRoomId: room,
        roomMinor: terms.roomMinor,
        feeMinor: 10_000,
        by: STAFF,
      }),
    );
    expect(over).toBe(true);
    await finishCancellation(deps, ORG, written, STAFF, run);
    const v = await view(id);
    expect(v.billMinor).toBe(10_000);
    expect(v.balance).toEqual({ kind: "paid" });
    expect(payments.netMinor).toBe(10_000);
  });

  it("a no-show the channel collects for is between the channel and its guest", async () => {
    const b = await bookOn("Booking.com", "2026-04-10", "ota");
    const room = await markRoom(b.id, "no_show");
    expect(
      await run((tx) => noShowToday(deps, tx, ORG, { bookingId: b.id, bookingRoomId: room })),
    ).toBeNull();
    const r = await run((tx) =>
      writeNoShow(deps, tx, ORG, {
        bookingId: b.id,
        bookingRoomId: room,
        roomMinor: 30_000,
        feeMinor: 10_000,
        by: STAFF,
      }),
    );
    expect(r.written).toMatchObject({ cards: [], byHandMinor: 0 });
    expect((await view(b.id)).balance).toEqual({ kind: "ota" });
  });
});

describe("damage deposits (spec 08 §8.9b)", () => {
  const TERMS = { amountMinor: 20_000, opensDaysBefore: 2, returnDaysAfter: 2 };
  const stay = async (nights = 3) => {
    await usePlan({ parts: READY_PLANS.all_now, deposit: TERMS });
    return book("2026-04-10", { nights });
  };
  const close = (id: string, damageMinor: number, reason = "") =>
    closeDeposit(deps, ORG, { bookingId: id, damageMinor, reason, by: STAFF }, run);

  it("is asked for when it can be left, held on the card for a short stay, and let go by itself", async () => {
    const id = await stay(2);
    expect((await view(id)).deposit).toMatchObject({
      state: "asked",
      willBe: "hold",
      open: false,
      opensOn: "2026-04-08",
      returnOn: "2026-04-14",
    });
    await expect(pay(id, { purpose: "deposit" })).rejects.toMatchObject({ code: "deposit_early" });
    at("2026-04-08T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({ deposits: 1 }));
    expect(await collectPayments(deps)).toEqual(only({}));
    at("2026-04-09T10:00:00Z");
    // once more the day before they arrive
    expect(await collectPayments(deps)).toEqual(only({ deposits: 1 }));
    expect(await collectPayments(deps)).toEqual(only({}));
    expect(await pay(id, { purpose: "deposit" })).toMatchObject({ state: "paid" });
    const v = await view(id);
    // a deposit is not a payment for the stay
    expect(v.paidMinor).toBe(20_000);
    expect(v.balance).toEqual({ kind: "paid" });
    expect(v.deposit).toMatchObject({ state: "held", how: "hold", returnOn: "2026-04-14" });
    expect(await pay(id, { purpose: "deposit" })).toEqual({ state: "nothing" });
    at("2026-04-13T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({}));
    at("2026-04-14T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({ returned: 1 }));
    expect(payments.released).toHaveLength(1);
    expect((await view(id)).deposit).toMatchObject({ state: "returned", keptMinor: 0 });
    expect(await lastMessage(id)).toMatch(/200/);
    expect(await collectPayments(deps)).toEqual(only({}));
  });

  it("is charged and refunded when no card hold lasts that long", async () => {
    const id = await stay(10);
    at("2026-04-08T10:00:00Z");
    expect((await view(id)).deposit).toMatchObject({ willBe: "charge" });
    await pay(id, { purpose: "deposit" });
    expect((await view(id)).deposit).toMatchObject({ state: "held", how: "charge" });
    at("2026-04-22T10:00:00Z");
    payments.refuseRefunds = true;
    expect(await collectPayments(deps)).toEqual(only({}));
    // the guest's money is still here, the reason is on the reservation, and tomorrow it is tried again
    expect((await view(id)).deposit).toMatchObject({
      state: "held",
      problem: "refused",
      returnOn: "2026-04-23",
    });
    payments.refuseRefunds = false;
    at("2026-04-23T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({ returned: 1 }));
    expect(payments.refunds.map((r) => r.amountMinor)).toEqual([20_000]);
  });

  it("keeps what the damage cost, with a reason, and gives the rest back", async () => {
    const id = await stay(2);
    at("2026-04-08T10:00:00Z");
    await pay(id, { purpose: "deposit" });
    await expect(close(id, 6_500)).rejects.toMatchObject({ code: "reason" });
    expect(await close(id, 6_500, "Broken lamp")).toEqual({
      state: "part_kept",
      keptMinor: 6_500,
      backMinor: 13_500,
      problem: null,
    });
    expect(payments.captures).toMatchObject([{ amountMinor: 6_500 }]);
    const v = await view(id);
    expect(v.billMinor).toBe(26_500);
    expect(v.balance).toEqual({ kind: "paid" });
    await expect(close(id, 0)).rejects.toMatchObject({ code: "deposit_state" });
  });

  it("puts what the deposit does not cover on the bill", async () => {
    const id = await stay(2);
    at("2026-04-08T10:00:00Z");
    await pay(id, { purpose: "deposit" });
    expect(await close(id, 35_000, "Flooded bathroom")).toMatchObject({
      state: "kept",
      keptMinor: 20_000,
      backMinor: 0,
    });
    expect((await view(id)).balance).toEqual({ kind: "due", dueMinor: 15_000 });
  });

  it("a decision whose answer got lost is finished by the sweep", async () => {
    const id = await stay(10);
    at("2026-04-08T10:00:00Z");
    await pay(id, { purpose: "deposit" });
    payments.loseAnswers = 2;
    expect(await close(id, 5_000, "Lost key")).toMatchObject({ state: "settling" });
    clock.advance({ minutes: 3 });
    expect(await sweepGuestMoney(deps)).toMatchObject({ deposits: 1 });
    expect((await view(id)).deposit).toMatchObject({ state: "part_kept", keptMinor: 5_000 });
    expect(payments.refunds.map((r) => r.amountMinor)).toEqual([15_000]);
  });

  it("in cash is given back by whoever has it", async () => {
    const id = await stay(2);
    await run((tx) => takeDepositInCash(deps, tx, ORG, { bookingId: id, by: STAFF }));
    at("2026-04-20T10:00:00Z");
    expect(await collectPayments(deps)).toEqual(only({}));
    expect(await close(id, 0)).toMatchObject({ state: "returned", backMinor: 20_000 });
    expect(payments.calls).toBe(1);
  });

  it("is never asked of an Airbnb guest", async () => {
    await usePlan({ parts: READY_PLANS.all_now, deposit: TERMS, channels: ["airbnb"] });
    const b = await bookOn("Airbnb", "2026-07-10");
    expect((await view(b.id)).deposit).toBeNull();
    await expect(
      run((tx) => askDeposit(deps, tx, ORG, { bookingId: b.id, terms: TERMS, by: STAFF })),
    ).rejects.toMatchObject({ code: "not_allowed" });
  });
});

describe("bookings from channels follow their plan (spec 10 §10.4c)", () => {
  it("only where the guest pays the host, and only once", async () => {
    await usePlan({ parts: READY_PLANS.part_now });
    const here = await bookOn("Booking.com", "2026-04-10", "property");
    expect(await lines(here.id)).toEqual([
      ["2026-01-10", 9_000, "due"],
      ["2026-03-11", 21_000, "later"],
    ]);
    const there = await bookOn("Booking.com", "2026-05-10", "ota");
    expect(await lines(there.id)).toEqual([]);
    expect((await view(there.id)).balance).toEqual({ kind: "ota" });
    // nobody knows who collects: the guest is not asked for money they may have paid already
    const unclear = await bookOn("Expedia", "2026-06-10");
    expect(await lines(unclear.id)).toEqual([]);
  });

  it("a change of dates and price is worked through the agreement, a cancellation ends it", async () => {
    await usePlan({
      parts: READY_PLANS.part_now,
      deposit: { amountMinor: 10_000, opensDaysBefore: 3, returnDaysAfter: 2 },
    });
    const b = await bookOn("Booking.com", "2026-04-10", "property");
    channel.modifyBooking(b.ref, {
      departureDate: "2026-04-14",
      days: Object.fromEntries(
        ["2026-04-10", "2026-04-11", "2026-04-12", "2026-04-13"].map((d) => [d, 10_000]),
      ),
    });
    await follow();
    expect(await lines(b.id)).toEqual([
      ["2026-01-10", 12_000, "due"],
      ["2026-03-11", 28_000, "later"],
    ]);
    await run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      await billing.addLine(await billing.ensureFolio(b.id), {
        kind: "extra",
        description: "Airport transfer",
        date: "2026-04-10",
        amountMinor: 3_500,
      });
    });
    channel.cancelBooking(b.ref);
    await follow();
    expect(await lines(b.id)).toEqual([]);
    const v = await view(b.id);
    // the transfer nobody will drive is off the bill too
    expect(v.balance).toEqual({ kind: "none" });
    expect(v.deposit).toMatchObject({ state: "waived" });
    expect(v.next).toBeNull();
    expect(await collectPayments(deps)).toEqual(only({}));
  });

  it("stays a channel hands over when it is connected were agreed long ago: nobody is asked again", async () => {
    await usePlan({ parts: READY_PLANS.part_now });
    await run(async (tx) => {
      const channels = new DrizzleChannelRepository(tx, ORG);
      const id = Id.next();
      await channels.insertConnection({ id, propertyId, adapterCode: "Agoda", settings: {} });
      await tx.execute(
        sql`update channel_connection set created_at = '2026-01-10T09:00:00Z' where id = ${id}`,
      );
    });
    const old = await bookOn("Agoda", "2026-04-10", "property");
    expect(await lines(old.id)).toEqual([]);
    // two days later a guest books there: that one is new
    at("2026-01-12T10:00:00Z");
    const fresh = await bookOn("Agoda", "2026-05-10", "property");
    expect(await lines(fresh.id)).toHaveLength(2);
  });
});

describe("a paid checkout never ends in nothing (spec 10 §10.4)", () => {
  it("gives the money back at once when the room is really gone, and never books it afterwards", async () => {
    await usePlan({ parts: READY_PLANS.all_now });
    const hold = await run((tx) =>
      createHold(deps, tx, ORG, {
        propertyId,
        roomTypeId,
        ratePlanId,
        arrivalDate: "2026-04-10",
        departureDate: "2026-04-13",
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
    // the hold runs out while the guest is with their bank, and the room is sold elsewhere
    clock.advance({ minutes: 16 });
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = jsonb_set(values, '{stopSell}', 'true') where date between '2026-04-10' and '2026-04-12'`,
      ),
    );
    await expect(
      confirmBooking(
        deps,
        ORG,
        {
          holdId: hold.holdId,
          idempotencyKey: `k-${hold.holdId}`,
          paymentMethodToken: "tok_visa",
        },
        run,
      ),
    ).rejects.toMatchObject({ code: "paid_back" });
    expect(payments.netMinor).toBe(0);
    await expireHolds(deps);
    const [n] = await run((tx) =>
      rawRows<{ n: number }>(tx, sql`select count(*)::int as n from booking where status = 'new'`),
    );
    expect(n?.n).toBe(0);
    await run((tx) =>
      tx.execute(sql`update rate_day set values = jsonb_set(values, '{stopSell}', 'false')`),
    );
  });
});
