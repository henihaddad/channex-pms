import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  directBookingChange,
  FakeClock,
  FakePaymentProvider,
  Id,
  LocalDate,
  type Crypto,
  type DepositTerms,
  type Mailer,
  type PaymentProvider,
  type StuckStep,
} from "@pms/core";
import {
  asSystem,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleBookingRepository,
  DrizzleDepositRepository,
  DrizzlePaymentAttemptRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePaymentScheduleRepository,
  DrizzlePropertyRepository,
  DrizzleTermsRepository,
  paymentByLink,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
  type Deposit,
} from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { createLogger } from "@pms/runtime";
import {
  applyDirectRevision,
  cancelStay,
  createHold,
  enableDirectChannel,
  guestPortal,
  saveHoldGuest,
  type EngineDeps,
} from "./booking-engine.js";
import { stayCost } from "./booking-money.js";
import { confirmBooking } from "./checkout.js";
import {
  askDeposit,
  askForDeposit,
  closeDeposit,
  collectDeposits,
  depositByHand,
  depositFromCard,
  depositLink,
  depositPage,
  leaveDeposit,
  moveReturn,
  seeToDeposit,
  settleDeposits,
  waiveDeposit,
} from "./deposits.js";
import { guestPaymentStats } from "./financial-overview.js";
import { paymentPage } from "./payments.js";
import { sweepPayments } from "./payments-sweep.js";
import { HostedPayments } from "./testing/hosted-payments.js";

/**
 * Damage deposits (spec 08 §8.9b): a guest leaves one before they arrive, blocked on a card or taken
 * and given back; it goes back by itself in the evening of its day, unless somebody kept what the
 * damage cost. It is never a part of what the stay costs.
 */
let handle: DbHandle;
const ORG = Id.next();
const MAYA = Id.next();
const START = "2026-03-02T10:00:00Z";
const clock = new FakeClock(START);
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const mails: Array<Parameters<Mailer["send"]>[0]> = [];
let cards: FakePaymentProvider;
let deps: EngineDeps & { appUrl: string };
let place: { property: string; room: string; plan: string };
const run = <T>(fn: Parameters<typeof asSystem<T>>[2]) => asSystem(handle.db, ORG, fn);
/** At a host with this processor. */
const at = (payments: PaymentProvider) => ({ ...deps, payments });

const PLAN = Id.next();
const NOW = Id.next();
const LATER = Id.next();
/** Half now and the rest two weeks before, with a deposit of €200 against damage. */
const housePlan = (p: { keepCard?: boolean; deposit?: DepositTerms | null } = {}) =>
  run((tx) =>
    new DrizzlePaymentPlanRepository(tx, ORG).save({
      id: PLAN,
      name: "House plan",
      parts: [
        {
          id: NOW,
          trigger: "confirmation",
          offsetDays: 0,
          amount: { kind: "percent", percentBps: 5000 },
        },
        { id: LATER, trigger: "before_arrival", offsetDays: 14, amount: { kind: "remainder" } },
      ],
      keepCard: p.keepCard ?? false,
      deposit:
        p.deposit === undefined
          ? { amountMinor: 20_000, opensDaysBefore: 2, returnDaysAfter: 1 }
          : p.deposit,
      currency: "EUR",
      propertyIds: [],
      channels: ["direct"],
      enabled: true,
      position: 0,
    }),
  );

/** A guest books on the site; a night costs €100. */
async function book(
  arrival: string,
  nights: number,
  opts: { token?: string; payments?: PaymentProvider } = {},
): Promise<{ id: string; deposit: Deposit }> {
  const d = at(opts.payments ?? cards);
  const departure = LocalDate.parse(arrival).plusDays(nights).toString();
  const hold = await run((tx) =>
    createHold(d, tx, ORG, {
      propertyId: place.property,
      roomTypeId: place.room,
      ratePlanId: place.plan,
      arrivalDate: arrival,
      departureDate: departure,
      adults: 2,
      children: 0,
      childAges: [],
      pets: 0,
      extras: [],
      promoCode: null,
      locale: "en",
    }),
  );
  const who = { name: "Ana", surname: "Silva", email: "ana@example.com", phone: null };
  await run((tx) =>
    saveHoldGuest(d, tx, ORG, hold.holdId, { ...who, language: "en", requests: null }, false),
  );
  const r = await confirmBooking(
    d,
    ORG,
    { holdId: hold.holdId, paymentMethodToken: opts.token ?? "tok_visa" },
    run,
  );
  if (r.state !== "confirmed") throw new Error(r.state);
  mails.length = 0;
  return { id: r.bookingId, deposit: (await deposits(r.bookingId))[0]! };
}

