import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { followPlan, planPayments, reducePlan, type PaymentRule } from "./payment-rules.js";

const rule = (over: Partial<PaymentRule> & { id: string }): PaymentRule => ({
  name: over.id,
  trigger: "confirmation",
  offsetDays: 0,
  amount: { kind: "remainder" },
  ...over,
});

const base = {
  totalMinor: 100_000,
  currency: "EUR",
  arrival: "2026-10-20",
  bookedOn: "2026-09-01",
};

describe("the payments a booking is held to (spec 10 §10.4c)", () => {
  it("schedules nothing when the guest already paid the OTA (Channex payment_collect = ota)", () => {
    const rules = [rule({ id: "all", amount: { kind: "remainder" } })];
    expect(planPayments({ ...base, rules, paymentCollect: "ota" })).toEqual([]);
    expect(planPayments({ ...base, rules, paymentCollect: "property" })).toHaveLength(1);
    expect(planPayments({ ...base, rules, paymentCollect: null })).toHaveLength(1);
  });

  it("splits a deposit at confirmation and the remainder before arrival", () => {
    const plan = planPayments({
      ...base,
      rules: [
        rule({ id: "a", amount: { kind: "percent", percentBps: 3000 } }),
        rule({
          id: "b",
          trigger: "before_arrival",
          offsetDays: 14,
          amount: { kind: "remainder" },
        }),
      ],
    });
    expect(plan).toEqual([
      { ruleId: "a", name: "a", dueOn: "2026-09-01", amountMinor: 30_000 },
      { ruleId: "b", name: "b", dueOn: "2026-10-06", amountMinor: 70_000 },
    ]);
  });

  it("a moment already past is due on the day of booking, never earlier", () => {
    const plan = planPayments({
      ...base,
      bookedOn: "2026-10-15",
      rules: [rule({ id: "a", trigger: "before_arrival", offsetDays: 30 })],
    });
    expect(plan[0]?.dueOn).toBe("2026-10-15");
  });

  it("what is paid at the door takes its share and is never charged or asked for by itself", () => {
    const rules = [
      rule({ id: "now", amount: { kind: "percent", percentBps: 3000 } }),
      rule({
        id: "door",
        trigger: "before_arrival",
        offsetDays: 0,
        amount: { kind: "percent", percentBps: 5000 },
      }),
      rule({ id: "after", trigger: "after_arrival", offsetDays: 2 }),
    ];
    expect(planPayments({ ...base, rules }).map((i) => [i.ruleId, i.amountMinor])).toEqual([
      ["now", 30_000],
      ["after", 20_000],
    ]);
  });

  it("a fixed amount larger than the stay takes the stay, not more", () => {
    const plan = planPayments({
      ...base,
      totalMinor: 5_000,
      rules: [rule({ id: "a", amount: { kind: "fixed", amountMinor: 20_000 } })],
    });
    expect(plan).toEqual([{ ruleId: "a", name: "a", dueOn: "2026-09-01", amountMinor: 5_000 }]);
  });

  it("instalments never exceed the total, and a remainder rule always closes it exactly", () => {
    const amount = fc.oneof(
      fc.integer({ min: 0, max: 10_000 }).map((percentBps) => ({
        kind: "percent" as const,
        percentBps,
      })),
      fc.integer({ min: 0, max: 200_000 }).map((amountMinor) => ({
        kind: "fixed" as const,
        amountMinor,
      })),
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.array(amount, { maxLength: 6 }),
        fc.boolean(),
        (totalMinor, amounts, closeWithRemainder) => {
          const rules = amounts.map((a, i) => rule({ id: `r${String(i)}`, amount: a }));
          if (closeWithRemainder) rules.push(rule({ id: "last", amount: { kind: "remainder" } }));
          const plan = planPayments({ ...base, totalMinor, rules });
          const sum = plan.reduce((n, i) => n + i.amountMinor, 0);
          expect(sum).toBeLessThanOrEqual(totalMinor);
          expect(plan.every((i) => i.amountMinor > 0)).toBe(true);
          if (closeWithRemainder) expect(sum).toBe(totalMinor);
        },
      ),
    );
  });

  it("instalments come back in due order", () => {
    const plan = planPayments({
      ...base,
      rules: [
        rule({
          id: "late",
          trigger: "after_arrival",
          offsetDays: 1,
          amount: { kind: "percent", percentBps: 2000 },
        }),
        rule({
          id: "early",
          trigger: "before_arrival",
          offsetDays: 30,
          amount: { kind: "percent", percentBps: 2000 },
        }),
      ],
    });
    expect(plan.map((i) => i.ruleId)).toEqual(["early", "late"]);
  });
});

