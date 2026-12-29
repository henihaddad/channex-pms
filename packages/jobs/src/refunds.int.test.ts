import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  FakePaymentProvider,
  Id,
  LocalDate,
  type AlertParams,
  type Crypto,
  type DomainEvent,
  type PaymentMethod,
  type StuckStep,
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleDepositRepository,
  DrizzleNoticeRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePaymentScheduleRepository,
  DrizzlePropertyRepository,
  DrizzleTermsRepository,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
  type WentBack,
} from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { createLogger } from "@pms/runtime";
import { computeAlerts } from "./analytics.js";
import {
  createHold,
  enableDirectChannel,
  saveHoldGuest,
  type EngineDeps,
} from "./booking-engine.js";
import { stayCost } from "./booking-money.js";
import { confirmBooking } from "./checkout.js";
import { askDeposit, closeDeposit, depositByHand, leaveDeposit } from "./deposits.js";
import { moneyToGiveBack } from "./give-back.js";
import { findReturnedMoney } from "./money-back.js";
import { collectDuePayments } from "./payments.js";
import { giveBack, refundAsked, sweepRefunds, type GiveBack } from "./refunds.js";
import { seeToMoney } from "./stuck-money.js";

/**
 * Money that goes back to a guest (spec 08 §8.9 BILL-4 and BILL-5, 10 §10.4b PAY-9): over as many
 * payments as it takes, to the cards it came from or by hand, never the same money twice, and never
 * forgotten when the processor says no, says nothing, or the bank sends it back a week later.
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
let cards: FakePaymentProvider;
let deps: EngineDeps & { appUrl: string };
let place: { property: string; room: string; plan: string };
const run = <T>(fn: Parameters<typeof asSystem<T>>[2]) => asSystem(handle.db, ORG, fn);

beforeAll(async () => {
  handle = await createTestDb();
  deps = {
    db: handle.db,
    clock,
    crypto,
    log: createLogger({ level: "silent", service: "test" }),
    mailer: { send: async () => undefined },
    payments: new FakePaymentProvider(),
    appUrl: "https://pms.example",
  };
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-refunds", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values({ id: MAYA, email: "maya@example.com", name: "Maya" });
  });
  await run(async (tx) => {
    const made = await createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 400,
        webhookCredentials: async () => ({ token: "tok-refunds", secretSealed: "s:x" }),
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
    // half now, the rest two weeks before from the card on file
    await new DrizzlePaymentPlanRepository(tx, ORG).save({
      id: Id.next(),
      name: "House plan",
      parts: [
        {
          id: Id.next(),
          trigger: "confirmation",
          offsetDays: 0,
          amount: { kind: "percent", percentBps: 5000 },
        },
        {
          id: Id.next(),
          trigger: "before_arrival",
          offsetDays: 14,
          amount: { kind: "remainder" },
        },
      ],
      keepCard: true,
      deposit: null,
      currency: "EUR",
      propertyIds: [],
      channels: ["direct"],
      enabled: true,
      position: 0,
    });
  });
});
afterAll(() => handle.close());
beforeEach(async () => {
  cards = new FakePaymentProvider();
  deps = { ...deps, payments: cards };
  // what the tests before this one left is over, and this one's processor begins its names anew
  await run(async (tx) => {
    await tx.execute(sql`delete from payment where refund_of is not null and state <> 'refunded'`);
    await tx.execute(sql`update payment set provider_ref = null where refund_of is not null`);
  });
  clock.set(START);
});

/** Two nights at €100, booked and half paid by a guest; the rest is due two weeks before. */
async function book(arrival: string): Promise<string> {
  const hold = await run((tx) =>
    createHold(deps, tx, ORG, {
      propertyId: place.property,
      roomTypeId: place.room,
      ratePlanId: place.plan,
      arrivalDate: arrival,
      departureDate: LocalDate.parse(arrival).plusDays(2).toString(),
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
    saveHoldGuest(deps, tx, ORG, hold.holdId, { ...who, language: "en", requests: null }, false),
  );
  const token = { holdId: hold.holdId, paymentMethodToken: "tok_visa" };
  const r = await confirmBooking(deps, ORG, token, run);
  if (r.state !== "confirmed") throw new Error(r.state);
  return r.bookingId;
}
/** The same with everything paid: €100 when booking and €100 two weeks before, both by card. */
async function paidUp(arrival: string): Promise<string> {
  const id = await book(arrival);
  clock.set(`${LocalDate.parse(arrival).minusDays(14).toString()}T10:00:00Z`);
  await collectDuePayments(deps);
  expect(await money(id)).toEqual({ costs: 20_000, received: 20_000 });
  return id;
}
/** Somebody writes down what a guest paid at the desk. */
const handedOver = (bookingId: string, amountMinor: number, method: PaymentMethod = "cash") =>
  run(async (tx) => {
    const billing = new DrizzleBillingRepository(tx, ORG);
    return billing.addPayment(await billing.ensureFolio(bookingId), { method, amountMinor });
  });
const back = (bookingId: string, amountMinor: number, more: Partial<GiveBack> = {}) =>
  giveBack(
    deps,
    ORG,
    { bookingId, amountMinor, reason: "Noise next door", createdBy: MAYA, ...more },
    run,
  );
const money = (bookingId: string) =>
  run((tx) => new DrizzleTermsRepository(tx, ORG).stay(bookingId)).then((s) => ({
    costs: stayCost(s!),
    received: s!.receivedMinor,
  }));
const bill = (bookingId: string) =>
  run(async (tx) => {
    const folios = await new DrizzleBillingRepository(tx, ORG).foliosForBooking(bookingId);
    const payments = folios
      .flatMap((f) => f.payments)
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    return {
      payments: payments.filter((p) => p.amountMinor > 0),
      gone: payments.filter((p) => p.amountMinor < 0),
      off: folios.flatMap((f) =>
        f.lines.filter((l) => l.amountMinor < 0).map((l) => [l.kind, l.amountMinor, l.description]),
      ),
    };
  });
const waiting = (bookingId: string) =>
  run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).list(bookingId)).then((all) =>
    all.filter((p) => p.state === "scheduled").map((p) => p.amountMinor),
  );
