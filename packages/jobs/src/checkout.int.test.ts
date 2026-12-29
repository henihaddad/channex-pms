import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  FakePaymentProvider,
  Id,
  LocalDate,
  type Crypto,
  type Mailer,
  type PaymentProvider,
  type StuckStep,
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleBookingEngineRepository,
  DrizzlePaymentAttemptRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePaymentScheduleRepository,
  DrizzlePropertyRepository,
  DrizzleTermsRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
  type ScheduledPayment,
} from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { createLogger } from "@pms/runtime";
import {
  createHold,
  enableDirectChannel,
  saveHoldGuest,
  type EngineDeps,
} from "./booking-engine.js";
import { confirmBooking, expireHolds, type ConfirmResult } from "./checkout.js";
import { moneyToGiveBack } from "./give-back.js";
import { chargeKeptCard, collectDuePayments, payScheduled } from "./payments.js";
import { sweepPayments } from "./payments-sweep.js";
import { seeToMoney } from "./stuck-money.js";
import { HostedPayments } from "./testing/hosted-payments.js";

/**
 * Spec 10 §10.4d: every try to pay is written down before the processor is asked, so an answer that
 * gets lost is looked up. Nobody pays twice, whoever paid has a booking, and money that comes when
 * there is no use for it any more goes back by itself.
 */
let handle: DbHandle;
const ORG = Id.next();
const START = "2026-03-02T10:00:00Z";
const clock = new FakeClock(START);
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const mails: Array<Parameters<Mailer["send"]>[0]> = [];
let cards: FakePaymentProvider;
let pages: HostedPayments;
let deps: EngineDeps;
let place: { property: string; room: string; plan: string };
const run = <T>(fn: Parameters<typeof asSystem<T>>[2]) => asSystem(handle.db, ORG, fn);
/** As the guest on the site of a host with this processor. */
const at = (payments: PaymentProvider): EngineDeps => ({ ...deps, payments });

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
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-tries", country: "PT", defaultCurrency: "EUR" }),
  );
  await run(async (tx) => {
    const made = await createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 400,
        webhookCredentials: async () => ({ token: "tok-tries", secretSealed: "s:x" }),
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
    // half now, the rest two weeks before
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
      currency: null,
      propertyIds: [],
      channels: ["direct"],
      enabled: true,
      position: 0,
    });
  });
});
afterAll(() => handle.close());
beforeEach(() => {
  mails.length = 0;
  cards = new FakePaymentProvider();
  pages = new HostedPayments();
  clock.set(START);
});

/** Two nights at €100 each, chosen by a guest who has given their name: €100 is due now. */
async function checkout(arrival: string, name = "Ana", news = false): Promise<string> {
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
  await run((tx) =>
    saveHoldGuest(
      deps,
      tx,
      ORG,
      hold.holdId,
      {
        name,
        surname: "Silva",
        email: `${name.toLowerCase()}@example.com`,
        phone: null,
        language: "en",
        requests: null,
      },
      news,
    ),
  );
  return hold.holdId;
}
/** With a card typed on our page, or none: what became of the last one? */
const withCard = (holdId: string, token: string | null) =>
  confirmBooking(at(cards), ORG, { holdId, paymentMethodToken: token }, run);
/** On the page of a processor of its own; `back`: the guest returns from there. */
const onPage = (holdId: string, back = false) =>
  confirmBooking(at(pages), ORG, { holdId, paymentMethodToken: null, back }, run);
const sweep = (payments: PaymentProvider) => sweepPayments(at(payments));
const bookingOf = (r: ConfirmResult): string => {
  if (r.state !== "confirmed") throw new Error(r.state);
  return r.bookingId;
};
const received = (bookingId: string) =>
  run((tx) => new DrizzleTermsRepository(tx, ORG).stay(bookingId)).then((s) => s!.receivedMinor);
const lastTry = (holdId: string) =>
  run((tx) => new DrizzlePaymentAttemptRepository(tx, ORG).latest({ holdId })).then((a) => a!);
const holdOf = (id: string) =>
  run((tx) => new DrizzleBookingEngineRepository(tx, ORG, crypto).hold(id)).then((h) => h!);
const freeOn = async (date: string): Promise<number> => {
  const [r] = await run((tx) =>
    rawRows<{ available: number }>(
      tx,
      sql`select available from availability_day where room_type_id = ${place.room} and date = ${date}`,
    ),
  );
  return r!.available;
};
const captured = () => [...cards.intents.values()].filter((i) => i.status === "succeeded");
/** The alerts about money that did not go back. */
const stuck = () =>
  run((tx) => new DrizzleAnalyticsRepository(tx, ORG).standing(["refund_refused"]));