const deposits = (bookingId: string) =>
  run((tx) => new DrizzleDepositRepository(tx, ORG).list(bookingId));
const read = (id: string) =>
  run((tx) => new DrizzleDepositRepository(tx, ORG).get(id)).then((d) => d!);
const stay = (bookingId: string) =>
  run((tx) => new DrizzleTermsRepository(tx, ORG).stay(bookingId)).then((s) => s!);
const letters = () => mails.map((m) => m.template);
/** So late, where the place is; Lisbon is an hour ahead from the end of March. */
const on = (day: string, time = "10:00") => clock.set(`${day}T${time}:00Z`);
const leave = (id: string, token: string | null = "tok_visa", payments: PaymentProvider = cards) =>
  leaveDeposit(
    at(payments),
    ORG,
    id,
    { paymentMethodToken: token, keepCard: false, returnUrl: "https://pms.example/pay/x" },
    run,
  );
const settle = (id: string, damageMinor: number, reason = "", payments: PaymentProvider = cards) =>
  closeDeposit(at(payments), ORG, { id, damageMinor, reason, by: MAYA }, run);
const bill = (bookingId: string) =>
  run(async (tx) => {
    const folios = await new DrizzleBillingRepository(tx, ORG).foliosForBooking(bookingId);
    return {
      damage: folios.flatMap((f) =>
        f.lines.filter((l) => l.kind === "damage").map((l) => [l.amountMinor, l.description]),
      ),
      payments: folios.flatMap((f) => f.payments.map((p) => [p.amountMinor, p.state, p.reason])),
    };
  });

beforeAll(async () => {
  handle = await createTestDb();
  deps = {
    db: handle.db,
    clock,
    crypto,
    log: createLogger({ level: "silent", service: "test" }),
    mailer: { send: async (m) => void mails.push(m) },
    payments: new FakePaymentProvider(),
    appUrl: "https://pms.example",
  };
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-deposits", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values({ id: MAYA, email: "maya@example.com", name: "Maya" });
  });
  await run(async (tx) => {
    const made = await createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 400,
        webhookCredentials: async () => ({ token: "tok-deposits", secretSealed: "s:x" }),
      },
      { title: "Alfama Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    );
    if (!made.ok) throw made.error;
    place = {
      property: made.value.property.id,
      room: made.value.roomTypes[0]!.id,
      plan: made.value.ratePlans[0]!.id,
    };
    await tx.update(schema.property).set({ state: "live" });
    await tx.execute(sql`update rate_day set values = jsonb_build_object('rate', 10000)`);
    await new DrizzleBookingEngineRepository(tx, ORG, crypto).saveSettings(place.property, {
      guarantee: { kind: "pay_at_property" },
      taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: 7 },
    });
    await enableDirectChannel(deps, tx, ORG, place.property, true);
  });
});
afterAll(() => handle.close());
beforeEach(async () => {
  mails.length = 0;
  cards = new FakePaymentProvider();
  deps = { ...deps, payments: cards };
  clock.set(START);
  // what the test before this one left is over
  await run((tx) =>
    tx.execute(
      sql`update deposit set state = 'returned', damage_minor = 0, kept_minor = 0 where state in ('asked', 'held', 'settling')`,
    ),
  );
  await housePlan();
});

