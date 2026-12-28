import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakePaymentProvider, type Instalment } from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzlePaymentRequestRepository,
  DrizzlePaymentRuleRepository,
  rawRows,
  sql,
  type Tx,
} from "@pms/db";
import { cancelStay } from "./cancellation.js";
import { systemRunner, type TxRunner } from "./channels.js";
import { moneyQueue } from "./financials.js";
import { openTestHouse } from "./house.fixtures.js";
import { paymentsAhead } from "./instalments.js";
import { renderTemplate, runAutomation } from "./messaging.js";
import {
  askForPayment,
  checkAsk,
  checkPaymentAttempts,
  followUpPaymentLinks,
  linkOpened,
  payRequest,
  paymentUrl,
  payView,
  sendPaymentLink,
  withdrawPaymentLink,
  type PaymentJobDeps,
} from "./payment-requests.js";
import { collectDuePayments } from "./payments.js";

let h: Awaited<ReturnType<typeof openTestHouse>>;
let payments: FakePaymentProvider;
let deps: PaymentJobDeps;

beforeAll(async () => {
  h = await openTestHouse("o-pay");
  await h.newListing();
  payments = new FakePaymentProvider();
  deps = { db: h.handle.db, log: h.log, payments, ...h.deps() };
});
afterAll(() => h.close());

const rules = <T>(fn: (r: DrizzlePaymentRuleRepository) => Promise<T>) =>
  h.run((tx) => fn(new DrizzlePaymentRuleRepository(tx, h.ORG)));
const links = <T>(fn: (r: DrizzlePaymentRequestRepository) => Promise<T>) =>
  h.run((tx) => fn(new DrizzlePaymentRequestRepository(tx, h.ORG, h.crypto)));
const billing = <T>(fn: (r: DrizzleBillingRepository) => Promise<T>) =>
  h.run((tx) => fn(new DrizzleBillingRepository(tx, h.ORG)));

const share = (
  percentBps: number,
  days: number,
  dueOn: string,
  amountMinor: number,
): Instalment => ({
  ruleId: "0199d000-0000-7000-8000-00000000000a",
  name: "First part",
  dueOn,
  amountMinor,
  terms: {
    trigger: "before_arrival",
    offsetDays: days,
    amount: { kind: "percent", percentBps },
  },
});
const rest = (days: number, dueOn: string, amountMinor: number): Instalment => ({
  ruleId: "0199d000-0000-7000-8000-00000000000b",
  name: "Balance",
  dueOn,
  amountMinor,
  terms: { trigger: "before_arrival", offsetDays: days, amount: { kind: "remainder" } },
});
const plan = (stay: string, list: Instalment[]) => rules((r) => r.saveSchedule(stay, "EUR", list));
const schedule = async (stay: string) =>
  (await rules((r) => r.listSchedule(stay))).map((i) => [i.name, i.dueOn, i.amountMinor, i.state]);
const open = async (stay: string) => (await links((r) => r.stay(stay)))!.openMinor;
const pay = (
  requestId: string,
  token: string | null = "tok_visa",
  run = systemRunner(h.handle.db, h.ORG),
) =>
  payRequest(
    deps,
    h.ORG,
    { requestId, paymentMethodToken: token, returnUrl: "https://pms.example/pay/x?paid=1" },
    run,
  );
/** The database, and what somebody else does there just before its nth question. */
const meanwhile = (nth: number, doThis: () => Promise<unknown>): TxRunner => {
  let asked = 0;
  return (work) =>
    systemRunner(
      h.handle.db,
      h.ORG,
    )((tx) =>
      work(
        new Proxy(tx, {
          get: (real, key) =>
            key === "execute"
              ? async (query: Parameters<Tx["execute"]>[0]) => {
                  asked += 1;
                  if (asked === nth) await doThis();
                  return real.execute(query);
                }
              : (Reflect.get(real, key) as unknown),
        }),
      ),
    );
};
/** A guest whose stay was made at the desk, with an address to write to. */
const book = (from: string, to: string, over: Parameters<typeof h.direct>[2] = {}) =>
  h.direct(from, to, { email: "guest@example.com", ...over });
const written = async (stay: string) =>
  (await h.messages(stay)).filter((m) => m.author_type !== "guest").map((m) => m.body);
/** What the payment service was asked to charge for a stay. */
const charges = (stay: string) =>
  [...payments.intents.values()].filter((x) => x.req.metadata.booking_id === stay);