describe("news from the host (spec 08 GST-3)", () => {
  it("is wanted by the guest who ticked it, from their booking on", async () => {
    const wants = async (arrival: string, name: string, news: boolean) => {
      const id = await checkout(arrival, name, news);
      const booking = bookingOf(await withCard(id, "tok_visa"));
      const [g] = await run((tx) =>
        rawRows<{ news: boolean }>(
          tx,
          sql`select g.news_at is not null as news
              from booking b join guest g on g.id = b.guest_id where b.id = ${booking}`,
        ),
      );
      return g!.news;
    };
    expect(await wants("2026-07-01", "Nora", true)).toBe(true);
    expect(await wants("2026-07-04", "Otto", false)).toBe(false);
  });
});

describe("an answer that gets lost on the way", () => {
  it("is asked for once more with the same key: the guest notices nothing", async () => {
    const id = await checkout("2026-04-01");
    cards.loseAnswers = 1;
    expect(await received(bookingOf(await withCard(id, "tok_visa")))).toBe(10_000);
    expect(captured()).toHaveLength(1);
  });

  it("asks the guest to wait, never to pay again, and finds the payment when they come back", async () => {
    const id = await checkout("2026-04-04");
    expect(await withCard(id, "tok_lost")).toEqual({ state: "waiting", holdId: id });
    // not even a second card is charged before it is known what became of the first
    expect((await withCard(id, null)).state).toBe("confirmed");
    const booking = bookingOf(await withCard(id, "tok_visa"));
    expect(cards.intents.size).toBe(1);
    expect(await received(booking)).toBe(10_000);
    expect(mails.map((m) => m.template)).toEqual(["booking_confirmation"]);
  });

  it("makes the booking when the guest has closed the page", async () => {
    const id = await checkout("2026-04-07");
    await withCard(id, "tok_lost");
    expect(await sweep(cards)).toEqual({ paid: 0, failed: 0, dropped: 0 });
    clock.advance({ minutes: 2 });
    expect(await sweep(cards)).toEqual({ paid: 1, failed: 0, dropped: 0 });
    expect(await sweep(cards)).toEqual({ paid: 0, failed: 0, dropped: 0 });
    expect(await received((await holdOf(id)).bookingId!)).toBe(10_000);
    expect(mails.map((m) => m.template)).toEqual(["booking_confirmation"]);
  });

  it("lets the guest pay with another card once it is sure that nothing arrived", async () => {
    const id = await checkout("2026-04-10");
    cards.unreachable = 2;
    expect((await withCard(id, "tok_visa")).state).toBe("waiting");
    expect((await withCard(id, "tok_visa")).state).toBe("waiting");
    clock.advance({ minutes: 2 });
    expect(await withCard(id, null)).toMatchObject({
      state: "declined",
      reason: "the card processor never received it",
    });
    // their page may ask again, and gets the same answer
    expect((await withCard(id, null)).state).toBe("declined");
    expect(await received(bookingOf(await withCard(id, "tok_visa")))).toBe(10_000);
    expect(captured()).toHaveLength(1);
  });

  it("keeps the room when the booking cannot be written, and writes it a minute later", async () => {
    const id = await checkout("2026-04-13");
    let broken = 1;
    const shaky: EngineDeps = {
      ...at(cards),
      crypto: {
        ...crypto,
        seal: async (p) => {
          if (broken-- > 0) throw new Error("no key");
          return crypto.seal(p);
        },
      },
    };
    expect(
      await confirmBooking(shaky, ORG, { holdId: id, paymentMethodToken: "tok_visa" }, run),
    ).toEqual({ state: "waiting", holdId: id });
    expect(await holdOf(id)).toMatchObject({ state: "held", bookingId: null });
    clock.advance({ minutes: 20 });
    expect(await expireHolds(at(cards))).toBe(0);
    expect(await sweep(cards)).toMatchObject({ paid: 1 });
    expect(await received((await holdOf(id)).bookingId!)).toBe(10_000);
    expect(captured()).toHaveLength(1);
  });
});

