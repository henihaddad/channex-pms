import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { LocalDate } from "../shared/local-date.js";
import {
  checkDeposit,
  DEPOSIT_DAYS,
  depositTurn,
  HOLD_DAYS,
  longestHold,
  planDeposit,
  settleDeposit,
  type DepositState,
} from "./deposit.js";

const terms = { opensDaysBefore: 2, returnDaysAfter: 2 };

describe("planDeposit (spec 08 §8.9b)", () => {
  const at = {
    terms,
    arrival: "2027-03-05",
    today: "2027-03-04",
    canHold: true,
    keptCard: false,
  };

  it("holds the card for a short stay and charges it for one a bank would not wait for", () => {
    expect(planDeposit({ ...at, departure: "2027-03-08" })).toEqual({
      how: "hold",
      opensOn: "2027-03-03",
      open: true,
      returnOn: "2027-03-10",
      holdsUntil: "2027-03-10",
    });
    expect(planDeposit({ ...at, departure: "2027-03-12" })).toMatchObject({
      how: "charge",
      holdsUntil: null,
    });
    expect(planDeposit({ ...at, departure: "2027-03-08", canHold: false }).how).toBe("charge");
  });

  it("does not take it weeks ahead", () => {
    const early = { ...at, departure: "2027-03-07", today: "2027-02-01" };
    expect(planDeposit(early)).toMatchObject({ open: false, holdsUntil: "2027-03-09" });
  });

  it("blocks a card the guest left with us as late as it takes for the block to last", () => {
    const kept = { ...at, keptCard: true, terms: DEPOSIT_DAYS };
    // back on the 9th: blocked on the 5th, the day they arrive, and not on the 3rd
    expect(planDeposit({ ...kept, departure: "2027-03-08" })).toEqual({
      how: "hold",
      opensOn: "2027-03-05",
      open: false,
      returnOn: "2027-03-09",
      holdsUntil: "2027-03-09",
    });
    expect(planDeposit({ ...kept, departure: "2027-03-07" }).opensOn).toBe("2027-03-04");
    // one night: the first day will do
    expect(planDeposit({ ...kept, departure: "2027-03-06" })).toMatchObject({
      opensOn: "2027-03-03",
      open: true,
      how: "hold",
    });
    // no block lasts for five nights: it is taken on the first day, and waiting would not help
    expect(planDeposit({ ...kept, departure: "2027-03-10" })).toMatchObject({
      how: "charge",
      opensOn: "2027-03-03",
    });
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
        fc.boolean(),
        (arrivesIn, nights, opensDaysBefore, returnDaysAfter, today, keptCard) => {
          const base = LocalDate.parse("2027-01-01");
          const arrival = base.plusDays(arrivesIn);
          const now = base.plusDays(today);
          const p = planDeposit({
            terms: { opensDaysBefore, returnDaysAfter },
            arrival: arrival.toString(),
            departure: arrival.plusDays(nights).toString(),
            today: now.toString(),
            canHold: true,
            keptCard,
          });
          // before it opens, the answer is the one for the day it does
          const opens = LocalDate.parse(p.opensOn);
          const left = now.isBefore(opens) ? opens : now;
          const days = keptCard ? HOLD_DAYS.keptCard : HOLD_DAYS.guest;
          const lasts = left.daysUntil(LocalDate.parse(p.returnOn)) <= days;
          expect(p.how).toBe(lasts ? "hold" : "charge");
          if (p.holdsUntil) expect(p.holdsUntil >= p.returnOn).toBe(true);
          // and what the host was told while choosing the days is what happens
          if (!opens.isBefore(now))
            expect(p.how === "hold").toBe(
              nights <= longestHold({ opensDaysBefore, returnDaysAfter }, keptCard),
            );
          // whatever the card, it opens by the day they arrive and never before the host said
          expect(opens.isAfter(arrival)).toBe(false);
          expect(opens.isBefore(arrival.minusDays(opensDaysBefore))).toBe(false);
          if (p.how === "hold") holds++;
        },
      ),
      { numRuns: 300 },
    );
    expect(holds).toBeGreaterThan(40);
  });
});

describe("whose turn it is with a deposit nobody has left yet (spec 08 §8.9b)", () => {
  const now = {
    plan: { open: true },
    arrival: "2027-03-05",
    today: "2027-03-03",
    hour: 10,
    card: false,
    write: true,
    asks: 0,
    askedOn: null,
    justBooked: false,
  };

  it("tries the card they left before anybody is written to, and not at night", () => {
    expect(depositTurn({ ...now, card: true })).toBe("card");
    expect(depositTurn({ ...now, card: true, hour: 3 })).toBeNull();
    // whoever books at night is awake
    expect(depositTurn({ ...now, card: true, hour: 3, justBooked: true })).toBe("card");
    expect(depositTurn({ ...now, card: true, plan: { open: false } })).toBeNull();
  });

  it("asks on the first day and once more on the last, by day", () => {
    expect(depositTurn(now)).toBe("ask");
    expect(depositTurn({ ...now, hour: 8 })).toBeNull();
    expect(depositTurn({ ...now, hour: 20 })).toBeNull();
    const asked = { ...now, asks: 1, askedOn: "2027-03-03" };
    expect(depositTurn(asked)).toBeNull();
    expect(depositTurn({ ...asked, today: "2027-03-04" })).toBe("remind");
    // asked for the first time the day before: again on the morning they come, and never twice a day
    expect(depositTurn({ ...asked, today: "2027-03-04", askedOn: "2027-03-04" })).toBeNull();
    expect(depositTurn({ ...asked, today: "2027-03-05", askedOn: "2027-03-04" })).toBe("remind");
    expect(depositTurn({ ...asked, today: "2027-03-05", asks: 2 })).toBeNull();
  });

  it("answers whoever books at night for tomorrow at once", () => {
    expect(depositTurn({ ...now, hour: 23, justBooked: true })).toBe("ask");
  });

  it("leaves alone whoever may not be written to, and whoever is there already", () => {
    expect(depositTurn({ ...now, write: false })).toBeNull();
    expect(depositTurn({ ...now, today: "2027-03-06" })).toBeNull();
    expect(depositTurn({ ...now, today: "2027-03-06", card: true })).toBeNull();
  });
});

describe("the terms of a deposit (spec 08 §8.9b)", () => {
  it("offers days that block the card for a long weekend, whoever leaves it", () => {
    expect(longestHold(DEPOSIT_DAYS, false)).toBe(3);
    expect(longestHold(DEPOSIT_DAYS, true)).toBe(3);
    expect(longestHold({ opensDaysBefore: 30, returnDaysAfter: 7 }, false)).toBe(0);
    expect(longestHold({ opensDaysBefore: 30, returnDaysAfter: 1 }, true)).toBe(3);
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
