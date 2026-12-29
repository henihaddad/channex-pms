import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Id, ValidationError, type PaymentPlan, type PlanPart } from "@pms/core";
import type { BookingSpec } from "@pms/connectivity";
import {
  DrizzleDepositRepository,
  DrizzleMessagingRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  paymentByLink,
  rawRows,
  sql,
  type Deposit,
} from "@pms/db";
import { asksWhenDue, askWhenDue } from "./agreement.js";
import { amountToAskFor, askForAmount } from "./ask-to-pay.js";
import { leaveDeposit } from "./deposits.js";
import { guestsOwing } from "./owing.js";
import { payOnPage } from "./pay.js";
import { amountToPay, askForPayment, requestPayment } from "./payments.js";
import { Bench, type Listing } from "./testing/bench.js";

/**
 * Spec 10 §10.4c and §10.4d: guests who booked on a channel and pay the host. What they are held to
 * is written down when their booking comes in; they are asked, thanked and told in the conversation
 * they have on that channel. The whole worker runs, with the channel it writes to.
 */
let b: Bench;
let at: Listing;
let title: string;
let mails: Array<{ to: string; template: string }> = [];
beforeAll(async () => {
  b = await Bench.open("channel-money", 104_000);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.startAgain();
  mails = [];
  b.worker = { ...b.worker, mailer: { send: async (m) => void mails.push(m) } };
  Reflect.deleteProperty(b.fake, "sendMessage");
  await b.inOrg((tx) => tx.execute(sql`delete from payment_plan where org_id = ${b.orgId}`));
  title = `Loft ${Id.next()}`;
  at = await b.listing(title);
  // the place is here before anybody books it
  b.clock.set(new Date().toISOString());
});

const HALF: PlanPart = {
  ...{ id: Id.next(), trigger: "confirmation", offsetDays: 0 },
  amount: { kind: "percent", percentBps: 5_000 },
};
const REST: PlanPart = {
  ...{ id: Id.next(), trigger: "before_arrival", offsetDays: 7 },
  amount: { kind: "remainder" },
};
const DEPOSIT = { amountMinor: 20_000, opensDaysBefore: 2, returnDaysAfter: 1 };
/** Half of it now and the rest a week before they come, for every channel. */
async function plan(more: Partial<PaymentPlan> = {}): Promise<void> {
  await b.inOrg((tx) =>
    new DrizzlePaymentPlanRepository(tx, b.orgId).save({
      ...{ id: Id.next(), name: "Half now", keepCard: false, deposit: null, currency: "EUR" },
      parts: [HALF, REST],
      ...{ propertyIds: [], channels: [], enabled: true, position: 0 },
      ...more,
    }),
  );
}

/** Two nights for €200, bought on Booking.com by somebody who pays at the property. */
const spec = (more: Partial<BookingSpec> = {}): BookingSpec => ({
  ...{ propertyId: at.remote.property, roomTypeId: at.remote.room, ratePlanId: at.remote.plan },
  ...{ arrivalDate: b.night(20), departureDate: b.night(22), otaName: "Booking.com" },
  days: { [b.night(20)]: 10_000, [b.night(21)]: 10_000 },
  customer: { name: "Ana", surname: "Silva", email: "ana@guest.example", language: "en" },
  paymentCollect: "property",
  ...more,
});
/** The same, and the channel does not say who takes the price. */
const unclear = (): BookingSpec => {
  const { paymentCollect: _, ...rest } = spec();
  return rest;
};
async function arrive(): Promise<void> {
  await b.fake.flushWebhooks();
  await b.work();
}
/** The guest books, and the worker takes them in. */
async function book(more: Partial<BookingSpec> = {}, all = spec(more)): Promise<string> {
  const { bookingId: ref } = b.fake.emitBooking(all);
  await arrive();
  return idOf(ref);
}
const idOf = async (ref: string): Promise<string> => {
  const [row] = await b.inOrg((tx) =>
    rawRows<{ id: string }>(tx, sql`select id from booking where channex_booking_id = ${ref}`),
  );
  return row!.id;
};
const agreed = (id: string) =>
  b.inOrg(async (tx) => {
    const terms = await new DrizzleTermsRepository(tx, b.orgId).get(id);
    return terms && { parts: terms.rules.map((r) => r.amount.kind), ask: terms.askGuest };
  });
