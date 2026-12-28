import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakePaymentProvider, Id, type Mailer } from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzlePaymentRuleRepository,
  DrizzleStayQuoteRepository,
  sql,
} from "@pms/db";
import {
  confirmBooking,
  createHold,
  expireHolds,
  saveHoldGuest,
  type EngineDeps,
} from "./booking-engine.js";
import { systemRunner } from "./channels.js";
import { openTestHouse } from "./house.fixtures.js";
import {
  bookQuote,
  deliverQuote,
  draftQuote,
  extendQuote,
  forgetOldQuotes,
  offerOpened,
  offerView,
  quoteUrl,
  remindOfQuotes,
  saveQuote,
  sendQuote,
  takeQuote,
  withdrawQuote,
  type StayQuoteTermsInput,
} from "./stay-quotes.js";

type Mail = Parameters<Mailer["send"]>[0];

let h: Awaited<ReturnType<typeof openTestHouse>>;
let payments: FakePaymentProvider;
let deps: EngineDeps & { appUrl: string };
const mails: Mail[] = [];

beforeAll(async () => {
  h = await openTestHouse("o-quote");
});
beforeEach(async () => {
  h.clock.set("2026-10-01T09:00:00Z");
  // what an earlier test left at its checkout is not this one's
  await h.query(
    sql`update booking_hold set state = 'released', payment_check_at = null where state <> 'converted'`,
  );
  await h.newListing();
  payments = new FakePaymentProvider();
  mails.length = 0;
  deps = {
    db: h.handle.db,
    log: h.log,
    payments,
    mailer: { send: (m) => Promise.resolve(void mails.push(m)) },
    ...h.deps(),
  };
});
afterAll(() => h.close());

const terms = (over: Partial<StayQuoteTermsInput> = {}): StayQuoteTermsInput => ({
  ratePlanId: h.at.ratePlanId,
  arrivalDate: "2026-11-10",
  departureDate: "2026-11-14",
  adults: 2,
  children: 0,
  nightsMinor: 36_000,
  extras: [],
  payNow: "nothing",
  validDays: 3,
  guest: { name: "Clara", surname: "Vidal", email: "clara@example.com", phone: null },
  language: "en",
  words: null,
  keepFree: true,
  remind: true,
  ...over,
});
const save = (over: Partial<StayQuoteTermsInput> = {}, id: string | null = null) =>
  h.run((tx) => saveQuote(deps, tx, h.ORG, terms(over), { id, userId: h.MANAGER }));
const view = async (id: string) => (await h.run((tx) => offerView(deps, tx, h.ORG, id)))!;
const take = async (id: string) => (await h.run((tx) => takeQuote(deps, tx, h.ORG, id)))!;
const hold = (id: string) =>
  h.run((tx) => new DrizzleBookingEngineRepository(tx, h.ORG, h.crypto).hold(id));
const pay = (holdId: string, token: string | null = "tok_visa", key = "k") =>
  confirmBooking(
    deps,
    h.ORG,
    { holdId, idempotencyKey: `${key}-${holdId}`, paymentMethodToken: token },
    systemRunner(h.handle.db, h.ORG),
  );
/** What is left of the listing, night by night, from 9 to 14 November. */
const left = async () =>
  (
    await h.query<{ available: number }>(
      sql`select available from availability_day where room_type_id = ${h.at.roomTypeId}
          and date between '2026-11-09' and '2026-11-14' order by date`,
    )
  ).map((r) => r.available);
const deliver = async () => {
  const events = await h.work();
  for (const e of events) if (e.type === "quote.send") await deliverQuote(deps, e);
  return events;
};
const night = (values: Record<string, unknown>, date: string) =>
  h.query(
    sql`update rate_day set values = values || ${JSON.stringify(values)}::jsonb where rate_plan_id = ${h.at.ratePlanId} and date = ${date}`,
  );

