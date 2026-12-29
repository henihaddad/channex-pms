import { describe, expect, it } from "vitest";
import {
  checkPlan,
  hasAmounts,
  planFor,
  plansInUse,
  READY_PLANS,
  rulesOf,
  type PaymentPlan,
  type PlannedStay,
  type PlanPart,
} from "./payment-plans.js";
import type { InstalmentTerms, PaymentAmount } from "./payment-rules.js";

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
const parts = (...terms: InstalmentTerms[]): PlanPart[] =>
  terms.map((t, i) => ({ id: `part-${String(i)}`, ...t }));

describe("which plan covers a booking (spec 10 §10.4c)", () => {
  it("one applies: the one made for the listing, then for the channel, then by order", () => {
    const all = plan({ id: "all", position: 0 });
    const booking = plan({ id: "booking", channels: ["booking_com"], position: 5 });
    const loft = plan({ id: "loft", propertyIds: ["loft"], position: 9 });
    const off = plan({ id: "off", propertyIds: ["loft"], channels: ["direct"], enabled: false });
    const plans = [all, booking, loft, off];
    const pick = (propertyId: string, channel: PlannedStay["channel"]) =>
      planFor(plans, { propertyId, channel, currency: "EUR" })?.id;
    expect(pick("villa", "direct")).toBe("all");
    expect(pick("villa", "booking_com")).toBe("booking");
    expect(pick("loft", "booking_com")).toBe("loft");
    expect(pick("loft", "direct")).toBe("loft");
    // Airbnb takes the money itself, whatever a plan says about every channel
    expect(pick("villa", "airbnb")).toBeUndefined();
    expect(
      planFor([booking, off], { propertyId: "villa", channel: "direct", currency: "EUR" }),
    ).toBeNull();
  });

  it("a plan with amounts is never used for another currency: 200 euros are not 200 dinars", () => {
    const euros = plan({
      id: "euros",
      parts: parts(now({ kind: "fixed", amountMinor: 20_000 }), before(30, rest)),
      currency: "EUR",
    });
    const share = plan({ id: "share", parts: parts(now(percent(20))), position: 1 });
    const pick = (currency: string) =>
      planFor([euros, share], { propertyId: "a", channel: "direct", currency })?.id;
    expect(pick("EUR")).toBe("euros");
    expect(pick("TND")).toBe("share");
    expect([euros, share, plan({ id: "none" })].map(hasAmounts)).toEqual([true, false, false]);
    const deposit = { amountMinor: 20_000, opensDaysBefore: 2, returnDaysAfter: 1 };
    expect(hasAmounts(plan({ id: "deposit", deposit }))).toBe(true);
    const listings = [
      { id: "a", currency: "EUR" },
      { id: "b", currency: "TND" },
    ];
    expect([...plansInUse([euros], listings)]).toEqual([["euros", 1]]);
  });

  it("a plan that others always come before is used by nobody, and Airbnb never counts", () => {
    const own = { parts: parts(now(rest)) };
    const all = plan({ id: "all", ...own });
    const one = plan({ id: "one", ...own, propertyIds: ["a"], position: 1 });
    const site = plan({ id: "site", ...own, channels: ["booking_com"], position: 2 });
    const air = plan({ id: "air", ...own, channels: ["airbnb"], position: 3 });
    const off = plan({ id: "off", ...own, enabled: false, position: 4 });
    const listings = ["a", "b", "c"].map((id) => ({ id, currency: "EUR" }));
    expect([...plansInUse([all, one, site, air, off], listings)]).toEqual([
      ["all", 2],
      ["one", 1],
      ["site", 2],
      ["air", 0],
      ["off", 0],
    ]);
  });

  it("a booking is held to its parts under the plan's name, and to nothing without a plan", () => {
    const p = plan({ id: "p", name: "Direct", parts: parts(...READY_PLANS.part_now) });
    expect(rulesOf(p)).toEqual([
      { id: "part-0", name: "Direct", ...READY_PLANS.part_now[0]! },
      { id: "part-1", name: "Direct", ...READY_PLANS.part_now[1]! },
    ]);
    expect(rulesOf(null)).toEqual([]);
  });
});

describe("checkPlan", () => {
  it("refuses a plan nobody can pay, and says what is wrong with it", () => {
    const check = (terms: InstalmentTerms[], over: Partial<PaymentPlan> = {}) => {
      const r = checkPlan({ name: "p", deposit: null, ...over, parts: terms });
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