/** What is still to be paid: the days from today, and the euros. */
const open = (id: string) =>
  b.inOrg(async (tx) =>
    (await new DrizzlePaymentScheduleRepository(tx, b.orgId).list(id))
      .filter((p) => p.state === "scheduled")
      .map((p) => [p.dueOn, p.amountMinor / 100]),
  );
/** Whether they are written to when a payment is due, as their reservation shows it. */
const switchOf = (id: string) =>
  b.inOrg(async (tx) => {
    const terms = new DrizzleTermsRepository(tx, b.orgId);
    return asksWhenDue(tx, b.orgId, (await terms.stay(id))!, await terms.get(id));
  });
const turn = (id: string, on: boolean) => b.inOrg((tx) => askWhenDue(b, tx, b.orgId, id, on));
const depositOf = (id: string): Promise<Deposit | null> =>
  b.inOrg((tx) => new DrizzleDepositRepository(tx, b.orgId).live(id));
/** Ten in the morning, this many days from today, and the job that asks. */
async function morning(days: number): Promise<void> {
  b.clock.set(`${b.night(days)}T10:00:00Z`);
  await b.runOnTime("payments.collect");
}
/** What went to the guests of this test since the last look: the job writes to those of the others too. */
let read = 0;
const said = (): string[] => {
  const all = b.fake.ledger.messagesSent.map((m) => m.body);
  const news = all.slice(read).filter((text) => text.includes(title));
  read = all.length;
  return news;
};
const linkIn = (body: string | undefined): string =>
  /^http:\/\/localhost\/pay\/(\S+)$/m.exec(body ?? "")![1]!;
const CARD = { paymentMethodToken: "tok_visa", keepCard: false, returnUrl: "http://localhost" };
async function pay(body: string | undefined) {
  const found = await b.inOrg((tx) => paymentByLink(tx, b.crypto.sha256Hex(linkIn(body))));
  const result = await payOnPage(
    b.worker,
    b.orgId,
    amountToPay(b.worker, b.orgId, found!.id),
    CARD,
    b.inOrg,
  );
  await b.work();
  return result;
}
const turns = async (): Promise<string[]> =>
  (await b.inOrg((tx) => guestsOwing(b.worker, tx, b.orgId, { limit: 50 }))).rows
    .filter((r) => r.propertyId === at.propertyId)
    .map((r) => `${r.turn} ${r.why ?? r.on ?? ""}`);

describe("a guest of a channel who pays the host", () => {
  it("is asked in their conversation there, pays on our page, and is thanked where they were asked", async () => {
    await plan();
    const id = await book();
    expect(await agreed(id)).toEqual({ parts: ["percent", "remainder"], ask: true });
    expect(await open(id)).toEqual([
      [b.night(0), 100],
      [b.night(13), 100],
    ]);
    // the channel's own confirmation comes first
    await b.runOnTime("payments.collect");
    expect(said()).toEqual([]);

    await morning(1);
    const [asked, ...more] = said();
    expect(more).toEqual([]);
    expect(asked).toContain("€100.00");
    expect(asked).toMatch(/^Hi Ana,/);
    // once a day at the most, and nobody has to answer for it
    await b.runOnTime("payments.collect");
    expect(said()).toEqual([]);

    expect(await pay(asked)).toEqual({ state: "paid" });
    const [thanks] = said();
    expect(thanks).toContain("€100.00");
    // Booking.com keeps back a message with an address in it that it does not know
    expect(thanks).not.toContain("http");
    expect(await open(id)).toEqual([[b.night(12), 100]]);
    expect(mails).toEqual([]);

    await morning(12);
    expect(await pay(said()[0])).toEqual({ state: "paid" });
    expect(await open(id)).toEqual([]);
  });

  it("leaves the deposit the same way, and hears of it when it goes back", async () => {
    await plan({ parts: [], deposit: DEPOSIT });
    const id = await book();
    expect(await depositOf(id)).toMatchObject({
      state: "asked",
      amountMinor: 20_000,
      createdBy: null,
    });
    await morning(10);
    expect(said()).toEqual([]);
    await morning(8);
    const [asked] = said();
    expect(asked).toContain("€200.00");
    expect(asked).toContain("http://localhost/pay/");
    const { id: deposit, asks } = (await depositOf(id))!;
    expect(asks).toBe(1);

    const left = await leaveDeposit(b.worker, b.orgId, deposit, CARD, b.inOrg);
    await b.work();
    expect(left).toEqual({ state: "paid" });
    const [held] = said();
    expect(held).toContain("€200.00");
    expect(held).not.toContain("http");

    // the evening after they left it goes back by itself, and they read that where they were asked
    b.clock.set(`${b.night(5)}T19:00:00Z`);
    await b.runOnTime("payments.sweep");
    expect((await depositOf(id))?.state).toBeUndefined();
    expect(said()).toHaveLength(1);
    expect(mails).toEqual([]);
  });

  it("keeps what was agreed when the plan changes, and when the channel changes the stay", async () => {
    await plan();
    const { bookingId: ref } = b.fake.emitBooking(spec());
    await arrive();
    const id = await idOf(ref);
    await b.inOrg((tx) => tx.execute(sql`delete from payment_plan where org_id = ${b.orgId}`));
    await plan({ parts: [{ ...REST, trigger: "confirmation", offsetDays: 0 }] });
    b.fake.modifyBooking(ref, {
      ...{ arrivalDate: b.night(24), departureDate: b.night(27) },
      days: { [b.night(24)]: 10_000, [b.night(25)]: 10_000, [b.night(26)]: 10_000 },
    });
    await arrive();
    expect(await agreed(id)).toMatchObject({ parts: ["percent", "remainder"] });
    expect(await open(id)).toEqual([
      [b.night(0), 150],
      [b.night(17), 150],
    ]);
  });
});