describe("what a quote starts from (spec 10 §10.5b)", () => {
  it("takes the booking site's price, says why the site would not sell the stay, and offers it all the same", async () => {
    const draft = (over: Partial<StayQuoteTermsInput> = {}) =>
      h.run((tx) => draftQuote(deps, tx, h.ORG, terms({ nightsMinor: null, ...over })));
    expect(await draft()).toMatchObject({
      site: { nights: 4, free: true, refusals: [] },
      listMinor: 40_000,
      quote: { roomMinor: 40_000, totalMinor: 40_000 },
      // the end of the third day from now, in Lisbon
      validUntil: "2026-10-04T22:59:00.000Z",
    });
    // the discount for booking direct is part of the site's price
    await h.query(
      sql`update property set settings = jsonb_set(settings, '{pricing}', '{"discounts": {"weeklyBps": 1000}}') where id = ${h.at.propertyId}`,
    );
    const week = await draft({ departureDate: "2026-11-17" });
    expect(week.site.refusals).toEqual([]);
    expect([week.listMinor, week.quote.totalMinor]).toEqual([63_000, 63_000]);
    await night({ minStayArrival: 5, closedToArrival: true }, "2026-11-10");
    const closed = await draft();
    expect(closed.site.refusals).toEqual([{ code: "min_stay", n: 5 }, { code: "arrival" }]);
    expect([closed.listMinor, closed.quote.totalMinor]).toEqual([null, 40_000]);
    await expect(draft({ arrivalDate: "2026-09-30" })).rejects.toMatchObject({ code: "dates" });
    await expect(draft({ departureDate: "2026-11-10" })).rejects.toMatchObject({ code: "dates" });
    // past the calendar there is no price to start from, and the host's own is enough
    const far = { arrivalDate: "2027-06-01", departureDate: "2027-06-03" };
    await expect(draft(far)).rejects.toMatchObject({ code: "price" });
    expect((await draft({ ...far, nightsMinor: 30_001 })).quote.nightly).toEqual({
      "2027-06-01": 15_000,
      "2027-06-02": 15_001,
    });
  });

  it("never offers a night that somebody else has", async () => {
    await h.direct("2026-11-12", "2026-11-13");
    const d = await h.run((tx) => draftQuote(deps, tx, h.ORG, terms()));
    expect(d.taken).toEqual(["2026-11-12"]);
    expect(d.site.refusals).toEqual([{ code: "taken" }]);
    await expect(save()).rejects.toMatchObject({ code: "taken" });
    await expect(save({ guest: { ...terms().guest, name: " " } })).rejects.toMatchObject({
      code: "guest",
    });
  });
});