describe("a guest who takes their time", () => {
  it("lets go of the first card when they take another one while their bank is asking", async () => {
    const id = await checkout("2026-04-16");
    expect((await withCard(id, "tok_3ds")).state).toBe("requires_action");
    const first = (await lastTry(id)).intentRef!;
    const booking = bookingOf(await withCard(id, "tok_visa"));
    expect(cards.released).toEqual([first]);
    // their bank says yes to the first one after all: there is nothing left to pay
    expect((await cards.confirmIntent(first)).status).toBe("failed");
    expect(await received(booking)).toBe(10_000);
    clock.advance({ minutes: 60 });
    expect(await sweep(cards)).toEqual({ paid: 0, failed: 0, dropped: 0 });
  });

  it("keeps the room while their bank is asking, then lets go of the payment and of the room", async () => {
    const id = await checkout("2026-04-19");
    await withCard(id, "tok_3ds");
    clock.advance({ minutes: 39 });
    expect(await expireHolds(at(cards))).toBe(0);
    expect(await freeOn("2026-04-19")).toBe(0);
    clock.advance({ minutes: 1 });
    expect(await expireHolds(at(cards))).toBe(1);
    expect(await freeOn("2026-04-19")).toBe(1);
    expect(cards.released).toHaveLength(1);
    expect((await lastTry(id)).state).toBe("dropped");
  });

  it("goes on after their time ran out, as long as nobody else came", async () => {
    const id = await checkout("2026-04-22");
    clock.advance({ minutes: 20 });
    await expireHolds(at(cards));
    expect(await freeOn("2026-04-22")).toBe(1);
    const booking = bookingOf(await withCard(id, "tok_visa"));
    expect(await received(booking)).toBe(10_000);
    expect(await freeOn("2026-04-22")).toBe(0);
  });

  it("is charged nothing once somebody else has the room", async () => {
    const late = await checkout("2026-04-25");
    clock.advance({ minutes: 20 });
    await expireHolds(at(cards));
    await withCard(await checkout("2026-04-26", "Rui"), "tok_visa");
    await expect(withCard(late, "tok_visa")).rejects.toMatchObject({ code: "hold_gone" });
    expect(captured()).toHaveLength(1);
  });
});