describe("a deposit the guest leaves on its page", () => {
  it("is asked for beside the price, on the first day they can leave it, and blocked on their card", async () => {
    const { id, deposit } = await book("2026-03-20", 3);
    expect(deposit).toMatchObject({
      state: "asked",
      amountMinor: 20_000,
      createdBy: null,
      returnOn: "2026-03-24",
      comes: true,
    });
    // the price is the nights alone, and half of it is paid
    expect([stayCost(await stay(id)), (await stay(id)).receivedMinor]).toEqual([30_000, 15_000]);

    // two days too early, and then too early in the morning
    on("2026-03-17");
    expect(await collectDeposits(deps)).toEqual({ held: 0, refused: 0, asked: 0 });
    expect(await leave(deposit.id)).toEqual({ state: "closed" });
    on("2026-03-18", "07:30");
    expect((await collectDeposits(deps)).asked).toBe(0);
    on("2026-03-18", "09:00");
    expect((await collectDeposits(deps)).asked).toBe(1);
    expect((await collectDeposits(deps)).asked).toBe(0);
    const url = mails[0]!.params.url!;
    expect(mails).toMatchObject([
      {
        template: "deposit_due",
        to: "ana@example.com",
        params: { amount: "€200.00", how: "hold", returnOn: "2026-03-24" },
      },
    ]);
    // the address opens the page of this deposit, the same one each time
    expect(await run((tx) => depositLink(deps, tx, ORG, deposit.id))).toBe(url);
    const token = url.split("/pay/")[1]!;
    expect(
      await withoutTenant(handle.db, (tx) => paymentByLink(tx, crypto.sha256Hex(token))),
    ).toEqual({ kind: "deposit", id: deposit.id, orgId: ORG, bookingId: id });
    expect(await run((tx) => depositPage(deps, tx, ORG, deposit.id))).toMatchObject({
      state: "open",
      how: "hold",
      amountMinor: 20_000,
      returnOn: "2026-03-24",
      property: { title: "Alfama Loft" },
    });

    expect(await leave(deposit.id)).toEqual({ state: "paid" });
    expect(await read(deposit.id)).toMatchObject({
      state: "held",
      how: "hold",
      method: "card",
      holdsUntil: "2026-03-24",
      providerRef: [...cards.intents.keys()].at(-1),
    });
    expect([...cards.intents.values()].at(-1)).toMatchObject({
      status: "requires_capture",
      req: { amountMinor: 20_000, capture: "manual" },
    });
    expect(letters()).toEqual(["deposit_due", "deposit_held"]);
    // money of a guest is nobody's income, and the page they open twice takes nothing twice
    expect((await stay(id)).receivedMinor).toBe(15_000);
    expect(await leave(deposit.id)).toEqual({ state: "paid" });
    expect(cards.intents.size).toBe(2);
    expect((await run((tx) => guestPaymentStats(deps, tx, ORG))).held).toEqual([
      { currency: "EUR", minor: 20_000 },
    ]);

    // it goes back by itself in the evening of its day
    on("2026-03-24", "17:00");
    expect(await settleDeposits(deps)).toEqual({ settled: 0 });
    on("2026-03-24", "18:00");
    expect(await settleDeposits(deps)).toEqual({ settled: 1 });
    expect(cards.released).toHaveLength(1);
    expect(await read(deposit.id)).toMatchObject({ state: "returned", keptMinor: 0 });
    expect(letters()).toEqual(["deposit_due", "deposit_held", "deposit_settled"]);
    expect(mails.at(-1)!.params).not.toHaveProperty("kept");
    expect(await settleDeposits(deps)).toEqual({ settled: 0 });
    expect(await bill(id)).toEqual({ damage: [], payments: [[15_000, "captured", undefined]] });
  });

  it("reminds them once more the day before they arrive, and then leaves them alone", async () => {
    await book("2026-03-27", 2);
    for (const day of ["2026-03-25", "2026-03-26", "2026-03-27"]) {
      on(day);
      await collectDeposits(deps);
      await collectDeposits(deps);
    }
    expect(letters()).toEqual(["deposit_due", "deposit_due"]);
    expect(mails.map((m) => m.params.reminder)).toEqual([undefined, "1"]);
  });

  it("is taken and given back for a stay longer than a bank blocks an amount", async () => {
    const { id, deposit } = await book("2026-04-02", 9);
    on("2026-03-31");
    await collectDeposits(deps);
    expect(mails[0]!.params).toMatchObject({ how: "charge", returnOn: "2026-04-12" });
    expect(await leave(deposit.id)).toEqual({ state: "paid" });
    expect(await read(deposit.id)).toMatchObject({
      state: "held",
      how: "charge",
      holdsUntil: null,
    });
    // the money is here, and still not the host's
    expect((await stay(id)).receivedMinor).toBe(45_000);
    on("2026-04-12", "17:00");
    expect(await settleDeposits(deps)).toEqual({ settled: 1 });
    expect(cards.refunds).toMatchObject([{ amountMinor: 20_000 }]);
    expect(await read(deposit.id)).toMatchObject({ state: "returned" });
  });

  it("is taken and given back where the card processor has a page of its own", async () => {
    const pages = new HostedPayments();
    await run((tx) =>
      new DrizzlePaymentPlanRepository(tx, ORG).save({
        id: PLAN,
        name: "House plan",
        parts: [
          { id: NOW, trigger: "before_arrival", offsetDays: 0, amount: { kind: "remainder" } },
        ],
        keepCard: false,
        deposit: { amountMinor: 20_000, opensDaysBefore: 2, returnDaysAfter: 1 },
        currency: "EUR",
        propertyIds: [],
        channels: ["direct"],
        enabled: true,
        position: 0,
      }),
    );
    const { deposit } = await book("2026-04-14", 2, { payments: pages });
    on("2026-04-13");
    expect(await leave(deposit.id, null, pages)).toMatchObject({ state: "requires_action" });
    // they close the window after paying: the sweep hears of it
    pages.pay(pages.last);
    clock.advance({ minutes: 5 });
    await sweepPayments(at(pages));
    expect(await read(deposit.id)).toMatchObject({ state: "held", how: "charge" });
    on("2026-04-17", "17:30");
    await settleDeposits(at(pages));
    expect(pages.refunds).toMatchObject([{ amountMinor: 20_000 }]);
    expect(await read(deposit.id)).toMatchObject({ state: "returned" });
  });

  it("is asked for in the host's own words where no card can be charged, and waits for a person", async () => {
    const none = { kind: "unconfigured" } as unknown as PaymentProvider;
    const { id, deposit } = await book("2026-04-19", 2);
    on("2026-04-17");
    expect(await askForDeposit(at(none), ORG, deposit.id, run)).toBe("no_way");
    await run((tx) =>
      new DrizzlePaymentPlanRepository(tx, ORG).setHowToPay("Cash at the door, please."),
    );
    expect(await collectDeposits(at(none))).toMatchObject({ asked: 1 });
    await run((tx) => new DrizzlePaymentPlanRepository(tx, ORG).setHowToPay(""));
    expect(mails[0]!.params).toMatchObject({ how: "hand", howToPay: "Cash at the door, please." });
    expect(mails[0]!.params).not.toHaveProperty("url");

    expect(await run((tx) => depositByHand(deps, tx, ORG, deposit.id, "cash"))).toBe(true);
    expect(await run((tx) => depositByHand(deps, tx, ORG, deposit.id, "cash"))).toBe(false);
    expect(await read(deposit.id)).toMatchObject({ state: "held", how: "hand", method: "cash" });
    // nobody but the host can hand it back
    on("2026-04-30");
    expect(await settleDeposits(deps)).toEqual({ settled: 0 });
    mails.length = 0;
    expect(await settle(deposit.id, 0)).toMatchObject({ state: "returned", backMinor: 20_000 });
    expect(mails).toEqual([]);
    expect((await bill(id)).payments).toHaveLength(1);
  });
});