const alerts = () =>
  run((tx) => new DrizzleAnalyticsRepository(tx, ORG).standing(["refund_refused"])).then((m) =>
    [...m].map(([key, a]): [string, AlertParams | null] => [key, a.params]),
  );
/** What the notices about money that did not go back are made from. */
const news = async () => {
  const now = clock.now().toString();
  const { stuckRefunds } = await run((tx) =>
    new DrizzleNoticeRepository(tx, ORG, crypto).written(now, now),
  );
  return stuckRefunds.map((s) => [s.of, s.bookingId, s.minor, s.silent]);
};
/** The job that asks again; it runs every minute. */
const sweep = () => sweepRefunds(deps);
/** Somebody presses one of the two buttons beside money that did not go back. */
const see = async (
  id: string,
  step: StuckStep,
  method?: PaymentMethod,
  what: WentBack = "refund",
) => (await seeToMoney(deps, ORG, what, { id, step, ...(method ? { method } : {}) }, run)).state;

describe("which payments it goes back from (BILL-4)", () => {
  it("takes the cards first, the newest payment before the older one, then what came by hand", async () => {
    const id = await paidUp("2026-04-10");
    await handedOver(id, 5_000);
    expect(await back(id, 22_000, { byHand: "cash" })).toEqual({
      refundedMinor: 22_000,
      refusedMinor: 0,
      leftMinor: 0,
      refused: null,
    });
    const { payments, gone } = await bill(id);
    const [first, second, cash] = payments;
    expect(payments.map((p) => p.method)).toEqual(["card", "card", "cash"]);
    expect(cards.refunds.map((r) => [r.intentId, r.amountMinor])).toEqual([
      [second!.providerRef, 10_000],
      [first!.providerRef, 10_000],
    ]);
    // each says which payment it gives back, and who the processor may be asked about
    expect(
      gone
        .map((p) => [p.refundOf, p.method, p.amountMinor, p.state, p.providerRef])
        .sort((a, b) => Number(a[2]) - Number(b[2]) || String(a[4]).localeCompare(String(b[4]))),
    ).toEqual([
      [second!.id, "card", -10_000, "refunded", "re_fake_1"],
      [first!.id, "card", -10_000, "refunded", "re_fake_2"],
      [cash!.id, "cash", -2_000, "refunded", undefined],
    ]);
    expect(await money(id)).toEqual({ costs: 20_000, received: 3_000 });
  });

  it("leaves what came by hand where nobody is there to hand it over", async () => {
    const id = await paidUp("2026-04-14");
    await handedOver(id, 5_000);
    expect(await back(id, 22_000)).toEqual({
      refundedMinor: 20_000,
      refusedMinor: 0,
      leftMinor: 2_000,
      refused: null,
    });
    expect(await money(id)).toEqual({ costs: 20_000, received: 5_000 });
  });

  it("writes it down and asks no card when somebody gives it back another way", async () => {
    const id = await paidUp("2026-04-18");
    expect(await back(id, 12_000, { notToCards: true, byHand: "bank_transfer" })).toMatchObject({
      refundedMinor: 12_000,
      leftMinor: 0,
    });
    expect(cards.refunds).toEqual([]);
    expect((await bill(id)).gone.map((p) => [p.method, p.amountMinor, p.state])).toEqual([
      ["bank_transfer", -10_000, "refunded"],
      ["bank_transfer", -2_000, "refunded"],
    ]);
  });

  it("gives back one payment only where that was asked for, and never more than is left of it", async () => {
    const id = await paidUp("2026-04-22");
    const first = (await bill(id)).payments[0]!;
    expect(await back(id, 4_000, { paymentId: first.id })).toMatchObject({ refundedMinor: 4_000 });
    expect(await back(id, 9_000, { paymentId: first.id })).toMatchObject({
      refundedMinor: 6_000,
      leftMinor: 3_000,
    });
    expect(cards.refunds.map((r) => r.intentId)).toEqual([first.providerRef, first.providerRef]);
  });

  it("gives the same money back once, however many press at the same moment", async () => {
    const id = await paidUp("2026-04-26");
    const all = await Promise.all([back(id, 15_000), back(id, 15_000), back(id, 15_000)]);
    expect(all.reduce((n, r) => n + r.refundedMinor, 0)).toBe(20_000);
    expect(all.reduce((n, r) => n + r.leftMinor, 0)).toBe(25_000);
    expect(cards.refunds.reduce((n, r) => n + r.amountMinor, 0)).toBe(20_000);
    expect(await money(id)).toEqual({ costs: 20_000, received: 0 });
  });

  it("asked for by a cancellation twice at once, it gives back what the guest has too much, once", async () => {
    const id = await paidUp("2026-04-30");
    await handedOver(id, 3_000, "bank_transfer");
    const event = {
      orgId: ORG,
      payload: { bookingId: id, amountMinor: 3_000, reason: "" },
    } as unknown as DomainEvent;
    const both = await Promise.all([refundAsked(deps, event), refundAsked(deps, event)]);
    // to a card: that needs nobody, wherever the last euro came from
    expect(both.map((r) => r.refundedMinor).sort()).toEqual([0, 3_000]);
    expect(await money(id)).toEqual({ costs: 20_000, received: 20_000 });
  });
});

