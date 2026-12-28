import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { LocalDate } from "../shared/local-date.js";
import {
  nextAskOn,
  nextChargeOn,
  nextSteps,
  replan,
  stayMoney,
  whatGuestOwes,
  type AgreedInstalment,
  type CollectionHistory,
} from "./stay-money.js";
import { planPayments, type PaymentAmount, type PaymentTrigger } from "./payment-plans.js";

const part = (
  over: Partial<AgreedInstalment> & Pick<AgreedInstalment, "id">,
): AgreedInstalment => ({
  name: over.id,
  terms: null,
  position: 0,
  dueOn: "2027-01-10",
  amountMinor: 0,
  state: "scheduled",
  ...over,
});

const thirty = part({
  id: "a",
  terms: {
    trigger: "confirmation",
    offsetDays: 0,
    amount: { kind: "percent", percentBps: 3000 },
  },
  position: 0,
  dueOn: "2027-01-10",
  amountMinor: 30_000,
});
const rest = part({
  id: "b",
  terms: { trigger: "before_arrival", offsetDays: 14, amount: { kind: "remainder" } },
  position: 1,
  dueOn: "2027-05-18",
  amountMinor: 70_000,
});
const stay = { currency: "EUR", arrival: "2027-06-01", bookedOn: "2027-01-10" };

describe("replan: the agreement after the stay has changed (spec 10 §10.4c)", () => {
  it("leaves what is paid alone and gives the last part what an extra night adds", () => {
    const next = replan({
      ...stay,
      agreed: [{ ...thirty, state: "paid" }, rest],
      billMinor: 120_000,
    });
    expect(next.map((i) => [i.id, i.amountMinor, i.dueOn])).toEqual([
      ["a", 30_000, "2027-01-10"],
      ["b", 90_000, "2027-05-18"],
    ]);
  });

  it("moves a part that is counted from the arrival when the arrival moves", () => {
    const next = replan({
      ...stay,
      arrival: "2027-07-01",
      agreed: [thirty, rest],
      billMinor: 100_000,
    });
    expect(next.map((i) => i.dueOn)).toEqual(["2027-01-10", "2027-06-17"]);
  });

  it("asks for nothing more when the price falls below what was paid", () => {
    const next = replan({
      ...stay,
      agreed: [{ ...thirty, state: "paid" }, rest],
      billMinor: 20_000,
    });
    expect(next.map((i) => i.amountMinor)).toEqual([30_000, 0]);
  });

  it("keeps the amount and the day of a part written before its terms were kept", () => {
    const old = part({ id: "x", amountMinor: 40_000, dueOn: "2027-03-01" });
    expect(replan({ ...stay, agreed: [old], billMinor: 100_000 })[0]).toMatchObject({
      amountMinor: 40_000,
      dueOn: "2027-03-01",
    });
    expect(replan({ ...stay, agreed: [old], billMinor: 10_000 })[0]!.amountMinor).toBe(10_000);
  });

  it("drops a part that was called off", () => {
    expect(
      replan({ ...stay, agreed: [{ ...rest, state: "cancelled" }], billMinor: 100_000 }),
    ).toEqual([]);
  });
});