describe("the card the guest left when they booked", () => {
  it("is blocked by itself, as late as it takes for the block to last", async () => {
    await housePlan({ keepCard: true });
    const { id, deposit } = await book("2026-05-05", 3);
    const open = await run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).list(id));
    // whoever leaves a card is told what else it is for
    expect((await run((tx) => paymentPage(deps, tx, ORG, open.at(-1)!.id)))?.deposit).toMatchObject(
      { amountMinor: 20_000, how: "hold", opensOn: "2026-05-05" },
    );
    on("2026-05-03");
    expect(await collectDeposits(deps)).toEqual({ held: 0, refused: 0, asked: 0 });
    // by day, where the place is: their bank may want a word with them
    on("2026-05-05", "06:00");
    expect(await collectDeposits(deps)).toEqual({ held: 0, refused: 0, asked: 0 });
    on("2026-05-05", "08:00");
    expect(await collectDeposits(deps)).toEqual({ held: 1, refused: 0, asked: 0 });
    // four days on a card whose owner is not there
    expect(await read(deposit.id)).toMatchObject({ state: "held", holdsUntil: "2026-05-09" });
    expect(letters()).toEqual(["deposit_held"]);
  });

  it("is tried once: when the bank says no, the guest gets the link", async () => {
    await housePlan({ keepCard: true });
    const { deposit } = await book("2026-05-10", 3, { token: "tok_later" });
    on("2026-05-10", "08:00");
    expect(await collectDeposits(deps)).toEqual({ held: 0, refused: 1, asked: 0 });
    expect(await read(deposit.id)).toMatchObject({ state: "asked", lastError: "card_declined" });
    on("2026-05-10", "08:15");
    expect(await collectDeposits(deps)).toEqual({ held: 0, refused: 0, asked: 1 });
    expect(mails).toMatchObject([{ template: "deposit_due", params: { refused: "1" } }]);
    // they leave it with another card
    expect(await leave(deposit.id)).toEqual({ state: "paid" });
    expect(await read(deposit.id)).toMatchObject({ state: "held", lastError: null });
  });

  it("is never blocked for more than its owner agreed to; one of the team can take it earlier", async () => {
    await housePlan({ keepCard: true });
    const { id, deposit } = await book("2026-05-15", 3);
    const terms = { amountMinor: 50_000, opensDaysBefore: 2, returnDaysAfter: 1 };
    expect(
      await run((tx) => askDeposit(deps, tx, ORG, { bookingId: id, terms, by: MAYA })),
    ).toEqual({ id: deposit.id });
    on("2026-05-15");
    expect(await collectDeposits(deps)).toEqual({ held: 0, refused: 0, asked: 1 });

    clock.set(START);
    const other = await book("2026-05-20", 3);
    on("2026-05-15");
    // the guest has to wait for its days; whoever is asked on the phone need not
    expect(await leave(other.deposit.id)).toEqual({ state: "closed" });
    expect(await depositFromCard(deps, ORG, other.deposit.id, run, MAYA)).toEqual({
      state: "paid",
    });
    // nine days until it goes back: too long for a block
    expect(await read(other.deposit.id)).toMatchObject({ state: "held", how: "charge" });
  });
});