describe("what it does to the price (BILL-5)", () => {
  it("takes off only what the guest had not paid too much", async () => {
    const id = await paidUp("2026-05-04");
    await handedOver(id, 5_000);
    await back(id, 8_000, { offThePrice: true, byHand: "cash" });
    expect((await bill(id)).off).toEqual([["adjustment", -3_000, "Noise next door"]]);
    expect(await money(id)).toEqual({ costs: 17_000, received: 17_000 });
  });

  it("asks for the rest of the price again when nothing comes off it", async () => {
    const id = await book("2026-05-08");
    expect(await waiting(id)).toEqual([10_000]);
    await back(id, 4_000);
    expect(await waiting(id)).toEqual([14_000]);
    await back(id, 4_000, { offThePrice: true });
    expect(await waiting(id)).toEqual([14_000]);
    expect(await money(id)).toEqual({ costs: 16_000, received: 2_000 });
  });

  it("touches what was kept for damage last, and takes it off the damage", async () => {
    const id = await book("2026-05-12");
    const terms = { amountMinor: 6_000, opensDaysBefore: 2, returnDaysAfter: 1 };
    const d = await run((tx) => askDeposit(deps, tx, ORG, { bookingId: id, terms, by: MAYA }));
    if (typeof d === "string") throw new Error(d);
    await run((tx) => depositByHand(deps, tx, ORG, d.id, "cash"));
    await closeDeposit(deps, ORG, { ...d, damageMinor: 6_000, reason: "Lamp", by: MAYA }, run);
    expect(await money(id)).toEqual({ costs: 26_000, received: 16_000 });
    await back(id, 11_000, { offThePrice: true, byHand: "cash" });
    expect((await bill(id)).off).toEqual([
      ["adjustment", -10_000, "Noise next door"],
      ["damage", -1_000, "Noise next door"],
    ]);
    expect(await money(id)).toEqual({ costs: 15_000, received: 5_000 });
  });
});