describe("a payment that comes when the room was given back (BE-5)", () => {
  /** Somebody opens the processor's page, and is still on it when the room is given back. */
  const leftOpen = async (arrival: string): Promise<{ id: string; page: string }> => {
    const id = await checkout(arrival);
    expect((await onPage(id)).state).toBe("requires_action");
    const page = pages.last;
    clock.advance({ minutes: 41 });
    expect(await expireHolds(at(pages))).toBe(1);
    expect((await lastTry(id)).state).toBe("left");
    return { id, page };
  };
  /** The next time the job looks: every ten minutes by now. */
  const lookLater = async () => {
    clock.set("2026-03-02T11:00:00Z");
    return sweep(pages);
  };

  it("becomes the booking when nobody else has taken the room", async () => {
    const { id, page } = await leftOpen("2026-05-01");
    pages.pay(page);
    expect(await lookLater()).toMatchObject({ paid: 1 });
    expect(await received((await holdOf(id)).bookingId!)).toBe(10_000);
    expect(await freeOn("2026-05-01")).toBe(0);
    expect(pages.refunds).toEqual([]);
  });

  it("goes back by itself when somebody has, and the guest reads so", async () => {
    const { id, page } = await leftOpen("2026-05-04");
    bookingOf(await withCard(await checkout("2026-05-05", "Rui"), "tok_visa"));
    mails.length = 0;
    // back without having paid: the room is somebody else's, and no new page is opened
    const opened = pages.created.length;
    await expect(onPage(id, true)).rejects.toMatchObject({ code: "hold_gone" });
    expect(pages.created).toHaveLength(opened);
    pages.pay(page);
    await expect(onPage(id, true)).rejects.toMatchObject({ code: "paid_back" });
    await lookLater();
    expect(pages.refunds).toMatchObject([{ intentId: `pay_${page}`, amountMinor: 10_000 }]);
    expect(await lastTry(id)).toMatchObject({
      state: "returned",
      failure: null,
      refundRef: `r_pay_${page}`,
    });
    expect(mails).toMatchObject([
      {
        to: "ana@example.com",
        template: "payment_returned",
        params: { amount: "€100.00", arrival: "2026-05-04", departure: "2026-05-06", sent: "1" },
      },
    ]);
    expect(mails[0]!.params.url).toBe(
      `https://pms.example/book/${place.property}?arrival=2026-05-04&departure=2026-05-06`,
    );
    await expect(onPage(id, true)).rejects.toMatchObject({ code: "paid_back" });
    const [logged] = await run((tx) =>
      rawRows<{ after: Record<string, unknown> }>(
        tx,
        sql`select after from audit_log where action = 'payment:refund' and subject->>'id' = ${id}`,
      ),
    );
    expect(logged?.after).toMatchObject({ amountMinor: 10_000, why: "room_gone" });
  });

  it("is asked for again with the same key until it is known that it went", async () => {
    const { id, page } = await leftOpen("2026-05-08");
    await withCard(await checkout("2026-05-08", "Rui"), "tok_visa");
    pages.pay(page);
    pages.refunding = "silent";
    mails.length = 0;
    await lookLater();
    expect(await lastTry(id)).toMatchObject({ state: "returning", failure: null });
    expect(mails).toEqual([]);
    pages.refunding = "succeeded";
    clock.advance({ minutes: 10 });
    await sweep(pages);
    expect(await lastTry(id)).toMatchObject({ state: "returned" });
    expect(new Set(pages.refunds.map((r) => r.key)).size).toBe(1);
    expect(mails.map((m) => [m.template, m.params.sent])).toEqual([["payment_returned", "1"]]);
  });

  it("is sent once more the next day where the processor refuses, and the guest reads when it went", async () => {
    const refused = await leftOpen("2026-05-11");
    await withCard(await checkout("2026-05-11", "Rui"), "tok_visa");
    pages.pay(refused.page);
    pages.refunding = "failed";
    mails.length = 0;
    await lookLater();
    expect(await lastTry(refused.id)).toMatchObject({ state: "returning", failure: "refused" });
    // the guest is told that it comes, not that it is on its way
    expect(mails.map((m) => [m.template, m.params.sent])).toEqual([
      ["payment_returned", undefined],
    ]);
    const { id: tryId } = await lastTry(refused.id);
    expect((await stuck()).get(`payment:${tryId}`)?.params).toMatchObject({
      minor: 10_000,
      why: "other",
      again: 1,
    });
    clock.advance({ minutes: 60 });
    await sweep(pages);
    expect(pages.refunds).toHaveLength(1);
    // still no: nobody writes to the guest a second time
    clock.advance({ minutes: 20 * 60 });
    await sweep(pages);
    expect(mails).toHaveLength(1);
    pages.refunding = "succeeded";
    clock.advance({ minutes: 21 * 60 });
    await sweep(pages);
    expect(await lastTry(refused.id)).toMatchObject({ state: "returned", failure: null });
    expect(new Set(pages.refunds.map((r) => r.key)).size).toBe(3);
    expect(mails.at(-1)!.params.sent).toBe("1");
    expect((await stuck()).has(`payment:${tryId}`)).toBe(false);
  });

  it("waits for a person where nobody answers for most of a day", async () => {
    const { id, page } = await leftOpen("2026-05-14");
    await withCard(await checkout("2026-05-14", "Rui"), "tok_visa");
    pages.pay(page);
    pages.refunding = "silent";
    await lookLater();
    clock.advance({ minutes: 21 * 60 });
    await sweep(pages);
    expect(await lastTry(id)).toMatchObject({ state: "returning", failure: "no answer" });
    const asked = pages.refunds.length;
    clock.advance({ minutes: 21 * 60 });
    await sweep(pages);
    expect(pages.refunds).toHaveLength(asked);
    const { id: tryId } = await lastTry(id);
    const see = (step: StuckStep) =>
      seeToMoney(at(pages), ORG, "payment", { id: tryId, step, method: "bank_transfer" }, run);
    expect(await see("byHand")).toEqual({ state: "closed" });
    // it belongs to no booking, so the list has to say whose it is
    const list = await run((tx) => moneyToGiveBack(deps, tx, ORG));
    expect(list.filter((r) => r.stuck?.id === tryId)).toMatchObject([
      { guest: "Ana Silva", bookingId: null, why: "stuck", amountMinor: 10_000 },
    ]);
    expect(await see("notGone")).toEqual({ state: "open" });
    expect((await stuck()).get(`payment:${tryId}`)?.params).toMatchObject({ why: "other" });
    mails.length = 0;
    pages.refunding = "failed";
    expect(await see("again")).toEqual({ state: "refused", why: "other" });
    expect(await see("byHand")).toEqual({ state: "done" });
    expect(await see("byHand")).toEqual({ state: "closed" });
    expect(await lastTry(id)).toMatchObject({ state: "returned", failure: null, refundRef: null });
    expect((await stuck()).has(`payment:${tryId}`)).toBe(false);
    // whoever gave it back another way has spoken to the guest
    expect(mails).toEqual([]);
  });

  it("goes back when the same stay was paid on another page, and the booking stands", async () => {
    const { id, page } = await leftOpen("2026-05-17");
    // the guest starts again from the checkout they still have open, and pays there
    expect((await onPage(id)).state).toBe("requires_action");
    expect(pages.last).not.toBe(page);
    pages.pay(pages.last);
    const booking = bookingOf(await onPage(id, true));
    mails.length = 0;
    pages.pay(page);
    expect(await lookLater()).toMatchObject({ paid: 1 });
    expect(pages.refunds).toMatchObject([{ intentId: `pay_${page}`, amountMinor: 10_000 }]);
    expect(mails.map((m) => [m.template, m.params.twice])).toEqual([["payment_returned", "1"]]);
    expect(await received(booking)).toBe(10_000);
    expect(bookingOf(await onPage(id, true))).toBe(booking);
  });

  it("gives up on a page nobody has paid on after a week", async () => {
    const { id } = await leftOpen("2026-05-20");
    clock.set("2026-03-09T11:00:00Z");
    expect(await sweep(pages)).toMatchObject({ dropped: 1 });
    expect((await lastTry(id)).state).toBe("dropped");
  });
});