const day = (iso: string) => h.clock.set(`${iso}T10:00:00Z`);

describe("instalments (spec 10 §10.4b)", () => {
  it("follow the bill, and ask the guest by a link on their day", async () => {
    day("2026-10-01");
    const stay = await book("2026-11-10", "2026-11-14"); // 4 nights, 400.00
    await plan(stay, [share(3000, 30, "2026-10-11", 12_000), rest(7, "2026-11-03", 28_000)]);
    // the bill grows: both take their share of it
    const folio = await billing((b) => b.ensureFolio(stay));
    await billing((b) =>
      b.addLine(folio, {
        kind: "extra",
        description: "Transfer",
        date: "2026-10-01",
        amountMinor: 10_000,
      }),
    );
    day("2026-10-10");
    expect(await collectDuePayments(deps)).toMatchObject({ asked: 0 });
    day("2026-10-11");
    expect(await collectDuePayments(deps)).toEqual({
      charged: 0,
      asked: 1,
      failed: 0,
      cancelled: 0,
    });
    expect(await schedule(stay)).toEqual([
      ["First part", "2026-10-11", 15_000, "scheduled"],
      ["Balance", "2026-11-03", 35_000, "scheduled"],
    ]);
    const [message] = await written(stay);
    expect(message).toContain("The next payment for your stay at Chiado Loft 1");
    expect(message).toContain("€150.");
    // asked once, not every hour and not every day
    day("2026-10-12");
    expect(await collectDuePayments(deps)).toMatchObject({ asked: 0, failed: 0 });

    const [request] = await links((r) => r.list(stay));
    expect(await pay(request!.id)).toEqual({ state: "paid", amountMinor: 15_000 });
    expect(await schedule(stay)).toMatchObject([
      ["First part", "2026-10-11", 15_000, "paid"],
      ["Balance", "2026-11-03", 35_000, "scheduled"],
    ]);
    expect(await open(stay)).toBe(35_000);
    expect((await written(stay)).at(-1)).toContain("we have received €150");
  });

  it("are covered by a transfer that the host wrote down", async () => {
    day("2026-10-02");
    const stay = await book("2026-11-20", "2026-11-22"); // 200.00
    await plan(stay, [share(5000, 30, "2026-10-21", 10_000), rest(7, "2026-11-13", 10_000)]);
    const folio = await billing((b) => b.ensureFolio(stay));
    await billing((b) => b.addPayment(folio, { method: "bank_transfer", amountMinor: 10_000 }));
    day("2026-10-21");
    expect(await collectDuePayments(deps)).toMatchObject({ asked: 0, cancelled: 1 });
    expect(await schedule(stay)).toEqual([
      ["First part", "2026-10-21", 0, "cancelled"],
      ["Balance", "2026-11-13", 10_000, "scheduled"],
    ]);
  });

  it("go with a stay that was cancelled, and wait for one that was moved", async () => {
    day("2026-10-03");
    const gone = await book("2026-11-24", "2026-11-26");
    await plan(gone, [rest(30, "2026-10-25", 20_000)]);
    await h.run((tx) =>
      cancelStay({ ...deps, lock: h.lock }, tx, h.ORG, gone, {
        by: { type: "team", userId: null },
      }),
    );
    const moved = await book("2026-11-26", "2026-11-28");
    await plan(moved, [rest(30, "2026-10-27", 20_000)]);
    await h.change(moved, {
      status: "modified",
      arrivalDate: "2026-12-06",
      departureDate: "2026-12-08",
    });
    await h.work();
    expect(await schedule(gone)).toMatchObject([["Balance", "2026-10-25", 20_000, "cancelled"]]);
    expect(await schedule(moved)).toMatchObject([["Balance", "2026-11-06", 20_000, "scheduled"]]);
  });

  it("hand over to a person what no link can collect", async () => {
    day("2026-10-04");
    const stay = await h.direct("2026-12-01", "2026-12-03");
    await plan(stay, [rest(50, "2026-10-12", 20_000)]);
    day("2026-10-12");
    expect(await collectDuePayments(deps)).toMatchObject({ failed: 1 });
    const [n] = await h.query<{ payload: { params: Record<string, string> } }>(
      sql`select payload from outbox_event where type = 'notify.payment_by_hand' order by occurred_at desc limit 1`,
    );
    expect(n?.payload.params).toMatchObject({
      amount: "€200",
      detail: "the booking has no email address",
    });
  });

  it("charge a stored card once a day, and stop after six refusals", async () => {
    day("2026-10-05");
    const stay = await book("2026-12-04", "2026-12-06");
    await plan(stay, [rest(50, "2026-10-15", 20_000)]);
    await h.query(
      sql`insert into payment_instrument (id, org_id, booking_id, provider_token_ref) values (gen_random_uuid(), ${h.ORG}, ${stay}, 'tok_decline')`,
    );
    for (let n = 15; n < 23; n++) {
      day(`2026-10-${String(n)}`);
      const first = await collectDuePayments(deps);
      expect(first.failed).toBe(n < 21 ? 1 : 0);
      expect((await collectDuePayments(deps)).failed).toBe(0);
    }
    expect(await schedule(stay)).toMatchObject([["Balance", "2026-10-15", 20_000, "failed"]]);
  });

  it("are announced on the guest's own page, as the bill is now", async () => {
    day("2026-10-02");
    const stay = await book("2026-11-10", "2026-11-14", { email: "ahead@example.com" });
    await plan(stay, [share(3000, 30, "2026-10-11", 12_000), rest(7, "2026-11-03", 28_000)]);
    const ahead = () => h.run((tx) => paymentsAhead(deps, tx, h.ORG, stay));
    expect(await ahead()).toMatchObject([
      { dueOn: "2026-10-11", amountMinor: 12_000 },
      { dueOn: "2026-11-03", amountMinor: 28_000 },
    ]);
    // cash covers the first one whole and a part of the second; what is due today is asked now
    const folio = await billing((b) => b.ensureFolio(stay));
    await billing((b) => b.addPayment(folio, { method: "cash", amountMinor: 15_000 }));
    expect(await ahead()).toMatchObject([{ dueOn: "2026-11-03", amountMinor: 25_000 }]);
    day("2026-11-03");
    expect(await ahead()).toEqual([]);
  });
});