describe("a card that will not take it", () => {
  it("keeps what was decided, tells the host, and asks again the next day", async () => {
    const id = await paidUp("2026-05-16");
    cards.refuseRefunds = "insufficient_funds";
    expect(await back(id, 4_000, { offThePrice: true })).toEqual({
      refundedMinor: 0,
      refusedMinor: 4_000,
      leftMinor: 0,
      refused: "balance",
    });
    // the price went down, the money is still here: the guest has €40 to come
    expect(await money(id)).toEqual({ costs: 16_000, received: 20_000 });
    const [refund] = (await bill(id)).gone;
    expect(refund).toMatchObject({ state: "failed", lastError: "insufficient_funds" });
    expect(await alerts()).toEqual([
      [
        `refund:${refund!.id}`,
        {
          place: "Alfama Loft",
          minor: 4_000,
          currency: "EUR",
          why: "balance",
          again: 1,
          booking: id,
        },
      ],
    ]);
    expect(await news()).toEqual([["refund", id, 4_000, false]]);

    cards.refuseRefunds = false;
    clock.advance({ hours: 3 });
    expect(await sweep()).toEqual({ done: 0, refused: 0 });
    clock.advance({ hours: 18 });
    expect(await sweep()).toEqual({ done: 1, refused: 0 });
    expect(await sweep()).toEqual({ done: 0, refused: 0 });
    expect(cards.refunds).toMatchObject([{ amountMinor: 4_000 }]);
    expect((await bill(id)).gone).toMatchObject([{ state: "refunded", providerRef: "re_fake_1" }]);
    expect(await money(id)).toEqual({ costs: 16_000, received: 16_000 });
    expect(await alerts()).toEqual([]);
  });

  it("asks every day for a week and then leaves it to the alert", async () => {
    const id = await paidUp("2026-05-20");
    cards.refuseRefunds = true;
    await back(id, 4_000, { offThePrice: true });
    const days: number[] = [];
    for (let day = 1; day <= 10; day++) {
      clock.advance({ hours: 24 });
      days.push((await sweep()).refused);
    }
    expect(days).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
    const [still] = await alerts();
    // the alert said until then that it is tried again; the daily look at all alerts takes it back
    expect(still![1]).toMatchObject({ again: 1 });
    await computeAlerts(deps, ORG);
    expect(await alerts()).toEqual([[still![0], expect.not.objectContaining({ again: 1 })]]);
    // somebody presses the button when it may work again
    const [refund] = (await bill(id)).gone;
    cards.refuseRefunds = false;
    const twice = await Promise.all([see(refund!.id, "again"), see(refund!.id, "again")]);
    expect(twice.sort()).toEqual(["closed", "done"]);
    expect(cards.refunds).toHaveLength(1);
    expect(await alerts()).toEqual([]);
  });

  it("does not ask a closed card again: somebody gives it back another way and says so", async () => {
    const id = await paidUp("2026-05-24");
    cards.refuseRefunds = "expired_or_canceled_card";
    expect(await back(id, 4_000, { offThePrice: true })).toMatchObject({ refused: "card" });
    const [refund] = (await bill(id)).gone;
    cards.refuseRefunds = false;
    clock.advance({ hours: 24 });
    expect(await sweep()).toEqual({ done: 0, refused: 0 });
    expect(await see(refund!.id, "byHand", "bank_transfer")).toBe("done");
    expect(await see(refund!.id, "byHand", "bank_transfer")).toBe("closed");
    expect((await bill(id)).gone).toMatchObject([
      { state: "refunded", method: "bank_transfer", amountMinor: -4_000 },
    ]);
    expect(cards.refunds).toEqual([]);
    expect(await money(id)).toEqual({ costs: 16_000, received: 16_000 });
    expect(await alerts()).toEqual([]);
  });

  it("may have gone back all the same: a person looks, whether the guest has it to come or not", async () => {
    const id = await paidUp("2026-05-26");
    cards.refuseRefunds = "charge_already_refunded";
    expect(await back(id, 4_000)).toMatchObject({ refused: "already" });
    expect(await money(id)).toEqual({ costs: 20_000, received: 20_000 });
    const [refund] = (await bill(id)).gone;
    expect(await alerts()).toEqual([
      [`refund:${refund!.id}`, expect.not.objectContaining({ again: 1 })],
    ]);
    // nobody sends it again, or hands it over, before somebody has looked
    expect(await see(refund!.id, "again")).toBe("closed");
    expect(await see(refund!.id, "byHand", "cash")).toBe("closed");
    // the processor's own list shows it, so €40 are to be paid another way
    expect(await see(refund!.id, "gone")).toBe("done");
    expect(await money(id)).toEqual({ costs: 20_000, received: 16_000 });
    expect(await alerts()).toEqual([]);
  });

  it("is nobody's to see to when the guest has nothing to come: it did not happen, that is all", async () => {
    const id = await paidUp("2026-05-30");
    cards.refuseRefunds = "insufficient_funds";
    // to be paid another way instead: the price stays, so with the money still here all is paid
    expect(await back(id, 4_000)).toMatchObject({ refusedMinor: 4_000 });
    expect(await money(id)).toEqual({ costs: 20_000, received: 20_000 });
    expect(await waiting(id)).toEqual([]);
    expect(await alerts()).toEqual([]);
    const [refund] = (await bill(id)).gone;
    clock.advance({ hours: 24 });
    cards.refuseRefunds = false;
    expect(await sweep()).toEqual({ done: 0, refused: 0 });
    expect(await see(refund!.id, "again")).toBe("closed");
    expect(await see(refund!.id, "byHand", "cash")).toBe("closed");
    // and the money can be given back as before
    expect(await back(id, 4_000)).toMatchObject({ refundedMinor: 4_000 });
  });

  it("closes the alert when the stay costs more again and the guest has nothing to come", async () => {
    const id = await paidUp("2026-06-02");
    cards.refuseRefunds = true;
    await back(id, 4_000, { offThePrice: true });
    expect(await alerts()).toHaveLength(1);
    await run(async (tx) => {
      const billing = new DrizzleBillingRepository(tx, ORG);
      const line = { kind: "extra" as const, description: "Late checkout", amountMinor: 4_000 };
      await billing.addLine(await billing.ensureFolio(id), { ...line, date: "2026-06-04" });
    });
    await computeAlerts(deps, ORG);
    expect(await alerts()).toEqual([]);
  });
});

