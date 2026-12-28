import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  defaultPaymentRules,
  planAfterCheckout,
  planPayments,
  replanInstalments,
  uncoveredMinor,
  type BillNow,
  type PaymentAmount,
  type PaymentRule,
  type WaitingInstalment,
} from "./payment-rules.js";

const rule = (over: Partial<PaymentRule> & { id: string }): PaymentRule => ({
  name: over.id,
  trigger: "confirmation",
  offsetDays: 0,
  amount: { kind: "remainder" },
  propertyIds: [],
  channels: [],
  enabled: true,
  position: 0,
  ...over,
});

const base = {
  totalMinor: 100_000,
  currency: "EUR",
  propertyId: "p1",
  channel: "direct",
  arrival: "2026-10-20",
  bookedOn: "2026-09-01",
};

describe("payment rules (spec 10 §10.4)", () => {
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
        rule({ id: "a", amount: { kind: "percent", percentBps: 3000 }, position: 0 }),
        rule({
          id: "b",
          trigger: "before_arrival",
          offsetDays: 14,
          amount: { kind: "remainder" },
          position: 1,
        }),
      ],
    });
    expect(plan).toMatchObject([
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

  it("skips rules scoped to another property or channel", () => {
    const rules = [
      rule({ id: "a", propertyIds: ["other"] }),
      rule({ id: "b", channels: ["AirBNB"] }),
      rule({ id: "c", enabled: false }),
    ];
    expect(planPayments({ ...base, rules })).toEqual([]);
    expect(uncoveredMinor({ ...base, rules })).toBe(100_000);
  });

  it("a fixed amount larger than the stay takes the stay, not more", () => {
    const plan = planPayments({
      ...base,
      totalMinor: 5_000,
      rules: [rule({ id: "a", amount: { kind: "fixed", amountMinor: 20_000 } })],
    });
    expect(plan).toMatchObject([
      { ruleId: "a", name: "a", dueOn: "2026-09-01", amountMinor: 5_000 },
    ]);
  });

  it("the default catalogue collects the whole stay at confirmation", () => {
    const plan = planPayments({ ...base, rules: defaultPaymentRules((n) => `r${String(n)}`) });
    expect(plan).toMatchObject([
      {
        ruleId: "r0",
        name: "Collect 100% at booking confirmation",
        dueOn: "2026-09-01",
        amountMinor: 100_000,
      },
    ]);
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
          const rules = amounts.map((a, i) =>
            rule({ id: `r${String(i)}`, amount: a, position: i }),
          );
          if (closeWithRemainder)
            rules.push(rule({ id: "last", amount: { kind: "remainder" }, position: 99 }));
          const plan = planPayments({ ...base, totalMinor, rules });
          const sum = plan.reduce((n, i) => n + i.amountMinor, 0);
          expect(sum).toBeLessThanOrEqual(totalMinor);
          expect(plan.every((i) => i.amountMinor > 0)).toBe(true);
          if (closeWithRemainder) expect(sum).toBe(totalMinor);
          expect(uncoveredMinor({ ...base, totalMinor, rules })).toBe(totalMinor - sum);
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
          position: 0,
        }),
        rule({
          id: "early",
          trigger: "before_arrival",
          offsetDays: 30,
          amount: { kind: "percent", percentBps: 2000 },
          position: 1,
        }),
      ],
    });
    expect(plan.map((i) => i.ruleId)).toEqual(["early", "late"]);
  });
});

const amounts = fc.oneof(
  fc.integer({ min: 0, max: 10_000 }).map((percentBps): PaymentAmount => ({
    kind: "percent",
    percentBps,
  })),
  fc.integer({ min: 0, max: 200_000 }).map((amountMinor): PaymentAmount => ({
    kind: "fixed",
    amountMinor,
  })),
);

describe("what is left to ask for after the checkout (spec 10 §10.4b)", () => {
  const deposit = rule({ id: "deposit", amount: { kind: "percent", percentBps: 3000 } });
  const rest = rule({
    id: "rest",
    trigger: "before_arrival",
    offsetDays: 14,
    position: 1,
  });
  const middle = rule({
    id: "middle",
    trigger: "before_arrival",
    offsetDays: 30,
    amount: { kind: "percent", percentBps: 5000 },
  });

  it("is the whole rest, whether the checkout took a deposit or nothing", () => {
    const rules = [deposit, rest];
    const ask = (paidMinor: number) =>
      planAfterCheckout({ ...base, rules, paidMinor }).map((i) => [i.ruleId, i.amountMinor]);
    // the rule "at booking confirmation" had its turn at the checkout: nothing of it gets lost
    expect(ask(30_000)).toEqual([["rest", 70_000]]);
    expect(ask(0)).toEqual([["rest", 100_000]]);
    expect(ask(100_000)).toEqual([]);
  });

  it("takes shares of the whole stay, not of what is left of it", () => {
    const plan = planAfterCheckout({ ...base, rules: [middle, rest], paidMinor: 20_000 });
    expect(plan.map((i) => [i.ruleId, i.amountMinor])).toEqual([
      ["middle", 50_000],
      ["rest", 30_000],
    ]);
  });

  it("asks at once for what should have been paid before the booking was made", () => {
    const plan = planAfterCheckout({
      ...base,
      bookedOn: "2026-10-15",
      rules: [deposit, rest],
      paidMinor: 30_000,
    });
    expect(plan).toMatchObject([{ ruleId: "rest", dueOn: "2026-10-15", amountMinor: 70_000 }]);
  });
});