describe("whatGuestOwes (spec 10 §10.4c)", () => {
  const plan = [thirty, rest];
  const owes = (i: Partial<Parameters<typeof whatGuestOwes>[0]>) =>
    whatGuestOwes({
      dueMinor: 100_000,
      paidMinor: 0,
      plan,
      today: "2027-01-10",
      arrival: "2027-06-01",
      off: false,
      ...i,
    });

  it("says what is due today and what comes later", () => {
    expect(owes({})).toMatchObject({
      nowMinor: 30_000,
      since: "2027-01-10",
      laterMinor: 70_000,
      nextOn: "2027-05-18",
      onArrivalMinor: 0,
    });
    expect(owes({}).lines.map((l) => l.state)).toEqual(["due", "later"]);
  });

  it("is late from the day after", () => {
    expect(owes({ today: "2027-01-11" }).lines[0]!.state).toBe("late");
  });

  it("counts money in the order it falls due, however it came in", () => {
    const o = owes({ dueMinor: 60_000, paidMinor: 40_000, today: "2027-02-01" });
    expect(o).toMatchObject({ nowMinor: 0, since: null, laterMinor: 60_000 });
    expect(o.lines.map((l) => [l.state, l.openMinor])).toEqual([
      ["paid", 0],
      ["later", 60_000],
    ]);
  });

  it("leaves what no part asks for to the day of arrival, and then it is due", () => {
    const some = { dueMinor: 104_000, today: "2027-02-01" };
    expect(owes({ ...some, plan: [thirty] })).toMatchObject({
      nowMinor: 30_000,
      onArrivalMinor: 74_000,
      nextOn: "2027-06-01",
    });
    expect(owes({ ...some, plan: [thirty], today: "2027-06-01" })).toMatchObject({
      nowMinor: 104_000,
      onArrivalMinor: 0,
    });
    // no rules at all: paid at the property, as before there were any
    expect(owes({ plan: [] })).toMatchObject({ nowMinor: 0, onArrivalMinor: 100_000 });
  });

  it("a payment on the day of arrival is paid at the door, and money covers it in its turn", () => {
    const door = part({
      id: "door",
      terms: {
        trigger: "before_arrival",
        offsetDays: 0,
        amount: { kind: "fixed", amountMinor: 20_000 },
      },
      position: 1,
      dueOn: "2027-06-01",
      amountMinor: 20_000,
    });
    const after = { ...rest, id: "after", position: 2, dueOn: "2027-06-11", amountMinor: 50_000 };
    const parts = [thirty, door, after];
    const o = (paidMinor: number, today: string) =>
      owes({ plan: parts, paidMinor, dueMinor: 100_000 - paidMinor, today });
    expect(o(30_000, "2027-02-01")).toMatchObject({
      nowMinor: 0,
      nextOn: "2027-06-01",
      onArrivalMinor: 20_000,
      laterMinor: 50_000,
    });
    // nothing is a line of its own that a card or a message could be sent for
    expect(o(30_000, "2027-02-01").lines.map((l) => l.id)).toEqual(["a", "after"]);
    expect(o(30_000, "2027-06-01")).toMatchObject({
      nowMinor: 20_000,
      since: "2027-06-01",
      onArrivalMinor: 0,
      laterMinor: 50_000,
    });
    // paid at the door: the part ten days later stays as it was
    expect(o(50_000, "2027-06-02")).toMatchObject({ nowMinor: 0, since: null, laterMinor: 50_000 });
    expect(o(30_000, "2027-06-20")).toMatchObject({ nowMinor: 70_000, since: "2027-06-01" });
  });

  it("a stay that does not take place owes its fee now and nothing else", () => {
    expect(owes({ off: true, dueMinor: 25_000, paidMinor: 5_000 })).toEqual({
      nowMinor: 25_000,
      since: null,
      laterMinor: 0,
      nextOn: null,
      onArrivalMinor: 0,
      lines: [],
    });
  });

  it("money given back without lowering the price is owed again", () => {
    // both parts were paid, 20,000 went back so that the guest can pay another way
    const o = owes({
      dueMinor: 20_000,
      paidMinor: 80_000,
      today: "2027-05-20",
      plan: plan.map((i) => ({ ...i, state: "paid" as const })),
    });
    expect(o).toMatchObject({ nowMinor: 20_000, since: "2027-05-18" });
  });

  const day = (n: number) => LocalDate.parse("2027-01-01").plusDays(n).toString();
  const amount = fc.oneof(
    fc
      .integer({ min: 0, max: 10_000 })
      .map((percentBps): PaymentAmount => ({ kind: "percent", percentBps })),
    fc
      .integer({ min: 0, max: 200_000 })
      .map((amountMinor): PaymentAmount => ({ kind: "fixed", amountMinor })),
    fc.constant<PaymentAmount>({ kind: "remainder" }),
  );
  const story = fc.record({
    parts: fc.array(
      fc.record({
        trigger: fc.constantFrom<PaymentTrigger>("confirmation", "before_arrival", "after_arrival"),
        // the day of arrival itself is paid at the door, so it has to come up often
        offsetDays: fc.oneof(fc.constant(0), fc.nat(60)),
        amount,
        paid: fc.boolean(),
      }),
      { minLength: 1, maxLength: 4 },
    ),
    first: fc.nat(300_000),
    bill: fc.nat(300_000),
    paid: fc.oneof(fc.constant(0), fc.nat(300_000)),
    arrival: fc.integer({ min: 0, max: 160 }),
    today: fc.integer({ min: 0, max: 120 }),
    cancelled: fc.nat(9).map((n) => n === 0),
  });
  type Story = typeof story extends fc.Arbitrary<infer T> ? T : never;
  const play = (s: Story) => {
    const arrival = day(s.arrival);
    const agreed = planPayments({
      plan: { id: "p", name: "p", parts: s.parts },
      totalMinor: s.first,
      currency: "EUR",
      arrival,
      bookedOn: day(0),
    }).map((i): AgreedInstalment => ({
      id: `r${String(i.position)}`,
      name: i.name,
      terms: i.terms,
      position: i.position,
      dueOn: i.dueOn,
      amountMinor: i.amountMinor,
      state: s.parts[i.position]!.paid ? "paid" : "scheduled",
    }));
    const plan = replan({
      agreed,
      billMinor: s.bill,
      currency: "EUR",
      arrival,
      bookedOn: day(0),
    });
    const at = (today: number) =>
      whatGuestOwes({
        dueMinor: Math.max(0, s.bill - s.paid),
        paidMinor: s.paid,
        plan,
        today: day(today),
        arrival,
        off: s.cancelled,
      });
    return { agreed, plan, at };
  };

  it("never invents or loses a cent, and time only moves money from later to now", () => {
    let several = 0;
    let later = 0;
    fc.assert(
      fc.property(story, (s) => {
        const { agreed, plan, at } = play(s);
        const due = Math.max(0, s.bill - s.paid);
        const o = at(s.today);
        if (plan.length > 1) several++;
        if (o.laterMinor > 0) later++;
        expect(o.nowMinor + o.laterMinor + o.onArrivalMinor).toBe(due);
        for (const n of [o.nowMinor, o.laterMinor, o.onArrivalMinor])
          expect(Number.isInteger(n) && n >= 0).toBe(true);
        expect(o.lines.reduce((n, l) => n + l.openMinor, 0)).toBeLessThanOrEqual(due);
        expect(at(s.today + 1).nowMinor).toBeGreaterThanOrEqual(o.nowMinor);
        // from the day of arrival nothing is left "for the arrival"
        if (s.today >= s.arrival) expect(o.onArrivalMinor).toBe(0);
        // a part that is paid is never rewritten, and the rest never asks for more than the bill
        for (const i of agreed.filter((x) => x.state === "paid"))
          expect(plan.find((x) => x.id === i.id)).toEqual(i);
        const settled = agreed.reduce((n, i) => n + (i.state === "paid" ? i.amountMinor : 0), 0);
        const open = plan.reduce((n, i) => n + (i.state === "paid" ? 0 : i.amountMinor), 0);
        expect(open).toBeLessThanOrEqual(Math.max(0, s.bill - settled));
      }),
      { numRuns: 400 },
    );
    expect(several).toBeGreaterThan(80);
    expect(later).toBeGreaterThan(30);
  });

  it("a stay that has not changed keeps its agreement to the cent, whatever is paid already", () => {
    let outOfOrder = 0;
    fc.assert(
      fc.property(story, (s) => {
        const { agreed, plan } = play({ ...s, bill: s.first });
        expect(plan).toEqual(agreed);
        if (agreed.some((i, n) => i.position !== n)) outOfOrder++;
      }),
      { numRuns: 400 },
    );
    // also with a payment that takes its share early and is due late
    expect(outOfOrder).toBeGreaterThan(20);
  });
});