describe("a quote and its guest (spec 10 §10.5b)", () => {
  it("keeps the nights, is opened, taken and paid, and becomes a booking at the host's price", async () => {
    await h.query(
      sql`insert into booking_engine_settings (property_id, org_id, taxes) values (${h.at.propertyId}, ${h.ORG},
            '{"vatBps": 1000, "cityTaxPerPersonNightMinor": 200, "cityTaxMaxNights": null}')`,
    );
    await night({ rate: 30_000 }, "2026-11-13");
    const id = await save({ payNow: { percentBps: 5000 }, nightsMinor: 54_000 });
    expect(await left()).toEqual([1, 0, 0, 0, 0, 1]);
    await h.run((tx) => sendQuote(deps, tx, h.ORG, id));
    await deliver();
    const url = await h.run((tx) => quoteUrl(deps, tx, h.ORG, id));
    expect(url).toMatch(/^https:\/\/pms\.example\/offer\/\w+$/);
    // 540.00 and 10% VAT, and the city tax of two people for four nights
    expect(mails).toMatchObject([
      {
        to: "clara@example.com",
        template: "quote_offer",
        params: { url, kept: "yes", total: "€610", until: "Sunday 4 October at 23:59" },
      },
    ]);

    expect((await view(id)).quote.seenAt).toBeNull();
    await h.run((tx) => offerOpened(deps, tx, h.ORG, id));
    expect(await view(id)).toMatchObject({
      standing: "open",
      // the listing is shown although its booking site was never switched on
      place: { title: expect.stringContaining("Chiado Loft") as string },
      quote: { seenAt: "2026-10-01T09:00:00Z", listMinor: 60_000 },
      // and nobody could pay that price anywhere, so nothing is crossed out
      listMinor: null,
    });
    await h.query(
      sql`update booking_engine_settings set enabled = true where property_id = ${h.at.propertyId}`,
    );
    expect((await view(id)).listMinor).toBe(60_000);
    // crossed out is what the site asks now, not what it asked when the quote was written
    await night({ rate: 27_000 }, "2026-11-13");
    expect((await view(id)).listMinor).toBe(57_000);

    const taken = await take(id);
    expect(taken).toMatchObject({ standing: "open", propertyId: h.at.propertyId });
    const holdId = "holdId" in taken ? taken.holdId : "";
    // the hold that kept the nights is the one that is paid: nothing is held twice
    expect(await take(id)).toEqual(taken);
    expect((await hold(holdId))!.guest).toMatchObject({
      name: "Clara",
      email: "clara@example.com",
    });
    const r = await pay(holdId);
    expect(r).toMatchObject({ state: "confirmed" });
    const bookingId = "bookingId" in r ? r.bookingId : "";
    expect([...payments.intents.values()].map((i) => i.req.amountMinor)).toEqual([30_500]);
    const events = await h.work();
    expect(await left()).toEqual([1, 0, 0, 0, 0, 1]);
    // each night keeps its share of the price, by what it is worth
    expect(
      await h.query(
        sql`select d.date::text as date, d.amount_minor::int as minor from booking_room_day d
            join booking_room r on r.id = d.booking_room_id where r.booking_id = ${bookingId} order by d.date`,
      ),
    ).toEqual([
      { date: "2026-11-10", minor: 9_000 },
      { date: "2026-11-11", minor: 9_000 },
      { date: "2026-11-12", minor: 9_000 },
      { date: "2026-11-13", minor: 27_000 },
    ]);
    expect(await view(id)).toMatchObject({
      standing: "accepted",
      quote: { bookingId, acceptedAt: "2026-10-01T09:00:00Z" },
    });
    expect(h.notices(events)).toMatchObject([
      { kind: "quote_accepted", to: h.MANAGER, params: { amount: "€610", from: "2026-11-10" } },
    ]);
    expect(mails.at(-1)).toMatchObject({
      template: "booking_confirmation",
      params: { total: "€610", dueNow: "€305" },
    });
    expect(await take(id)).toEqual({ standing: "accepted" });
  });

  it("can be changed after it was sent: the same address, a new price, and no checkout left with the old one", async () => {
    const id = await save();
    const url = await h.run((tx) => quoteUrl(deps, tx, h.ORG, id));
    await h.run((tx) => sendQuote(deps, tx, h.ORG, id));
    await h.run((tx) => offerOpened(deps, tx, h.ORG, id));
    const before = await take(id);
    const old = "holdId" in before ? before.holdId : "";

    // a night later, and dearer: the first night opens again
    await save(
      {
        arrivalDate: "2026-11-11",
        departureDate: "2026-11-15",
        nightsMinor: 38_000,
        validDays: null,
      },
      id,
    );
    expect(await left()).toEqual([1, 1, 0, 0, 0, 0]);
    expect(await h.run((tx) => quoteUrl(deps, tx, h.ORG, id))).toBe(url);
    expect(await view(id)).toMatchObject({
      standing: "open",
      quote: { seenAt: null, validUntil: "2026-10-04T22:59:00Z", quote: { totalMinor: 38_000 } },
    });
    await h.run((tx) => sendQuote(deps, tx, h.ORG, id));
    await deliver();
    expect(mails.at(-1)).toMatchObject({ template: "quote_changed", params: { total: "€380" } });
    await expect(pay(old)).rejects.toMatchObject({ code: "hold_gone" });
    const now = await take(id);
    expect("holdId" in now && now.holdId).not.toBe(old);
    expect(await pay("holdId" in now ? now.holdId : "", null)).toMatchObject({
      state: "confirmed",
    });
    await expect(save({}, id)).rejects.toMatchObject({ code: "accepted" });
  });

  it("does not change under a guest who is paying", async () => {
    const id = await save({ payNow: "all" });
    const taken = await take(id);
    const holdId = "holdId" in taken ? taken.holdId : "";
    expect(await pay(holdId, "tok_3ds")).toMatchObject({ state: "requires_action" });
    await expect(save({ nightsMinor: 1 }, id)).rejects.toMatchObject({ code: "paying" });
    await expect(h.run((tx) => withdrawQuote(deps, tx, h.ORG, id))).rejects.toMatchObject({
      code: "paying",
    });
    // half an hour later they have gone away, and the host is free again
    h.clock.advance("PT31M");
    await h.query(
      sql`update booking_hold set updated_at = now() - interval '31 minutes' where id = ${holdId}`,
    );
    await h.run((tx) => withdrawQuote(deps, tx, h.ORG, id));
    expect((await view(id)).standing).toBe("withdrawn");
    expect(await left()).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it("is gone when the nights were not kept and somebody else has them, until they are free again", async () => {
    const id = await save({ keepFree: false });
    expect(await left()).toEqual([1, 1, 1, 1, 1, 1]);
    const other = await h.direct("2026-11-12", "2026-11-13");
    expect((await view(id)).standing).toBe("gone");
    expect(await take(id)).toEqual({ standing: "gone" });
    await h.query(sql`update booking set status = 'cancelled' where id = ${other}`);
    await h.query(
      sql`update booking_room_day set status = 'cancelled' where booking_room_id in (select id from booking_room where booking_id = ${other})`,
    );
    await h.query(
      sql`update availability_day set available = 1 where room_type_id = ${h.at.roomTypeId} and date = '2026-11-12'`,
    );
    // at the checkout they are kept for a quarter of an hour, like anybody's
    const taken = await take(id);
    expect(taken).toMatchObject({ standing: "open" });
    expect((await hold("holdId" in taken ? taken.holdId : ""))!.expiresAt).toBe(
      "2026-10-01T09:15:00.000Z",
    );
    expect(await left()).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it("ends when its time is up, gives the nights back, and can be given more time", async () => {
    const id = await save({ validDays: 2 });
    h.clock.set("2026-10-03T22:58:00Z");
    expect((await view(id)).standing).toBe("open");
    h.clock.set("2026-10-03T23:00:00Z");
    expect((await view(id)).standing).toBe("ended");
    expect(await take(id)).toEqual({ standing: "ended" });
    expect(await expireHolds(deps, h.ORG)).toBe(1);
    expect(await left()).toEqual([1, 1, 1, 1, 1, 1]);
    expect(await h.run((tx) => extendQuote(deps, tx, h.ORG, id, 1))).toBe(
      "2026-10-05T22:59:00.000Z",
    );
    expect(await left()).toEqual([1, 0, 0, 0, 0, 1]);
    // a day more counts from its end while it is good, and never beyond the arrival
    expect(await h.run((tx) => extendQuote(deps, tx, h.ORG, id, 60))).toBe(
      "2026-11-10T23:59:00.000Z",
    );
    expect((await view(id)).quote.hold?.expiresAt).toBe("2026-11-10T23:59:00Z");
  });

  it("is reminded of once, by day, in the last day of an offer that is still good", async () => {
    const id = await save();
    await h.run((tx) => sendQuote(deps, tx, h.ORG, id));
    await deliver();
    h.clock.set("2026-10-03T10:00:00Z");
    expect(await remindOfQuotes(deps)).toBe(0);
    h.clock.set("2026-10-04T03:00:00Z");
    expect(await remindOfQuotes(deps)).toBe(0);
    h.clock.set("2026-10-04T10:00:00Z");
    expect(await remindOfQuotes(deps)).toBe(1);
    await deliver();
    expect(mails.map((m) => m.template)).toEqual(["quote_offer", "quote_reminder"]);
    h.clock.set("2026-10-04T11:00:00Z");
    expect(await remindOfQuotes(deps)).toBe(0);
  });

  it("is not mailed any more once it was taken back", async () => {
    const id = await save();
    await h.run((tx) => sendQuote(deps, tx, h.ORG, id));
    await h.run((tx) => withdrawQuote(deps, tx, h.ORG, id));
    await deliver();
    expect(mails).toEqual([]);
    const silent = await save({ guest: { ...terms().guest, email: null } });
    await expect(h.run((tx) => sendQuote(deps, tx, h.ORG, silent))).rejects.toMatchObject({
      code: "no_address",
    });
  });

  it("is booked by a colleague when the guest said yes on the telephone", async () => {
    await h.run((tx) =>
      new DrizzlePaymentRuleRepository(tx, h.ORG).saveRule({
        id: Id.next(),
        name: "Deposit",
        trigger: "confirmation",
        offsetDays: 0,
        amount: { kind: "percent", percentBps: 3000 },
        propertyIds: [],
        channels: [],
        enabled: true,
        position: 0,
      }),
    );
    const id = await save({
      payNow: "all",
      guest: { name: "Nina", surname: "Holm", email: null, phone: "+47 900 00 000" },
    });
    const bookingId = await h.run((tx) => bookQuote(deps, tx, h.ORG, id, { mail: true, by: null }));
    const events = await h.work();
    // nothing was paid, nobody without an address is written to, and nobody is told what they did
    expect(mails).toEqual([]);
    expect(h.notices(events)).toEqual([]);
    const bill = await h.run((tx) =>
      new DrizzleBillingRepository(tx, h.ORG).foliosForBooking(bookingId),
    );
    expect(bill[0]!.payments).toEqual([]);
    const schedule = await h.run((tx) =>
      new DrizzlePaymentRuleRepository(tx, h.ORG).listSchedule(bookingId),
    );
    expect(schedule).toMatchObject([{ name: "Deposit", amountMinor: 10_800, dueOn: "2026-10-01" }]);
    expect((await view(id)).standing).toBe("accepted");
    await h.query(sql`update payment_rule set enabled = false`);
  });

  it("forgets whom it was for half a year after it ended", async () => {
    const id = await save({ words: "See you soon" });
    h.clock.set("2027-03-01T09:00:00Z");
    await h.query(sql`update stay_quote set updated_at = '2026-10-01' where id = ${id}`);
    expect(await forgetOldQuotes(deps)).toBe(0);
    h.clock.set("2027-04-15T09:00:00Z");
    expect(await forgetOldQuotes(deps)).toBeGreaterThan(0);
    const row = await h.run((tx) =>
      new DrizzleStayQuoteRepository(tx, h.ORG, h.crypto).get(id, "2027-04-15T09:00:00Z"),
    );
    expect(row).toMatchObject({ guest: null, words: null, quote: { totalMinor: 36_000 } });
  });
});

describe("rooms and money of the checkout (spec 10 §10.2, §10.4)", () => {
  const guest = {
    name: "Clara",
    surname: "Vidal",
    email: "clara@example.com",
    phone: null,
    language: "en",
    requests: null,
  };
  const book = (over: Record<string, unknown> = {}) =>
    h.run(async (tx) => {
      const r = await createHold(deps, tx, h.ORG, {
        propertyId: h.at.propertyId,
        roomTypeId: h.at.roomTypeId,
        ratePlanId: h.at.ratePlanId,
        arrivalDate: "2026-11-10",
        departureDate: "2026-11-14",
        adults: 2,
        children: 0,
        childAges: [],
        extras: [],
        promoCode: null,
        locale: "en",
        ...over,
      });
      await saveHoldGuest(deps, tx, h.ORG, r.holdId, guest, false);
      return r.holdId;
    });
  const prepay = () =>
    h.query(
      sql`insert into booking_engine_settings (property_id, org_id, guarantee) values (${h.at.propertyId}, ${h.ORG}, '{"kind": "prepay"}')`,
    );

  it("gives the last room to one of two guests who pressed at the same moment", async () => {
    await book();
    // the second one had read the calendar before the first one was written
    await h.query(
      sql`update availability_day set available = 1 where room_type_id = ${h.at.roomTypeId}`,
    );
    await expect(book()).rejects.toMatchObject({ code: "not_available" });
    expect(
      await h.query(
        sql`select count(*)::int as n from booking_hold where property_id = ${h.at.propertyId}`,
      ),
    ).toEqual([{ n: 1 }]);
  });

  it("books the nights at the prices the guest saw, although they changed since", async () => {
    const holdId = await book();
    await night({ rate: 55_000 }, "2026-11-10");
    const r = await pay(holdId, null);
    const [b] = await h.query<{ total: number }>(
      sql`select total_amount_minor::int as total from booking where id = ${"bookingId" in r ? r.bookingId : ""}`,
    );
    expect(b!.total).toBe(40_000);
  });

  it("charges nobody for a room that went to somebody else while they were typing", async () => {
    await prepay();
    const holdId = await book();
    h.clock.advance("PT16M");
    // their time is up, but nobody came: they still get it
    expect(await pay(holdId)).toMatchObject({ state: "confirmed" });
    const late = await book({ arrivalDate: "2026-11-20", departureDate: "2026-11-22" });
    h.clock.advance("PT16M");
    await h.direct("2026-11-20", "2026-11-21");
    await expect(pay(late)).rejects.toMatchObject({ code: "hold_gone" });
    expect(payments.intents.size).toBe(1);
  });

  it("makes the booking of a payment that arrives after the room was given back, or tells a person", async () => {
    await prepay();
    const holdId = await book();
    const other = await book({ arrivalDate: "2026-11-20", departureDate: "2026-11-22" });
    expect(await pay(holdId, "tok_3ds")).toMatchObject({ state: "requires_action" });
    expect(await pay(other, "tok_3ds")).toMatchObject({ state: "requires_action" });
    // the page stays open, and the service says that nothing was paid yet
    const open = new Map([...payments.intents].map(([k, v]) => [k, v] as const));
    const real = payments.confirmIntent.bind(payments);
    payments.confirmIntent = (intentId) =>
      Promise.resolve({ intentId, status: open.has(intentId) ? "requires_action" : "failed" });
    h.clock.advance("PT50M");
    expect(await expireHolds(deps, h.ORG)).toBe(2);
    expect(await left()).toEqual([1, 1, 1, 1, 1, 1]);
    await h.direct("2026-11-21", "2026-11-22");
    await h.work();

    // two hours later both are paid
    payments.confirmIntent = real;
    h.clock.advance("PT2H");
    expect(await expireHolds(deps, h.ORG)).toBe(0);
    expect((await hold(holdId))!.state).toBe("converted");
    expect(await left()).toEqual([1, 0, 0, 0, 0, 1]);
    expect((await hold(other))!.state).toBe("expired");
    const notices = h.notices(await h.work()).filter((n) => n.kind === "paid_too_late");
    expect(notices).toMatchObject([
      {
        params: { amount: "€200", from: "2026-11-20", to: "2026-11-22", reference: "pi_fake_0002" },
      },
    ]);
    // told once
    h.clock.advance("PT2H");
    await expireHolds(deps, h.ORG);
    expect(h.notices(await h.work())).toEqual([]);
  });

  it("books what the guest of a changed offer paid on the page they had open", async () => {
    const id = await save({ payNow: "all", nightsMinor: 36_000 });
    const taken = await take(id);
    const holdId = "holdId" in taken ? taken.holdId : "";
    await pay(holdId, "tok_3ds");
    h.clock.advance("PT31M");
    await h.query(
      sql`update booking_hold set updated_at = now() - interval '31 minutes' where id = ${holdId}`,
    );
    await save({ payNow: "all", nightsMinor: 39_000 }, id);
    expect((await hold(holdId))!.state).toBe("released");
    h.clock.advance("PT1H");
    await expireHolds(deps, h.ORG);
    expect((await hold(holdId))!.state).toBe("converted");
    expect(await left()).toEqual([1, 0, 0, 0, 0, 1]);
    const [b] = await h.query<{ total: number }>(
      sql`select total_amount_minor::int as total from booking where id = ${(await hold(holdId))!.bookingId}`,
    );
    expect(b!.total).toBe(36_000);
    expect((await view(id)).standing).toBe("accepted");
  });
});