describe("payment links (spec 10 §10.4c)", () => {
  const ask = (stay: string, over: Partial<Parameters<typeof askForPayment>[3]> = {}) =>
    h.run((tx) => askForPayment(deps, tx, h.ORG, { bookingId: stay, kind: "balance", ...over }));

  it("ask for whatever is open when they are paid, and are paid once", async () => {
    day("2026-10-06");
    const stay = await book("2026-12-07", "2026-12-09");
    const id = await ask(stay);
    expect(await ask(stay)).toBe(id);
    const folio = await billing((b) => b.ensureFolio(stay));
    await billing((b) => b.addPayment(folio, { method: "cash", amountMinor: 5_000 }));
    const view = await h.run((tx) => payView(deps, tx, h.ORG, id));
    expect(view).toMatchObject({
      asked: { state: "open", amountMinor: 15_000 },
      totalMinor: 20_000,
      paidSoFarMinor: 5_000,
    });
    // a double click, and a second tab
    const [a, b] = await Promise.all([pay(id), pay(id)]);
    expect([a, b]).toEqual([
      { state: "paid", amountMinor: 15_000 },
      { state: "paid", amountMinor: 15_000 },
    ]);
    expect(await pay(id, "tok_other")).toEqual({ state: "paid", amountMinor: 15_000 });
    expect(await open(stay)).toBe(0);
    expect(charges(stay)).toHaveLength(1);
  });

  it("say that they are paid when another tab was quicker, whatever was read before that", async () => {
    day("2026-10-06");
    for (const nth of [1, 2, 3, 4, 5]) {
      const stay = await book(`2027-0${String(nth)}-10`, `2027-0${String(nth)}-12`);
      const id = await ask(stay);
      const other = meanwhile(nth, () => pay(id));
      expect(await pay(id, "tok_visa", other), `question ${String(nth)}`).toEqual({
        state: "paid",
        amountMinor: 20_000,
      });
      expect(charges(stay)).toHaveLength(1);
    }
  });

  it("are not paid with two cards at the same moment", async () => {
    day("2026-10-06");
    const stay = await book("2026-12-27", "2026-12-29");
    const id = await ask(stay);
    const both = await Promise.allSettled([pay(id, "tok_mine"), pay(id, "tok_yours")]);
    expect(both.filter((r) => r.status === "fulfilled").length).toBeGreaterThan(0);
    for (const r of both)
      if (r.status === "fulfilled") expect(r.value).toEqual({ state: "paid", amountMinor: 20_000 });
      else expect(r.reason).toMatchObject({ code: "busy" });
    expect(charges(stay)).toHaveLength(1);
    expect(await open(stay)).toBe(0);
  });

  it("belong to whoever asked last, and say when they were opened", async () => {
    day("2026-10-06");
    const stay = await book("2026-12-25", "2026-12-27");
    const [first, second] = [
      "0199d000-0000-7000-8000-0000000000ab",
      "0199d000-0000-7000-8000-0000000000ac",
    ];
    const id = await ask(stay, { userId: first });
    expect(await ask(stay, { userId: second, remind: false })).toBe(id);
    expect(await links((r) => r.get(id))).toMatchObject({
      createdBy: second,
      remind: false,
      seenAt: null,
    });
    // the automation asking for the same changes neither
    expect(await ask(stay)).toBe(id);
    expect(await links((r) => r.get(id))).toMatchObject({ createdBy: second, remind: false });

    const opened = () => h.run((tx) => linkOpened(deps, tx, h.ORG, id));
    await opened();
    h.clock.advance({ hours: 3 });
    await opened();
    expect((await links((r) => r.get(id)))?.seenAt).toBe("2026-10-06T10:00:00Z");
    // the finance page lists it with what is open now
    const folio = await billing((b) => b.ensureFolio(stay));
    await billing((b) => b.addPayment(folio, { method: "cash", amountMinor: 5_000 }));
    const { paymentLinks } = await h.run((tx) => moneyQueue(deps, tx, h.ORG));
    expect(paymentLinks.find((r) => r.id === id)).toMatchObject({
      bookingId: stay,
      label: null,
      amountMinor: 15_000,
      sentOn: null,
      seenOn: "2026-10-06",
    });
  });

  it("let a guest try another card after a refusal", async () => {
    day("2026-10-07");
    const stay = await book("2026-12-10", "2026-12-12");
    const id = await ask(stay, { kind: "part", amountMinor: 8_000, label: "Deposit" });
    expect(await pay(id, "tok_decline")).toMatchObject({ state: "declined" });
    expect(await pay(id, "tok_3ds")).toMatchObject({ state: "requires_action" });
    expect(await pay(id, null)).toEqual({ state: "paid", amountMinor: 8_000 });
    expect(await open(stay)).toBe(12_000);
  });

  it("find a payment whose guest never came back, even when the bill was settled since", async () => {
    day("2026-10-08");
    const stay = await book("2026-12-13", "2026-12-15");
    const id = await ask(stay);
    expect(await pay(id, "tok_3ds")).toMatchObject({ state: "requires_action" });
    await h.run((tx) => withdrawPaymentLink(deps, tx, h.ORG, id));
    expect(await checkPaymentAttempts(deps)).toEqual({ paid: 0 });
    h.clock.advance({ minutes: 6 });
    expect(await checkPaymentAttempts(deps)).toEqual({ paid: 1 });
    expect(await checkPaymentAttempts(deps)).toEqual({ paid: 0 });
    expect(await open(stay)).toBe(0);
    expect((await links((r) => r.get(id)))?.state).toBe("paid");
  });

  it("put a charge on the bill, remind once, and then tell whoever asked", async () => {
    day("2026-10-09");
    const stay = await book("2026-12-16", "2026-12-18", {
      language: "fr",
      email: "invitee@example.com",
    });
    const user = "0199d000-0000-7000-8000-0000000000aa";
    const id = await ask(stay, {
      kind: "part",
      amountMinor: 4_500,
      label: "Taxi",
      addToBill: true,
      userId: user,
    });
    expect(await open(stay)).toBe(24_500);
    const sent = await h.run((tx) =>
      sendPaymentLink(deps, tx, h.ORG, id, { what: "ask", note: "À bientôt", userId: user }),
    );
    const url = await h.run((tx) => paymentUrl(deps, tx, h.ORG, id));
    expect(url).toMatch(/^https:\/\/pms\.example\/pay\/[0-9a-f]+$/);
    expect(sent?.text).toContain(url);
    expect(sent?.text).toContain("Taxi, 45\u00a0€");
    const follow = async (on: string) => {
      day(on);
      return followUpPaymentLinks(deps);
    };
    expect(await follow("2026-10-11")).toEqual({ reminded: 0, told: 0 });
    expect(await follow("2026-10-12")).toEqual({ reminded: 1, told: 0 });
    expect((await written(stay)).at(-1)).toContain("Un petit rappel");
    expect(await follow("2026-10-13")).toEqual({ reminded: 0, told: 0 });
    expect(await follow("2026-10-14")).toEqual({ reminded: 0, told: 1 });
    expect(await follow("2026-10-15")).toEqual({ reminded: 0, told: 0 });
    const told = await h.run((tx) =>
      rawRows<{ to: string }>(
        tx,
        sql`select payload->>'to' as to from outbox_event where type = 'notify.payment_unpaid' and dedupe_key like ${`%${id}`}`,
      ),
    );
    expect(told).toEqual([{ to: user }]);
  });

  it("go into the host's own messages, and only when something is open", async () => {
    day("2026-10-28");
    const mailer = { send: () => Promise.resolve() };
    const messaging = () => ({ ...h.messagingDeps(), payments, mailer });
    await h.rule({
      trigger: "before_arrival",
      offsetDays: -3,
      atLocalTime: "10:00",
      body: "Hi {{guest.first_name}}, {{booking.balance}} is still open: {{stay.pay}}",
    });
    const owes = await book("2026-11-01", "2026-11-03", { email: "owes@example.com" });
    const paid = await book("2026-11-03", "2026-11-05", { email: "paid@example.com" });
    const folio = await billing((b) => b.ensureFolio(paid));
    await billing((b) => b.addPayment(folio, { method: "cash", amountMinor: 20_000 }));

    // only looking at it makes nothing for the guest
    const [template] = await h.inbox((r) => r.listTemplates());
    const seen = await h.run((tx) =>
      renderTemplate({ ...deps, payments }, tx, h.ORG, template!.id, owes, true),
    );
    expect(seen?.text).toContain("https://pms.example/pay/…");
    expect(await links((r) => r.list(owes))).toEqual([]);

    day("2026-10-29");
    await runAutomation(messaging(), h.ORG);
    const [message] = await written(owes);
    expect(message).toMatch(/€200 is still open: https:\/\/pms\.example\/pay\/[0-9a-f]+$/);
    expect(await links((r) => r.list(owes))).toMatchObject([
      { kind: "balance", state: "open", remind: false, sentAt: "2026-10-29T10:00:00Z" },
    ]);
    day("2026-10-31");
    await runAutomation(messaging(), h.ORG);
    expect(await written(paid)).toEqual([]);
    expect((await h.inbox((r) => r.runs())).map((r) => r.reason)).toContain(
      "nothing to pay by a link for this stay",
    );
  });

  it("are refused where they cannot work", async () => {
    day("2026-10-10");
    const airbnb = await h.channel("2026-12-19", "2026-12-21");
    await expect(ask(airbnb.id)).rejects.toMatchObject({ code: "airbnb" });
    const stay = await book("2026-12-22", "2026-12-24");
    await expect(ask(stay, { kind: "part", amountMinor: 20_001 })).rejects.toMatchObject({
      code: "too_much",
    });
    await expect(ask(stay, { kind: "part", amountMinor: 0 })).rejects.toMatchObject({
      code: "amount",
    });
    // the same answer before anything is written, while the host is still typing
    const money = (await links((r) => r.stay(stay)))!;
    const check = (i: Parameters<typeof checkAsk>[2]) => () => checkAsk(deps, money, i);
    expect(check({ kind: "part", amountMinor: 20_000 })).not.toThrow();
    expect(check({ kind: "part", amountMinor: 20_001 })).toThrow("At most 20000");
    expect(check({ kind: "part", amountMinor: 20_001, addToBill: true, label: " " })).toThrow(
      "Say what it is for",
    );
    expect(
      check({ kind: "part", amountMinor: 20_001, addToBill: true, label: "Boat" }),
    ).not.toThrow();
    const id = await ask(stay);
    await h.run((tx) => withdrawPaymentLink(deps, tx, h.ORG, id));
    expect(await pay(id)).toEqual({ state: "gone" });
    const folio = await billing((b) => b.ensureFolio(stay));
    await billing((b) => b.addPayment(folio, { method: "cash", amountMinor: 20_000 }));
    await expect(ask(stay)).rejects.toMatchObject({ code: "nothing_due" });
  });
});
