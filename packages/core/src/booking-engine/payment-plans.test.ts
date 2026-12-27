import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  checkPlan,
  hasAmounts,
  leftForArrival,
  paymentDays,
  planFor,
  planPayments,
  plansInUse,
  plansFromRules,
  READY_PLANS,
  type InstalmentTerms,
  type PaymentAmount,
  type PaymentPlan,
  type PaymentRule,
} from "./payment-plans.js";

const plan = (over: Partial<PaymentPlan> & { id: string }): PaymentPlan => ({
  name: over.id,
  parts: [],
  keepCard: true,
  deposit: null,
  currency: null,
  propertyIds: [],
  channels: [],
  enabled: true,
  position: 0,
  ...over,
});
const now = (amount: PaymentAmount): InstalmentTerms => ({
  trigger: "confirmation",
  offsetDays: 0,
  amount,
});
const before = (offsetDays: number, amount: PaymentAmount): InstalmentTerms => ({
  trigger: "before_arrival",
  offsetDays,
  amount,
});
const rest: PaymentAmount = { kind: "remainder" };
const percent = (p: number): PaymentAmount => ({ kind: "percent", percentBps: p * 100 });

const base = {
  totalMinor: 100_000,
  currency: "EUR",
  arrival: "2026-10-20",
  bookedOn: "2026-09-01",
};