describe("giving it back, or keeping what the damage cost", () => {
  /** A deposit that is left, on the last day of a stay of three nights. */
  async function left(arrival: string, nights = 3) {
    const b = await book(arrival, nights);
    on(LocalDate.parse(arrival).minusDays(1).toString());
    expect(await leave(b.deposit.id)).toEqual({ state: "paid" });
    on(LocalDate.parse(arrival).plusDays(nights).toString());
    mails.length = 0;
    return { ...b, ref: (await read(b.deposit.id)).providerRef! };
  }

  it("keeps a part of a block: the damage and its payment stand on the bill, and the guest reads why", async () => {
    const { id, deposit, ref } = await left("2026-06-01");
    expect(await settle(deposit.id, 4_500)).toBeNull();
    expect(await settle(deposit.id, 4_500, "The lamp in the bedroom")).toEqual({
      state: "part_kept",
      keptMinor: 4_500,
      backMinor: 15_500,
      problem: null,
    });
    expect(cards.captures).toEqual([{ intentId: ref, amountMinor: 4_500 }]);
    expect(await bill(id)).toEqual({
      damage: [[4_500, "The lamp in the bedroom"]],
      payments: [
        [15_000, "captured", undefined],
        [4_500, "captured", "The lamp in the bedroom"],
      ],
    });
    // what is still to pay for the stay is what it was
    expect(
      (await run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).list(id)))
        .filter((p) => p.state === "scheduled")
        .map((p) => p.amountMinor),
    ).toEqual([15_000]);
    expect(mails).toMatchObject([
      {
        template: "deposit_settled",
        params: { kept: "€45.00", back: "€155.00", reason: "The lamp in the bedroom", how: "hold" },
      },
    ]);
    // a second press of the button, and the evening of its day, find nothing left to do
    expect(await settle(deposit.id, 4_500, "again")).toBeNull();
    on("2026-06-05", "18:00");
    expect(await settleDeposits(deps)).toEqual({ settled: 0 });
  });

  it("puts damage above the deposit on the bill, and asks nobody for the rest by itself", async () => {
    const { id, deposit } = await left("2026-06-06");
    expect(await settle(deposit.id, 25_000, "The sofa")).toMatchObject({
      state: "kept",
      backMinor: 0,
    });
    const s = await stay(id);
    expect([s.damageMinor, s.fromDepositMinor]).toEqual([25_000, 20_000]);
    // €300 of nights and €250 of damage, €150 and €200 of it paid
    expect(stayCost(s) - s.receivedMinor).toBe(20_000);
    expect(
      (await run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).list(id)))
        .filter((p) => p.state === "scheduled")
        .map((p) => p.amountMinor),
    ).toEqual([15_000]);
    expect(mails[0]!.params).not.toHaveProperty("back");
  });

  it("keeps the damage on the bill when the bank had let go of the block", async () => {
    const { id, deposit, ref } = await left("2026-06-11");
    // the block lapsed at the bank
    cards.intents.get(ref)!.status = "failed";
    expect(await settle(deposit.id, 3_000, "A broken chair")).toMatchObject({
      state: "lapsed",
      keptMinor: 0,
    });
    expect(await bill(id)).toEqual({
      damage: [[3_000, "A broken chair"]],
      payments: [[15_000, "captured", undefined]],
    });
    expect(mails).toEqual([]);
    // and where nothing is kept, a block that is gone is one that is given back
    const other = await left("2026-06-16");
    cards.intents.get(other.ref)!.status = "failed";
    expect(await settle(other.deposit.id, 0)).toMatchObject({ state: "returned", problem: null });
  });

  it("asks again every day while the processor refuses, until somebody has given it back another way", async () => {
    const { id, deposit } = await left("2026-06-21", 7);
    cards.refuseRefunds = "refused";
    expect(await settle(deposit.id, 5_000, "The blinds")).toEqual({
      state: "settling",
      keptMinor: 5_000,
      backMinor: 15_000,
      problem: "refused",
    });
    // nothing is on the bill and nobody is told before it is done
    expect((await bill(id)).damage).toEqual([]);
    expect(mails).toEqual([]);
    clock.advance({ hours: 1 });
    expect(await settleDeposits(deps)).toEqual({ settled: 0 });
    expect((await run((tx) => guestPaymentStats(deps, tx, ORG))).heldCount).toBeGreaterThan(0);

    clock.advance({ hours: 20 });
    cards.refuseRefunds = false;
    expect(await settleDeposits(deps)).toEqual({ settled: 1 });
    expect(cards.refunds).toMatchObject([{ amountMinor: 15_000 }]);
    expect(await read(deposit.id)).toMatchObject({ state: "part_kept", lastError: null });
    expect((await bill(id)).damage).toEqual([[5_000, "The blinds"]]);

    const other = await left("2026-07-01", 7);
    // it is not theirs to finish while nobody has refused anything
    const see = (step: StuckStep) => seeToDeposit(deps, ORG, { id: other.deposit.id, step }, run);
    expect(await see("byHand")).toEqual({ state: "closed" });
    cards.refuseRefunds = "refused";
    await settle(other.deposit.id, 0);
    expect(await see("again")).toEqual({ state: "refused", why: "other" });
    mails.length = 0;
    expect(await see("byHand")).toEqual({ state: "done" });
    expect(await read(other.deposit.id)).toMatchObject({ state: "returned", lastError: null });
    expect(mails.map((m) => m.template)).toEqual(["deposit_settled"]);
  });

  it("finishes by itself when an answer got lost, and pays nothing twice", async () => {
    const { deposit } = await left("2026-07-10", 7);
    cards.loseAnswers = 2;
    expect(await settle(deposit.id, 0)).toMatchObject({ state: "settling", problem: null });
    clock.advance({ minutes: 2 });
    expect(await settleDeposits(deps)).toEqual({ settled: 1 });
    expect(cards.refunds).toHaveLength(1);

    // nobody answers for most of a day: another request might pay it twice, so a person looks
    const other = await left("2026-07-20", 7);
    cards.unreachable = 1_000;
    await settle(other.deposit.id, 0);
    clock.advance({ hours: 21 });
    await settleDeposits(deps);
    expect(await read(other.deposit.id)).toMatchObject({
      state: "settling",
      lastError: "no answer",
    });
    cards.unreachable = 0;
    clock.advance({ hours: 21 });
    await settleDeposits(deps);
    expect(cards.refunds).toHaveLength(1);
    const see = (step: StuckStep) => seeToDeposit(deps, ORG, { id: other.deposit.id, step }, run);
    expect(await see("again")).toEqual({ state: "closed" });
    expect(await see("notGone")).toEqual({ state: "open" });
    expect(await see("again")).toEqual({ state: "done" });
    expect(cards.refunds).toHaveLength(2);
    expect(await read(other.deposit.id)).toMatchObject({ state: "returned" });
  });

  it("can wait for another day, but a block no longer than the bank keeps it", async () => {
    const { deposit } = await left("2026-08-01", 2);
    const move = (day: string) => run((tx) => moveReturn(deps, tx, ORG, deposit.id, day));
    expect((await read(deposit.id)).holdsUntil).toBe("2026-08-06");
    expect(await move("2026-08-02")).toBe("past");
    expect(await move("2026-08-07")).toBe("bank");
    expect(await move("2026-08-06")).toBe("ok");
    on("2026-08-05", "20:00");
    expect(await settleDeposits(deps)).toEqual({ settled: 0 });
    on("2026-08-06", "17:00");
    expect(await settleDeposits(deps)).toEqual({ settled: 1 });
    expect(await move("2026-08-07")).toBe("closed");
  });
});