describe("an answer that never comes", () => {
  it("says that it is on its way, and pays once however often it is asked for", async () => {
    const id = await paidUp("2026-06-05");
    // the processor did it both times it was asked, and the line broke both times
    cards.loseAnswers = 2;
    expect(await back(id, 4_000)).toMatchObject({ refundedMinor: 4_000, refused: null });
    expect((await bill(id)).gone).toMatchObject([{ state: "refunding" }]);
    // gone as far as the guest's money is concerned: nobody gives it back a second time
    expect(await money(id)).toEqual({ costs: 20_000, received: 16_000 });
    expect(await sweep()).toEqual({ done: 0, refused: 0 });
    clock.advance({ minutes: 2 });
    expect(await sweep()).toEqual({ done: 1, refused: 0 });
    expect(cards.refunds).toHaveLength(1);
    expect((await bill(id)).gone).toMatchObject([{ state: "refunded", providerRef: "re_fake_1" }]);
  });

  it("is a person's to look into after most of a day, and is never asked for again", async () => {
    const id = await paidUp("2026-06-09");
    cards.unreachable = 1_000;
    await back(id, 4_000);
    clock.advance({ hours: 21 });
    expect(await sweep()).toEqual({ done: 0, refused: 1 });
    const [refund] = (await bill(id)).gone;
    expect(refund).toMatchObject({ state: "failed", lastError: "no answer" });
    // it may have gone or not, so it is told whether the guest has it to come or not
    expect(await alerts()).toEqual([
      [`refund:${refund!.id}`, expect.objectContaining({ why: "silent" }) as AlertParams],
    ]);
    expect(await news()).toEqual([["refund", id, 4_000, true]]);
    cards.unreachable = 0;
    clock.advance({ hours: 21 });
    expect(await sweep()).toEqual({ done: 0, refused: 0 });
    expect(cards.refunds).toEqual([]);
    // the processor's own list shows it: it did go back
    expect(await see(refund!.id, "gone")).toBe("done");
    expect((await bill(id)).gone).toMatchObject([{ state: "refunded", method: "card" }]);
    expect(await money(id)).toEqual({ costs: 20_000, received: 16_000 });
    expect(await alerts()).toEqual([]);
  });

  it("can be sent again once somebody has seen that it never went", async () => {
    const id = await paidUp("2026-06-11");
    cards.unreachable = 1_000;
    await back(id, 4_000, { offThePrice: true });
    clock.advance({ hours: 21 });
    await sweep();
    cards.unreachable = 0;
    const [refund] = (await bill(id)).gone;
    expect(await see(refund!.id, "notGone")).toBe("open");
    // it is still somebody's, and it is no question any more whether it went
    expect(await alerts()).toMatchObject([[`refund:${refund!.id}`, { why: "other", again: 1 }]]);
    expect(await news()).toEqual([["refund", id, 4_000, false]]);
    expect(await see(refund!.id, "gone")).toBe("closed");
    expect(await see(refund!.id, "again")).toBe("done");
    expect(cards.refunds).toMatchObject([{ amountMinor: 4_000 }]);
    expect(await money(id)).toEqual({ costs: 16_000, received: 16_000 });
    expect(await alerts()).toEqual([]);
  });
});