describe("a plan that follows the booking (PAY-6)", () => {
  const rules = [
    rule({ id: "deposit", amount: { kind: "percent", percentBps: 3000 } }),
    rule({ id: "rest", trigger: "before_arrival", offsetDays: 14 }),
  ];
  const now = {
    ...base,
    rules,
    today: "2026-09-10",
    receivedMinor: 30_000,
    requestedMinor: 0,
    open: [{ ruleId: "rest", dueOn: "2026-10-06" }],
    planned: true,
  };

  it("asks for the rest once the deposit is in", () => {
    expect(followPlan(now)).toEqual([
      { ruleId: "rest", name: "rest", dueOn: "2026-10-06", amountMinor: 70_000 },
    ]);
  });

  it("a longer stay asks for more, a shorter one for less, and an overpaid one for nothing", () => {
    // 30 % of the new total is 45 000: the 15 000 missing from the deposit comes with the balance
    expect(followPlan({ ...now, totalMinor: 150_000 })).toEqual([
      { ruleId: "rest", name: "rest", dueOn: "2026-10-06", amountMinor: 120_000 },
    ]);
    expect(followPlan({ ...now, totalMinor: 60_000 }).map((i) => i.amountMinor)).toEqual([30_000]);
    expect(followPlan({ ...now, totalMinor: 25_000 })).toEqual([]);
  });

  it("money taken at the desk and money already asked for are not asked for again", () => {
    expect(
      followPlan({ ...now, receivedMinor: 50_000, requestedMinor: 20_000 }).map(
        (i) => i.amountMinor,
      ),
    ).toEqual([30_000]);
  });

  it("an instalment whose day has passed is due today, or since the day it was asked for", () => {
    const late = { ...now, today: "2026-10-12" };
    expect(followPlan({ ...late, open: [] })[0]?.dueOn).toBe("2026-10-12");
    expect(followPlan(late)[0]?.dueOn).toBe("2026-10-06");
  });

  it("a deposit nobody has paid stays a deposit, and a first plan asks for it today", () => {
    const unpaid = { ...now, receivedMinor: 0, totalMinor: 150_000 };
    expect(
      followPlan({ ...unpaid, open: [{ ruleId: "deposit", dueOn: "2026-09-01" }, ...now.open] }),
    ).toEqual([
      { ruleId: "deposit", name: "deposit", dueOn: "2026-09-01", amountMinor: 45_000 },
      { ruleId: "rest", name: "rest", dueOn: "2026-10-06", amountMinor: 105_000 },
    ]);
    // a channel's booking that reached us the day after it was made
    expect(followPlan({ ...unpaid, open: [], planned: false }).map((i) => i.dueOn)).toEqual([
      "2026-09-10",
      "2026-10-06",
    ]);
  });

  it("asks once for what a paid stay lacks after it got dearer", () => {
    expect(
      followPlan({
        ...now,
        today: "2026-10-12",
        open: [],
        totalMinor: 120_000,
        receivedMinor: 100_000,
      }),
    ).toEqual([{ ruleId: "rest", name: "rest", dueOn: "2026-10-12", amountMinor: 20_000 }]);
  });

  it("what a paid deposit lacks after the stay got dearer is paid at the door with the rest", () => {
    const door = [rules[0]!, rule({ id: "door", trigger: "before_arrival", offsetDays: 0 })];
    const paid = { ...now, rules: door, open: [], totalMinor: 150_000 };
    expect(followPlan(paid)).toEqual([]);
    expect(followPlan({ ...paid, today: "2026-10-25" })).toEqual([]);
    // the deposit itself is still asked for while nobody has paid it
    expect(
      followPlan({
        ...paid,
        receivedMinor: 0,
        open: [{ ruleId: "deposit", dueOn: "2026-09-01" }],
      }),
    ).toEqual([{ ruleId: "deposit", name: "deposit", dueOn: "2026-09-01", amountMinor: 45_000 }]);
  });

  it("what is received, asked for and still to come never exceeds the total", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 300_000 }),
        fc.integer({ min: 0, max: 300_000 }),
        fc.integer({ min: 0, max: 300_000 }),
        fc.constantFrom("2026-09-01", "2026-09-10", "2026-10-06", "2026-10-25"),
        fc.subarray(["deposit", "rest"]),
        fc.boolean(),
        (totalMinor, receivedMinor, requestedMinor, today, asked, planned) => {
          const open = followPlan({
            ...now,
            totalMinor,
            receivedMinor,
            requestedMinor,
            today,
            open: asked.map((ruleId) => ({ ruleId, dueOn: "2026-09-01" })),
            planned,
          }).reduce((n, i) => n + i.amountMinor, 0);
          // the rules cover the whole stay here, so nothing is forgotten either
          expect(open).toBe(Math.max(0, totalMinor - receivedMinor - requestedMinor));
        },
      ),
    );
  });

  it("covers a plan from its earliest instalment on", () => {
    const plan = planPayments({ ...base, rules });
    expect(reducePlan(plan, 0)).toEqual(plan);
    expect(reducePlan(plan, 40_000).map((i) => [i.ruleId, i.amountMinor])).toEqual([
      ["rest", 60_000],
    ]);
    expect(reducePlan(plan, 10_000).map((i) => i.amountMinor)).toEqual([20_000, 70_000]);
    expect(reducePlan(plan, 100_000)).toEqual([]);
  });
});