describe("who a plan does not hold for", () => {
  it("a guest of Airbnb, one the channel takes the price of, and one it sends a card for", async () => {
    await plan({ deposit: DEPOSIT });
    const airbnb = await book({ otaName: "AirBNB", paymentCollect: "ota" });
    const paid = await book({ paymentCollect: "ota" });
    const card = await book({
      otaName: "Expedia",
      guarantee: { cardType: "MC", maskedNumber: "**** 1111", expiry: "12/2030", isVirtual: true },
    });
    for (const id of [airbnb, paid, card])
      expect([await agreed(id), await open(id), await depositOf(id)]).toEqual([null, [], null]);
    // so there is nothing to switch on for them either
    for (const id of [airbnb, paid, card]) expect(await switchOf(id)).toBeNull();

    // a plan that names the channel has its deposit left, whoever takes the price
    await plan({ deposit: DEPOSIT, channels: ["booking_com"] });
    const named = await book({ paymentCollect: "ota" });
    expect(await agreed(named)).toEqual({ parts: [], ask: true });
    expect([await open(named), (await depositOf(named))?.state]).toEqual([[], "asked"]);
  });

  it("one whose channel does not say who takes the price, until somebody here says it", async () => {
    await plan();
    const id = await book({}, unclear());
    expect(await agreed(id)).toEqual({ parts: ["percent", "remainder"], ask: false });
    await morning(1);
    expect([said(), await turns()]).toEqual([[], ["yours unclear"]]);
    expect(await switchOf(id)).toEqual({ on: false, agreed: true });
    await turn(id, true);
    await b.runOnTime("payments.collect");
    expect(said()).toHaveLength(1);
  });

  it("one who booked before their place was here", async () => {
    await plan({ deposit: DEPOSIT });
    b.clock.advance({ hours: -48 });
    const { bookingId: ref } = b.fake.emitBooking(spec());
    b.clock.advance({ hours: 48 });
    await arrive();
    const id = await idOf(ref);
    expect([await agreed(id), await open(id), await depositOf(id)]).toEqual([null, [], null]);
    // whoever switches it on for them has read that the plan of today is what they are held to
    expect(await switchOf(id)).toEqual({ on: false, agreed: false });
    await turn(id, true);
    expect(await agreed(id)).toEqual({ parts: ["percent", "remainder"], ask: true });
    expect(await open(id)).toHaveLength(2);
    expect(await switchOf(id)).toEqual({ on: true, agreed: true });
  });

  it("the guests of a channel that was connected a moment ago, however many came first", async () => {
    await plan({ deposit: DEPOSIT });
    const night = (n: number) => ({
      ...{ arrivalDate: b.night(n), departureDate: b.night(n + 1) },
      days: { [b.night(n)]: 10_000 },
    });
    const first = [];
    for (const n of [5, 7, 9]) first.push(await book(night(n)));
    expect(await agreed(first[0]!)).not.toBeNull();
    const last = await book(night(11));
    for (const id of [...first, last])
      expect([await agreed(id), await open(id), await depositOf(id)]).toEqual([null, [], null]);
    // and one who books the day after is a guest like any other
    await morning(1);
    expect(said()).toEqual([]);
  });
});