describe("all money guests have to come from here (spec 11 §11.5b)", () => {
  /** What the list says about one booking. */
  const list = async (id: string) =>
    (await run((tx) => moneyToGiveBack(deps, tx, ORG)))
      .filter((r) => r.bookingId === id)
      .map((r) => [r.guest, r.why, r.amountMinor, r.stuck?.why ?? null]);

  it("counts each amount once: what is on its way to a card is not given back a second time", async () => {
    const id = await paidUp("2026-06-21");
    expect(await list(id)).toEqual([]);
    await handedOver(id, 5_000);
    expect(await list(id)).toEqual([["Ana Silva", "tooMuch", 5_000, null]]);
    cards.refuseRefunds = "insufficient_funds";
    await back(id, 3_000);
    expect(await list(id)).toEqual([
      ["Ana Silva", "stuck", 3_000, "insufficient_funds"],
      ["Ana Silva", "tooMuch", 2_000, null],
    ]);
    // no answer yet is not stuck: it is asked for again by itself
    cards.refuseRefunds = false;
    cards.unreachable = 1_000;
    expect(await see((await bill(id)).gone[0]!.id, "again")).toBe("way");
    expect(await list(id)).toEqual([["Ana Silva", "tooMuch", 2_000, null]]);
    cards.unreachable = 0;
    await back(id, 2_000);
    expect(await list(id)).toEqual([]);
  });

  it("leaves out what the channel collected: that is the channel's to give back", async () => {
    const id = await paidUp("2026-06-23");
    await handedOver(id, 5_000);
    await run((tx) => tx.execute(sql`update booking set payment_collect = 'ota' where id = ${id}`));
    expect(await list(id)).toEqual([]);
  });

  it("names a deposit somebody has in hand from the morning of its day at the place", async () => {
    const id = await book("2026-06-25");
    const terms = { amountMinor: 20_000, opensDaysBefore: 2, returnDaysAfter: 1 };
    const d = await run((tx) => askDeposit(deps, tx, ORG, { bookingId: id, terms, by: MAYA }));
    if (typeof d === "string") throw new Error(d);
    await run((tx) => depositByHand(deps, tx, ORG, d.id, "cash"));
    // they leave on the 27th; in Lisbon it is an hour later than in Greenwich
    clock.set("2026-06-27T22:30:00Z");
    expect(await list(id)).toEqual([]);
    clock.set("2026-06-27T23:30:00Z");
    expect(await list(id)).toEqual([["Ana Silva", "deposit", 20_000, null]]);
    await closeDeposit(deps, ORG, { ...d, damageMinor: 0, reason: "", by: MAYA }, run);
    expect(await list(id)).toEqual([]);
  });
});