describe("instalments follow the bill (spec 10 §10.4b)", () => {
  const share: WaitingInstalment = {
    id: "a",
    dueOn: "2026-09-20",
    terms: {
      trigger: "before_arrival",
      offsetDays: 30,
      amount: { kind: "percent", percentBps: 3000 },
    },
  };
  const rest: WaitingInstalment = {
    id: "b",
    dueOn: "2026-10-06",
    terms: { trigger: "before_arrival", offsetDays: 14, amount: { kind: "remainder" } },
  };
  const bill: BillNow = {
    totalMinor: 100_000,
    openMinor: 100_000,
    extraPaidMinor: 0,
    currency: "EUR",
    arrival: "2026-10-20",
    today: "2026-09-10",
  };
  const plan = (over: Partial<BillNow>, waiting = [share, rest]) =>
    replanInstalments(waiting, { ...bill, ...over }).map((i) => [i.id, i.dueOn, i.amountMinor]);

  it("change nothing while the stay is as it was booked", () => {
    expect(plan({})).toEqual([
      ["a", "2026-09-20", 30_000],
      ["b", "2026-10-06", 70_000],
    ]);
  });

  it("grow with a longer stay, and the first one that was paid keeps what it took", () => {
    expect(plan({ totalMinor: 150_000, openMinor: 150_000 })).toEqual([
      ["a", "2026-09-20", 45_000],
      ["b", "2026-10-06", 105_000],
    ]);
    expect(plan({ totalMinor: 150_000, openMinor: 120_000 }, [rest])).toEqual([
      ["b", "2026-10-06", 120_000],
    ]);
  });

  it("follow the arrival, and none is put into the past", () => {
    const days = (over: Partial<BillNow>) => plan(over).map((i) => i[1]);
    expect(days({ arrival: "2026-11-20" })).toEqual(["2026-10-21", "2026-11-06"]);
    expect(days({ arrival: "2026-09-28" })).toEqual(["2026-09-10", "2026-09-14"]);
    // it was due and is still open: it has been due since then, not only since today
    expect(days({ today: "2026-09-25" })).toEqual(["2026-09-20", "2026-10-06"]);
  });

  it("are covered by money that came another way, the earliest first", () => {
    expect(plan({ openMinor: 70_000, extraPaidMinor: 30_000 })).toEqual([
      ["a", "2026-09-20", 0],
      ["b", "2026-10-06", 70_000],
    ]);
    expect(plan({ openMinor: 50_000, extraPaidMinor: 50_000 })).toEqual([
      ["a", "2026-09-20", 0],
      ["b", "2026-10-06", 50_000],
    ]);
    expect(plan({ openMinor: 0, extraPaidMinor: 100_000 })).toEqual([
      ["a", "2026-09-20", 0],
      ["b", "2026-10-06", 0],
    ]);
  });

  it("never ask for more than is open, with a remainder for exactly that, and settle at once", () => {
    const day = fc.integer({ min: 0, max: 90 }).map((n) => {
      const d = new Date(Date.UTC(2026, 7, 1 + n));
      return d.toISOString().slice(0, 10);
    });
    const trigger = fc.constantFrom("before_arrival", "after_arrival", "confirmation");
    fc.assert(
      fc.property(
        fc.array(fc.tuple(amounts, trigger, fc.integer({ min: 0, max: 60 }), day), {
          maxLength: 5,
        }),
        fc.boolean(),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: -50_000, max: 1_000_000 }),
        fc.integer({ min: -20_000, max: 300_000 }),
        day,
        day,
        (list, close, totalMinor, openMinor, extraPaidMinor, arrival, today) => {
          const waiting: WaitingInstalment[] = list.map(([amount, t, offsetDays, dueOn], n) => ({
            id: `i${String(n)}`,
            dueOn,
            terms: { trigger: t, offsetDays, amount },
          }));
          if (close)
            waiting.push({
              id: "rest",
              dueOn: today,
              terms: { trigger: "before_arrival", offsetDays: 3, amount: { kind: "remainder" } },
            });
          const now = { ...bill, totalMinor, openMinor, extraPaidMinor, arrival, today };
          const once = replanInstalments(waiting, now);
          const sum = once.reduce((n, i) => n + i.amountMinor, 0);
          expect(once).toHaveLength(waiting.length);
          expect(once.every((i) => i.amountMinor >= 0)).toBe(true);
          expect(sum).toBeLessThanOrEqual(Math.max(0, openMinor));
          if (close) expect(sum).toBe(Math.max(0, openMinor));
          const again = waiting.map((w) => ({
            ...w,
            dueOn: once.find((i) => i.id === w.id)!.dueOn,
          }));
          expect(replanInstalments(again, now)).toEqual(once);
        },
      ),
    );
  });
});