describe("payment plans (spec 10 §10.4c)", () => {
  it("one plan applies to a booking: the one made for the listing, then for the channel, then by order", () => {
    const all = plan({ id: "all", position: 0 });
    const booking = plan({ id: "booking", channels: ["booking_com"], position: 5 });
    const loft = plan({ id: "loft", propertyIds: ["loft"], position: 9 });
    const off = plan({ id: "off", propertyIds: ["loft"], channels: ["direct"], enabled: false });
    const plans = [all, booking, loft, off];
    const pick = (propertyId: string, channel: string) =>
      planFor(plans, { propertyId, channel, currency: "EUR" })?.id;
    expect(pick("villa", "direct")).toBe("all");
    expect(pick("villa", "booking_com")).toBe("booking");
    expect(pick("loft", "booking_com")).toBe("loft");
    expect(pick("loft", "direct")).toBe("loft");
    const villa = { propertyId: "villa", channel: "direct", currency: "EUR" };
    expect(planFor([booking, off], villa)).toBeNull();
  });

  it("a plan with amounts is never used for another currency: 200 euros are not 200 dinars", () => {
    const euros = plan({
      id: "euros",
      parts: [now({ kind: "fixed", amountMinor: 20_000 }), before(30, rest)],
      currency: "EUR",
    });
    const shares = plan({ id: "shares", parts: [now(percent(20))], position: 1 });
    const pick = (currency: string) =>
      planFor([euros, shares], { propertyId: "a", channel: "direct", currency })?.id;
    expect(pick("EUR")).toBe("euros");
    expect(pick("TND")).toBe("shares");
    expect([euros, shares, plan({ id: "none" })].map(hasAmounts)).toEqual([true, false, false]);
    const deposit = { amountMinor: 20_000, opensDaysBefore: 2, returnDaysAfter: 1 };
    expect(hasAmounts(plan({ id: "deposit", deposit }))).toBe(true);
    const listings = [
      { id: "a", currency: "EUR" },
      { id: "b", currency: "TND" },
    ];
    expect([...plansInUse([euros], listings)]).toEqual([["euros", 1]]);
  });

  it("splits a part at booking and the rest before arrival", () => {
    const parts = READY_PLANS.part_now;
    expect(
      planPayments({ ...base, plan: { id: "p", name: "Direct", parts }, arrival: "2026-10-20" }),
    ).toEqual([
      {
        planId: "p",
        name: "Direct",
        position: 0,
        dueOn: "2026-09-01",
        amountMinor: 30_000,
        terms: parts[0],
      },
      {
        planId: "p",
        name: "Direct",
        position: 1,
        dueOn: "2026-09-20",
        amountMinor: 70_000,
        terms: parts[1],
      },
    ]);
  });

  it("schedules nothing without a plan, or when the guest already paid the channel", () => {
    const p = plan({ id: "p", parts: READY_PLANS.all_now });
    expect(planPayments({ ...base, plan: null })).toEqual([]);
    expect(planPayments({ ...base, plan: p, paymentCollect: "ota" })).toEqual([]);
    expect(planPayments({ ...base, plan: p, paymentCollect: "property" })).toHaveLength(1);
    expect(planPayments({ ...base, plan: p, paymentCollect: null })).toHaveLength(1);
    expect(leftForArrival({ ...base, plan: null })).toBe(100_000);
  });

  it("a day already past is due on the day of booking, never earlier", () => {
    const p = plan({ id: "p", parts: [before(30, rest)] });
    expect(planPayments({ ...base, plan: p, bookedOn: "2026-10-15" })[0]?.dueOn).toBe("2026-10-15");
  });

  it("a fixed amount larger than the stay takes the stay, not more", () => {
    const p = plan({ id: "p", parts: [now({ kind: "fixed", amountMinor: 20_000 })] });
    expect(planPayments({ ...base, plan: p, totalMinor: 5_000 })).toMatchObject([
      { dueOn: "2026-09-01", amountMinor: 5_000 },
    ]);
  });

  it("instalments never exceed the total, and with 'the rest' they are exactly the total", () => {
    const amount = fc.oneof(
      fc
        .integer({ min: 0, max: 10_000 })
        .map((percentBps) => ({ kind: "percent" as const, percentBps })),
      fc
        .integer({ min: 0, max: 200_000 })
        .map((amountMinor) => ({ kind: "fixed" as const, amountMinor })),
    );
    let short = 0;
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 60 }), amount), { maxLength: 6 }),
        fc.boolean(),
        (totalMinor, amounts, closeWithRest) => {
          const parts = amounts.map(([days, a]) => before(days, a));
          if (closeWithRest) parts.push(before(0, rest));
          const input = { ...base, totalMinor, plan: plan({ id: "p", parts }) };
          const list = planPayments(input);
          const sum = list.reduce((n, i) => n + i.amountMinor, 0);
          expect(sum).toBeLessThanOrEqual(totalMinor);
          expect(list.every((i) => i.amountMinor > 0)).toBe(true);
          if (closeWithRest) expect(sum).toBe(totalMinor);
          expect(leftForArrival(input)).toBe(totalMinor - sum);
          expect(list.map((i) => i.dueOn)).toEqual([...list.map((i) => i.dueOn)].sort());
          if (sum < totalMinor) short++;
        },
      ),
      { numRuns: 200 },
    );
    // the property was tried on plans that leave something for arrival, not only on whole ones
    expect(short).toBeGreaterThan(30);
  });

  it("reads as now, each later day and on arrival, and is always the whole price", () => {
    const stay = { today: "2026-09-01", arrival: "2026-11-10" };
    const days = (parts: InstalmentTerms[], totalMinor = 100_000) => {
      const list = planPayments({
        plan: plan({ id: "p", parts }),
        totalMinor,
        currency: "EUR",
        arrival: stay.arrival,
        bookedOn: stay.today,
      });
      return paymentDays({ totalMinor, dueNowMinor: 0, plan: list }, stay);
    };
    expect(days([now(percent(30)), before(30, percent(50))])).toEqual({
      nowMinor: 30_000,
      later: [{ on: "2026-10-11", amountMinor: 50_000 }],
      arrivalMinor: 20_000,
    });
    // a payment on the day of arrival and what no payment covers are one amount to the guest
    expect(days([before(0, percent(40))])).toEqual({
      nowMinor: 0,
      later: [],
      arrivalMinor: 100_000,
    });
    // also for somebody who books on the day they arrive: at the door is at the door
    const today = { ...stay, today: stay.arrival };
    expect(
      paymentDays(
        {
          totalMinor: 100_000,
          dueNowMinor: 0,
          plan: planPayments({
            plan: { id: "p", name: "p", parts: [now(percent(30)), before(0, rest)] },
            totalMinor: 100_000,
            currency: "EUR",
            arrival: today.arrival,
            bookedOn: today.today,
          }),
        },
        today,
      ),
    ).toEqual({ nowMinor: 30_000, later: [], arrivalMinor: 70_000 });
    // without a plan: what the property's guarantee takes now, and the rest on arrival
    expect(paymentDays({ totalMinor: 9_000, dueNowMinor: 2_000 }, stay)).toEqual({
      nowMinor: 2_000,
      later: [],
      arrivalMinor: 7_000,
    });
    let several = 0;
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 500_000 }),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 90 }), fc.integer({ min: 1, max: 6_000 })), {
          maxLength: 6,
        }),
        (totalMinor, parts) => {
          const d = days(
            parts.map(([offset, percentBps]) => before(offset, { kind: "percent", percentBps })),
            totalMinor,
          );
          const later = d.later.reduce((n, x) => n + x.amountMinor, 0);
          expect(d.nowMinor + later + d.arrivalMinor).toBe(totalMinor);
          expect(d.later.map((x) => x.on)).toEqual([...new Set(d.later.map((x) => x.on))].sort());
          expect(d.later.every((x) => x.on > stay.today && x.amountMinor > 0)).toBe(true);
          if (d.nowMinor > 0 && d.later.length > 1) several++;
        },
      ),
      { numRuns: 200 },
    );
    expect(several).toBeGreaterThan(20);
  });

  it("refuses a plan nobody can pay, and says what is wrong with it", () => {
    const check = (parts: InstalmentTerms[], over: Partial<PaymentPlan> = {}) => {
      const r = checkPlan(plan({ id: "p", parts, ...over }));
      return r.ok ? "ok" : r.error.code;
    };
    for (const ready of Object.values(READY_PLANS)) expect(check(ready)).toBe("ok");
    expect(check([now(percent(60)), before(10, percent(60))])).toBe("payment_plan.over_100");
    expect(check([now(percent(100)), before(10, rest)])).toBe("payment_plan.nothing_left");
    expect(check([now(rest), before(10, percent(10))])).toBe("payment_plan.remainder_last");
    expect(check([now(percent(0))])).toBe("payment_plan.amount");
    expect(check([before(400, rest)])).toBe("payment_plan.days");
    expect(check([])).toBe("payment_plan.empty");
    expect(check([now(rest)], { name: " " })).toBe("payment_plan.name");
    expect(check(Array.from({ length: 7 }, () => now(percent(5))))).toBe("payment_plan.too_many");
    const deposit = { amountMinor: 20_000, opensDaysBefore: 3, returnDaysAfter: 2 };
    expect(check([], { deposit })).toBe("ok");
    expect(check([], { deposit: { ...deposit, amountMinor: 0 } })).toBe("payment_plan.deposit");
    expect(check([], { deposit: { ...deposit, returnDaysAfter: 90 } })).toBe(
      "payment_plan.deposit_days",
    );
  });
});