describe("a stay that changes", () => {
  it("nobody waits for the deposit of a cancelled stay, and one that is left goes back at once", async () => {
    const cancel = (bookingId: string) =>
      run((tx) =>
        cancelStay(deps, tx, ORG, bookingId, {
          feeMinor: 0,
          goneMinor: 0,
          today: clock.today("Europe/Lisbon").toString(),
          reason: "test",
        }),
      );
    const asked = await book("2026-09-01", 3);
    await cancel(asked.id);
    expect(await read(asked.deposit.id)).toMatchObject({ state: "waived", comes: false });

    const left = await book("2026-09-01", 3);
    on("2026-08-31");
    await leave(left.deposit.id);
    await cancel(left.id);
    expect(await settleDeposits(deps)).toEqual({ settled: 1 });
    expect(await read(left.deposit.id)).toMatchObject({ state: "returned" });
    expect(cards.released).toHaveLength(1);
  });

  it("goes back so many days after they leave, whatever day that has become", async () => {
    const { id, deposit } = await book("2026-09-10", 3);
    on("2026-09-09");
    await leave(deposit.id);
    await run(async (tx) => {
      const last = (await new DrizzleBookingRepository(tx, ORG, crypto).lastRevision(id))!;
      await applyDirectRevision(
        deps,
        tx,
        ORG,
        directBookingChange(last.revision, {
          status: "modified",
          departureDate: "2026-09-12",
          nightly: { "2026-09-10": 10_000, "2026-09-11": 10_000 },
          nowIso: clock.now().toString(),
          sequence: last.count + 1,
        }),
        "direct_booking",
      );
    });
    expect(await read(deposit.id)).toMatchObject({ returnOn: "2026-09-13", state: "held" });
  });

  it("goes back by itself when somebody decided in the meantime that it is not needed", async () => {
    const { deposit } = await book("2026-09-20", 3);
    on("2026-09-19");
    // the bank asks for a code first, and in that moment the host lets them off
    expect(await leave(deposit.id, "tok_3ds")).toMatchObject({ state: "requires_action" });
    expect(await run((tx) => waiveDeposit(deps, tx, ORG, deposit.id, MAYA))).toBe(true);
    const attempt = await run((tx) =>
      new DrizzlePaymentAttemptRepository(tx, ORG).latest({ depositId: deposit.id }),
    );
    await cards.confirmIntent(attempt!.intentRef!);
    clock.advance({ minutes: 5 });
    await sweepPayments(deps);
    expect(await read(deposit.id)).toMatchObject({ state: "settling", keptMinor: 0 });
    clock.advance({ minutes: 2 });
    expect(await settleDeposits(deps)).toEqual({ settled: 1 });
    expect(await read(deposit.id)).toMatchObject({ state: "returned" });
    // nothing of theirs stays blocked
    expect(cards.released).toHaveLength(1);
    expect(cards.captures).toEqual([]);
  });

  it("can be asked for after all, and anew once the last one has ended", async () => {
    const { id, deposit } = await book("2026-10-10", 2);
    const ask = (amountMinor: number) =>
      run((tx) =>
        askDeposit(deps, tx, ORG, {
          bookingId: id,
          terms: { amountMinor, opensDaysBefore: 2, returnDaysAfter: 1 },
          by: MAYA,
        }),
      );
    const page = async () =>
      (await run((tx) => guestPortal(deps, tx, ORG, id)))!.deposit?.state ?? null;
    expect(await page()).toBe("early");
    await run((tx) => waiveDeposit(deps, tx, ORG, deposit.id, MAYA));
    expect(await page()).toBeNull();
    // the same one stands again, with what is asked now
    expect(await ask(15_000)).toEqual({ id: deposit.id });
    expect(await read(deposit.id)).toMatchObject({ state: "asked", amountMinor: 15_000 });
    on("2026-10-09");
    expect(await page()).toBe("open");
    await leave(deposit.id);
    expect(await page()).toBe("held");
    expect(await ask(15_000)).toBe("left");
    await settle(deposit.id, 0);
    expect(await page()).toBe("returned");
    // what is over stays as it was, and the next one is its own
    const next = await ask(9_000);
    expect(next).toHaveProperty("id");
    expect(next).not.toEqual({ id: deposit.id });
    expect(await deposits(id)).toHaveLength(2);
  });

  it("asks nobody who booked at Airbnb, nobody who is gone, and for nothing a host can't ask", async () => {
    await housePlan({ deposit: null });
    const b = await book("2026-10-01", 2);
    expect(b.deposit).toBeUndefined();
    const ask = (terms: Partial<DepositTerms> = {}) =>
      run((tx) =>
        askDeposit(deps, tx, ORG, {
          bookingId: b.id,
          terms: { amountMinor: 10_000, opensDaysBefore: 2, returnDaysAfter: 1, ...terms },
          by: MAYA,
        }),
      );
    expect(await ask({ amountMinor: 0 })).toBe("terms");
    expect(await ask({ returnDaysAfter: 61 })).toBe("terms");
    await run((tx) => tx.execute(sql`update booking set ota_name = 'Airbnb' where id = ${b.id}`));
    expect(await ask()).toBe("airbnb");
    await run((tx) => tx.execute(sql`update booking set ota_name = 'direct' where id = ${b.id}`));
    const asked = await ask();
    expect(asked).toHaveProperty("id");
    // asked for once: the second time changes it
    expect(await ask({ amountMinor: 12_000 })).toEqual(asked);
    expect(await deposits(b.id)).toMatchObject([{ amountMinor: 12_000, createdBy: MAYA }]);
    on("2026-10-04");
    expect(await ask()).toBe("over");
    expect(await leave((asked as { id: string }).id)).toEqual({ state: "closed" });
  });
});
