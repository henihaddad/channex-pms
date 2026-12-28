import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { LocalDate } from "../shared/local-date.js";
import {
  checkDeposit,
  DEPOSIT_DAYS,
  HOLD_DAYS,
  longestHold,
  planDeposit,
  settleDeposit,
  type DepositState,
} from "./deposit.js";

const terms = { opensDaysBefore: 2, returnDaysAfter: 2 };

describe("planDeposit (spec 08 §8.9b)", () => {
  it("holds the card for a short stay and charges it for one a bank would not wait for", () => {
    const at = { terms, arrival: "2027-03-05", today: "2027-03-04", canHold: true };
    expect(planDeposit({ ...at, departure: "2027-03-08" })).toEqual({
      how: "hold",
      opensOn: "2027-03-03",
      open: true,
      returnOn: "2027-03-10",
    });
    expect(planDeposit({ ...at, departure: "2027-03-12" }).how).toBe("charge");
    expect(planDeposit({ ...at, departure: "2027-03-08", canHold: false }).how).toBe("charge");
  });

  it("does not take it weeks ahead", () => {
    expect(
      planDeposit({
        terms,
        arrival: "2027-03-05",
        departure: "2027-03-08",
        today: "2027-02-01",
        canHold: true,
      }).open,
    ).toBe(false);
  });

  it("a hold always outlasts the day the deposit goes back", () => {
    let holds = 0;
    fc.assert(
      fc.property(
        fc.nat(40),
        fc.integer({ min: 1, max: 30 }),
        fc.nat(10),
        fc.nat(5),
        fc.nat(60),
        (arrivesIn, nights, opensDaysBefore, returnDaysAfter, today) => {
          const base = LocalDate.parse("2027-01-01");
          const arrival = base.plusDays(arrivesIn);
          const now = base.plusDays(today);
          const p = planDeposit({
            terms: { opensDaysBefore, returnDaysAfter },
            arrival: arrival.toString(),
            departure: arrival.plusDays(nights).toString(),
            today: now.toString(),
            canHold: true,
          });
          // before it opens, the answer is the one for the day it does
          const opens = LocalDate.parse(p.opensOn);
          const left = now.isBefore(opens) ? opens : now;
          const lasts = left.daysUntil(LocalDate.parse(p.returnOn)) <= HOLD_DAYS;
          expect(p.how).toBe(lasts ? "hold" : "charge");
          // and what the host was told while choosing the days is what happens
          if (!opens.isBefore(now))
            expect(p.how === "hold").toBe(
              nights <= longestHold({ opensDaysBefore, returnDaysAfter }),
            );
          if (p.how === "hold") holds++;
        },
      ),
      { numRuns: 300 },
    );
    expect(holds).toBeGreaterThan(40);
  });
});

describe("the terms of a deposit (spec 08 §8.9b)", () => {
  it("offers days that block the card for a long weekend", () => {
    expect(longestHold(DEPOSIT_DAYS)).toBe(3);
    expect(longestHold({ opensDaysBefore: 30, returnDaysAfter: 7 })).toBe(0);
  });

  it("refuses what could never be asked for", () => {
    const code = (t: Partial<Parameters<typeof checkDeposit>[0]>) => {
      const r = checkDeposit({ amountMinor: 20_000, ...DEPOSIT_DAYS, ...t });
      return r.ok ? "ok" : r.error.code;
    };
    expect(code({})).toBe("ok");
    expect(code({ amountMinor: 0 })).toBe("deposit.amount");
    expect(code({ amountMinor: 10.5 })).toBe("deposit.amount");
    expect(code({ opensDaysBefore: -1 })).toBe("deposit.days");
    expect(code({ opensDaysBefore: 366 })).toBe("deposit.days");
    expect(code({ returnDaysAfter: 61 })).toBe("deposit.days");
    expect(code({ returnDaysAfter: 0.5 })).toBe("deposit.days");
  });
});

describe("settleDeposit (spec 08 §8.9b)", () => {
  const held = { state: "held" as const, amountMinor: 20_000 };
  const settled = (damage: number, reason = "broken lamp") => {
    const r = settleDeposit(held, damage, reason);
    if (!r.ok) throw r.error;
    return r.value;
  };

  it("gives it all back, keeps a part, or keeps it all and leaves the rest on the bill", () => {
    expect(settled(0, "")).toEqual({
      state: "returned",
      keptMinor: 0,
      backMinor: 20_000,
      damageMinor: 0,
    });
    expect(settled(4_500)).toMatchObject({
      state: "part_kept",
      keptMinor: 4_500,
      backMinor: 15_500,
    });
    expect(settled(20_000)).toMatchObject({ state: "kept", keptMinor: 20_000, backMinor: 0 });
    expect(settled(32_000)).toMatchObject({
      state: "kept",
      keptMinor: 20_000,
      damageMinor: 32_000,
    });
  });

  it("keeps nothing without a reason, and settles once", () => {
    expect(settleDeposit(held, 100, " ").ok).toBe(false);
    expect(settleDeposit(held, -1, "x").ok).toBe(false);
    expect(settleDeposit(held, 1.5, "x").ok).toBe(false);
    for (const state of [
      "asked",
      "returned",
      "kept",
      "part_kept",
      "waived",
      "lapsed",
    ] satisfies DepositState[])
      expect(settleDeposit({ ...held, state }, 0, "").ok).toBe(false);
  });

  it("splits the amount exactly", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), fc.nat(2_000_000), (amount, damage) => {
        const r = settleDeposit({ state: "held", amountMinor: amount }, damage, "reason");
        if (!r.ok) throw r.error;
        expect(r.value.keptMinor + r.value.backMinor).toBe(amount);
        expect(r.value.keptMinor).toBeLessThanOrEqual(damage);
      }),
    );
  });
});