describe("which plan is really used", () => {
  it("a plan that others always come before is used by nobody, and Airbnb never counts", () => {
    const all = plan({ id: "all", parts: [now(rest)] });
    const one = plan({ id: "one", parts: [now(rest)], propertyIds: ["a"], position: 1 });
    const site = plan({ id: "site", parts: [now(rest)], channels: ["booking_com"], position: 2 });
    const air = plan({ id: "air", parts: [now(rest)], channels: ["airbnb"], position: 3 });
    const off = plan({ id: "off", parts: [now(rest)], enabled: false, position: 4 });
    const listings = ["a", "b", "c"].map((id) => ({ id, currency: "EUR" }));
    expect([...plansInUse([all, one, site, air, off], listings)]).toEqual([
      ["all", 2],
      ["one", 1],
      ["site", 2],
      ["air", 0],
      ["off", 0],
    ]);
  });
});

describe("rules from before there were plans", () => {
  const rule = (over: Partial<PaymentRule> & { id: string }): PaymentRule => ({
    name: over.id,
    trigger: "confirmation",
    offsetDays: 0,
    amount: rest,
    propertyIds: [],
    channels: ["direct"],
    enabled: true,
    position: 0,
    ...over,
  });

  it("the ones with the same reach become one plan, with the rest last", () => {
    const plans = plansFromRules(
      [
        rule({ id: "b", trigger: "before_arrival", offsetDays: 14, position: 0 }),
        rule({ id: "a", amount: percent(30), position: 1 }),
        rule({ id: "c", channels: ["BookingCom"], position: 2 }),
        rule({ id: "d", enabled: false, position: 3 }),
      ],
      (c) => (c === "BookingCom" ? "booking_com" : c),
    );
    expect(plans).toMatchObject([
      { id: "b", channels: ["direct"], enabled: true },
      { id: "c", channels: ["booking_com"], enabled: true },
      { id: "d", channels: ["direct"], enabled: false },
    ]);
    expect(plans[0]!.parts).toEqual([now(percent(30)), before(14, rest)]);
    expect(plans.every((p) => checkPlan(p).ok)).toBe(true);
  });
});