describe("an amount that is due later", () => {
  /** Booked and paid for the first half; the rest is due two weeks before. */
  const booked = async (
    arrival: string,
    token: string,
  ): Promise<{ booking: string; due: ScheduledPayment }> => {
    await run(async (tx) => {
      // the other tests' bookings must not fall due when this one moves the clock
      await tx.execute(sql`delete from payment_attempt`);
      await tx.execute(sql`delete from payment_schedule`);
    });
    const booking = bookingOf(await withCard(await checkout(arrival), token));
    mails.length = 0;
    return { booking, due: await openAmount(booking) };
  };
  const openAmount = async (booking: string): Promise<ScheduledPayment> =>
    (await run((tx) => new DrizzlePaymentScheduleRepository(tx, ORG).list(booking))).find(
      (p) => p.state === "scheduled",
    )!;
  const pay = (id: string, token: string | null) =>
    payScheduled(
      at(cards),
      ORG,
      id,
      { paymentMethodToken: token, keepCard: false, returnUrl: "" },
      run,
    );

  it("is taken once when the answer to the guest's payment gets lost", async () => {
    const { booking, due } = await booked("2026-06-01", "tok_visa");
    expect(await pay(due.id, "tok_lost")).toEqual({ state: "waiting" });
    expect(await pay(due.id, null)).toEqual({ state: "paid" });
    expect(await pay(due.id, "tok_visa")).toEqual({ state: "paid" });
    expect(await received(booking)).toBe(20_000);
    expect(mails.map((m) => m.template)).toEqual(["payment_received"]);
  });

  it("is not asked for, nor charged again, while nobody knows whether the card was", async () => {
    const { booking, due } = await booked("2026-06-04", "tok_visa");
    clock.set("2026-05-21T10:00:00Z");
    cards.loseAnswers = 2;
    const none = { charged: 0, failed: 0, asked: 0, told: 0, cancelled: 0 };
    expect(await collectDuePayments(at(cards))).toEqual(none);
    expect(await collectDuePayments(at(cards))).toEqual(none);
    expect(await chargeKeptCard(at(cards), ORG, due.id, run)).toEqual({ state: "paid" });
    expect(await received(booking)).toBe(20_000);
    expect(captured()).toHaveLength(2);
  });

  it("tells the guest of a refusal nobody heard of at the time", async () => {
    const { booking } = await booked("2026-06-07", "tok_later");
    clock.set("2026-05-24T10:00:00Z");
    cards.loseAnswers = 2;
    expect(await collectDuePayments(at(cards))).toMatchObject({ failed: 0 });
    expect(mails).toEqual([]);
    clock.advance({ minutes: 2 });
    expect(await sweep(cards)).toEqual({ paid: 0, failed: 1, dropped: 0 });
    expect(await openAmount(booking)).toMatchObject({ attempts: 1, lastError: "card_declined" });
    // the collecting job writes to them, a quarter of an hour later at most
    expect(await collectDuePayments(at(cards))).toMatchObject({ charged: 0, failed: 0, asked: 1 });
    expect(mails.map((m) => m.template)).toEqual(["payment_declined"]);
  });
});