describe("what somebody here decides about a guest of a channel", () => {
  const ask = (bookingId: string) =>
    b.inOrg((tx) =>
      requestPayment(b, tx, b.orgId, {
        ...{ bookingId, currency: "EUR", amountMinor: 4_500, dueOn: b.night(1) },
        ...{ note: "Late check-out", requestedBy: null },
      }),
    );

  it("switched off, nobody writes to them, and it is our turn", async () => {
    await plan();
    const id = await book();
    expect(await switchOf(id)).toEqual({ on: true, agreed: true });
    await turn(id, false);
    await morning(1);
    expect([said(), await turns()]).toEqual([[], ["yours not_asked"]]);
    // what they agreed to stands, whatever the plan says today
    expect(await agreed(id)).toEqual({ parts: ["percent", "remainder"], ask: false });
    await turn(id, true);
    await b.runOnTime("payments.collect");
    expect(said()).toHaveLength(1);
  });

  it("an amount asked for by hand is written about without a plan, until it is switched off", async () => {
    const id = await book();
    expect(await switchOf(id)).toBeNull();
    expect(await ask(id)).toEqual({ id: expect.any(String) });
    expect([await agreed(id), await switchOf(id)]).toEqual([null, { on: true, agreed: true }]);
    await morning(1);
    expect(said()[0]).toContain("Late check-out");
    await turn(id, false);
    await morning(4);
    expect([said(), await turns()]).toEqual([[], ["yours not_asked"]]);
    expect(await agreed(id)).toEqual({ parts: [], ask: false });
  });

  it("asked to pay without an amount, they read one letter about all that is due", async () => {
    await plan();
    const id = await book();
    b.clock.set(`${b.night(14)}T10:00:00Z`);
    const toAsk = () =>
      b.inOrg((tx) => amountToAskFor(b.worker, tx, b.orgId, { bookingId: id, by: null }));
    const all = await toAsk();
    if (typeof all === "string") throw new Error(all);
    expect(await askForAmount(b.worker, b.orgId, all, b.inOrg)).toBe("asked");
    await b.work();
    const [letter, ...more] = said();
    expect([letter!.includes("€200.00"), more]).toEqual([true, []]);
    expect(await open(id)).toEqual([[b.night(0), 200]]);
    // neither the job nor another word of ours asks them twice on one day
    await b.runOnTime("payments.collect");
    expect([said(), await toAsk()]).toEqual([[], "asked_today"]);

    expect(await pay(letter)).toEqual({ state: "paid" });
    expect([await open(id), await toAsk()]).toEqual([[], "nothing_open"]);
  });

  it("a guest of Airbnb is asked for nothing, whoever wants to", async () => {
    const id = await book({ otaName: "AirBNB", paymentCollect: "ota" });
    expect(await ask(id)).toBe("airbnb");
    expect(await open(id)).toEqual([]);
  });
});

describe("a message that does not get through", () => {
  it("counts for nothing: it is our turn, until it is sent again", async () => {
    await plan();
    await book();
    b.fake.sendMessage = async () => {
      throw new ValidationError("messages.send: not supported");
    };
    await morning(1);
    expect(await turns()).toEqual(["yours undelivered"]);
    await b.runOnTime("payments.collect");
    Reflect.deleteProperty(b.fake, "sendMessage");
    await morning(3);
    expect(said()).toEqual([]);

    await b.inOrg(async (tx) => {
      const [m] = await rawRows<{ id: string }>(
        tx,
        sql`select id from message where delivery_state = 'failed' order by sent_at desc limit 1`,
      );
      await new DrizzleMessagingRepository(tx, b.orgId, b.crypto).retry(m!.id);
    });
    await b.runOnTime("messages.poll");
    expect(said()).toHaveLength(1);
    expect(await turns()).not.toEqual(["yours undelivered"]);
  });

  it("nothing leaves a place that sends nothing by itself, but what somebody here sends does", async () => {
    await plan();
    const id = await book();
    await b.inOrg((tx) =>
      new DrizzleMessagingRepository(tx, b.orgId, b.crypto).setKillSwitch(at.propertyId, true),
    );
    await morning(1);
    expect([said(), await turns()]).toEqual([[], ["yours stopped"]]);
    const [first] = await b.inOrg((tx) =>
      new DrizzlePaymentScheduleRepository(tx, b.orgId).list(id),
    );
    expect(await askForPayment(b.worker, b.orgId, first!.id, b.inOrg)).toBe("asked");
    await b.work();
    expect(said()).toHaveLength(1);
  });
});