describe("when to ask and when to try the card again", () => {
  it("asks when it falls due, three days later, four days after that, then leaves it to a person", () => {
    const since = "2027-02-27";
    expect(nextAskOn({ since, asks: 0, lastAskOn: null })).toBe("2027-02-27");
    expect(nextAskOn({ since, asks: 1, lastAskOn: "2027-02-27" })).toBe("2027-03-02");
    expect(nextAskOn({ since, asks: 2, lastAskOn: "2027-03-02" })).toBe("2027-03-06");
    expect(nextAskOn({ since, asks: 3, lastAskOn: "2027-03-06" })).toBeNull();
  });

  it("tries a refused card six times in about two weeks", () => {
    let day: string | null = nextChargeOn({ since: "2027-02-01", refusals: 0, lastTryOn: null });
    const tries: string[] = [];
    while (day !== null) {
      tries.push(day);
      day = nextChargeOn({ since: "2027-02-01", refusals: tries.length, lastTryOn: day });
    }
    expect(tries).toEqual([
      "2027-02-01",
      "2027-02-02",
      "2027-02-04",
      "2027-02-07",
      "2027-02-11",
      "2027-02-16",
    ]);
  });
});

describe("nextSteps: what happens by itself, for the job and for the screen", () => {
  const none: CollectionHistory = {
    asks: 0,
    lastAskOn: null,
    lastNoticeOn: null,
    refusals: 0,
    lastTryOn: null,
    lastFailure: null,
  };
  const money = (today: string, paidMinor = 0) =>
    stayMoney(
      {
        status: "new",
        nobodyCame: false,
        paymentCollect: null,
        totalMinor: 100_000,
        unusedMinor: 0,
        roomChargesMinor: 0,
        otherChargesMinor: 0,
        paidMinor,
        currency: "EUR",
        arrival: "2027-06-01",
        bookedOn: "2027-01-10",
        agreed: [
          {
            id: "a",
            name: "Direct",
            terms: {
              trigger: "confirmation",
              offsetDays: 0,
              amount: { kind: "percent", percentBps: 3000 },
            },
            position: 0,
            dueOn: "2027-01-10",
            amountMinor: 30_000,
            state: "scheduled",
          },
          {
            id: "b",
            name: "Direct",
            terms: { trigger: "before_arrival", offsetDays: 30, amount: { kind: "remainder" } },
            position: 1,
            dueOn: "2027-05-02",
            amountMinor: 70_000,
            state: "scheduled",
          },
        ],
      },
      today,
    );
  const card = { charge: true, write: true };
  const link = { charge: false, write: true };

  it("asks with a link when no card is kept, on the day it falls due", () => {
    expect(nextSteps(money("2027-01-10"), none, link)).toEqual({
      amountMinor: 30_000,
      chargeOn: null,
      noticeOn: null,
      askOn: "2027-01-10",
    });
    expect(nextSteps(money("2027-01-11", 30_000), none, link)).toEqual({
      amountMinor: 70_000,
      chargeOn: null,
      noticeOn: null,
      askOn: "2027-05-02",
    });
  });

  it("charges a kept card, tells the guest three days before, and tells them once", () => {
    const m = money("2027-04-01", 30_000);
    expect(nextSteps(m, none, card)).toEqual({
      amountMinor: 70_000,
      chargeOn: "2027-05-02",
      noticeOn: "2027-04-29",
      askOn: null,
    });
    expect(nextSteps(m, { ...none, lastNoticeOn: "2027-04-29" }, card)!.noticeOn).toBeNull();
    // told of an earlier date, before the stay was moved: they hear the new one
    expect(nextSteps(m, { ...none, lastNoticeOn: "2027-03-01" }, card)!.noticeOn).toBe(
      "2027-04-29",
    );
  });

  it("asks for another way to pay only after the card was refused, and tries it again too", () => {
    const m = money("2027-05-02", 30_000);
    expect(nextSteps(m, none, card)).toMatchObject({ chargeOn: "2027-05-02", askOn: null });
    expect(nextSteps(m, { ...none, refusals: 1, lastTryOn: "2027-05-02" }, card)).toMatchObject({
      chargeOn: "2027-05-03",
      askOn: "2027-05-02",
    });
  });

  it("leaves it to a person after the third ask, and when nobody may be written to", () => {
    const m = money("2027-05-20", 30_000);
    expect(nextSteps(m, { ...none, asks: 3, lastAskOn: "2027-05-09" }, link)).toEqual({
      amountMinor: 70_000,
      chargeOn: null,
      noticeOn: null,
      askOn: null,
    });
    expect(nextSteps(m, none, { charge: false, write: false })).toMatchObject({ askOn: null });
  });

  it("leaves what is paid at the door to the door, before and after that day", () => {
    const facts = money("2027-01-10");
    const door = stayMoney(
      {
        status: "new",
        nobodyCame: false,
        paymentCollect: null,
        totalMinor: 100_000,
        unusedMinor: 0,
        roomChargesMinor: 0,
        otherChargesMinor: 0,
        paidMinor: 0,
        currency: "EUR",
        arrival: "2027-06-01",
        bookedOn: "2027-01-10",
        agreed: [
          {
            ...facts.plan[1]!,
            terms: { trigger: "before_arrival", offsetDays: 0, amount: { kind: "remainder" } },
          },
        ],
      },
      "2027-06-02",
    );
    expect(door.owed.nowMinor).toBe(100_000);
    expect(nextSteps(door, none, card)).toBeNull();
    expect(nextSteps(door, none, link)).toBeNull();
  });

  it("has nothing to do when everything is paid", () => {
    expect(nextSteps(money("2027-05-20", 100_000), none, link)).toBeNull();
  });
});