describe("a refund the bank sends back later", () => {
  const sentBack = (refundId: string) =>
    cards.returned.push({ refundId, reason: "expired_or_canceled_card" });

  it("is found the next morning: the guest has it to come again, and somebody is told", async () => {
    const id = await paidUp("2026-06-13");
    await back(id, 4_000, { offThePrice: true });
    expect(await findReturnedMoney(deps)).toEqual({ found: 0 });
    clock.advance({ hours: 24 * 9 });
    sentBack("re_fake_1");
    // somebody else's refund at the same processor
    sentBack("re_elsewhere");
    expect(await findReturnedMoney(deps)).toEqual({ found: 1 });
    expect(await money(id)).toEqual({ costs: 16_000, received: 20_000 });
    const [refund] = (await bill(id)).gone;
    expect(refund).toMatchObject({ state: "failed", lastError: "expired_or_canceled_card" });
    expect(await alerts()).toMatchObject([[`refund:${refund!.id}`, { why: "card" }]]);
    // it stays on the processor's list for good, and is not news twice
    expect(await see(refund!.id, "byHand", "cash")).toBe("done");
    expect(await findReturnedMoney(deps)).toEqual({ found: 0 });
    expect((await bill(id)).gone).toMatchObject([{ state: "refunded", method: "cash" }]);
    expect(await alerts()).toEqual([]);
  });

  it("finds a damage deposit as well, and writes what was kept down once", async () => {
    const id = await book("2026-06-17");
    const terms = { amountMinor: 20_000, opensDaysBefore: 2, returnDaysAfter: 7 };
    clock.set("2026-06-15T10:00:00Z");
    const d = await run((tx) => askDeposit(deps, tx, ORG, { bookingId: id, terms, by: MAYA }));
    if (typeof d === "string") throw new Error(d);
    const card = { paymentMethodToken: "tok_visa", keepCard: false };
    await leaveDeposit(deps, ORG, d.id, { ...card, returnUrl: "https://pms.example/pay/x" }, run);
    const close = () =>
      closeDeposit(deps, ORG, { ...d, damageMinor: 5_000, reason: "Blinds", by: MAYA }, run);
    expect(await close()).toMatchObject({ state: "part_kept", backMinor: 15_000 });
    const kept = await money(id);
    clock.advance({ hours: 24 * 3 });
    sentBack("re_fake_1");
    expect(await findReturnedMoney(deps)).toEqual({ found: 1 });
    const now = () => run((tx) => new DrizzleDepositRepository(tx, ORG).get(d.id));
    expect(await now()).toMatchObject({
      state: "settling",
      lastError: "expired_or_canceled_card",
      refundRef: null,
    });
    expect(await alerts()).toMatchObject([
      [`deposit:${d.id}`, { why: "card", minor: 15_000, booking: id }],
    ]);
    expect(await news()).toEqual([["deposit", id, 15_000, false]]);
    // the card has not changed, and two people press at once: it goes out one time
    cards.refuseRefunds = "refused";
    expect(await see(d.id, "again", undefined, "deposit")).toBe("refused");
    cards.refuseRefunds = false;
    clock.advance({ minutes: 1 });
    const again = () => see(d.id, "again", undefined, "deposit");
    expect((await Promise.all([again(), again()])).sort()).toEqual(["closed", "done"]);
    expect(cards.refunds).toHaveLength(2);
    expect(await money(id)).toEqual(kept);
    expect(await now()).toMatchObject({
      state: "part_kept",
      refundRef: "re_fake_2",
      lastError: null,
    });
    expect(await alerts()).toEqual([]);
  });
});