describe("stayMoney: one answer for every screen, message and charge (spec 10 §10.4c)", () => {
  const facts = {
    status: "new",
    nobodyCame: false,
    paymentCollect: null,
    totalMinor: 100_000,
    unusedMinor: 0,
    roomChargesMinor: 0,
    otherChargesMinor: 4_000,
    paidMinor: 0,
    currency: "EUR",
    arrival: "2027-06-01",
    bookedOn: "2027-01-10",
    agreed: [thirty, rest],
  };

  it("works the agreement out for the bill as it is: the extra goes to the last instalment", () => {
    const m = stayMoney(facts, "2027-01-10");
    expect(m).toMatchObject({
      balance: { kind: "due", dueMinor: 104_000 },
      billMinor: 104_000,
      instalmentsMinor: 31_200,
      owed: { nowMinor: 31_200, laterMinor: 72_800, onArrivalMinor: 0 },
    });
  });

  it("asks a guest who paid the channel only for what was added here, and only on arrival", () => {
    const m = stayMoney({ ...facts, paymentCollect: "ota" }, "2027-02-01");
    expect(m).toMatchObject({
      balance: { kind: "due", dueMinor: 4_000 },
      plan: [],
      instalmentsMinor: 0,
      owed: { nowMinor: 0, onArrivalMinor: 4_000 },
    });
  });

  it("never collects by itself what is paid on arrival, nor the fee of a stay that is off", () => {
    const atTheDoor = {
      ...rest,
      terms: { ...rest.terms!, offsetDays: 0 },
      dueOn: "2027-06-01",
      amountMinor: 100_000,
    };
    // the plan says so, or says nothing: it is the same money
    for (const agreed of [[], [atTheDoor]]) {
      const arrived = stayMoney({ ...facts, agreed }, "2027-06-02");
      expect(arrived.owed.nowMinor).toBe(104_000);
      expect(arrived.instalmentsMinor).toBe(0);
    }
    const cancelled = stayMoney({ ...facts, status: "cancelled" }, "2027-02-01");
    // nobody came: the price is not charged, and the last instalment is not asked for any more
    const missed = stayMoney(
      { ...facts, nobodyCame: true, unusedMinor: facts.totalMinor },
      "2027-06-02",
    );
    for (const m of [cancelled, missed]) {
      expect(m).toMatchObject({ billMinor: 4_000, plan: [], instalmentsMinor: 0 });
      expect(m.owed).toMatchObject({ nowMinor: 4_000, since: null, lines: [] });
    }
  });

  it("owes nothing when the host has to give money back", () => {
    const m = stayMoney({ ...facts, paidMinor: 120_000 }, "2027-05-20");
    expect(m.balance).toEqual({ kind: "back", backMinor: 16_000 });
    expect(m.owed.nowMinor + m.owed.laterMinor + m.owed.onArrivalMinor).toBe(0);
  });
});
