import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { hasAmounts, READY_PLANS, type InstalmentTerms } from "@pms/core";
import {
  cardUse,
  currencyOf,
  draftOf,
  readPlan,
  withOneMore,
  type DepositDraft,
  type PlanFields,
} from "./plan-draft";

const plan = (over: Partial<PlanFields> = {}): PlanFields => ({
  name: "Summer",
  parts: READY_PLANS.part_now,
  keepCard: true,
  deposit: null,
  currency: null,
  propertyIds: [],
  channels: [],
  enabled: true,
  ...over,
});
const read = (d: ReturnType<typeof draftOf>, currency = "EUR") =>
  readPlan(d, currency, () => "auto");

describe("a payment plan while it is edited (spec 10 §10.4c)", () => {
  it("reads back exactly what was saved, whatever the currency's decimals", () => {
    const when = fc.record({
      trigger: fc.constantFrom(
        "confirmation" as const,
        "before_arrival" as const,
        "after_arrival" as const,
      ),
      days: fc.integer({ min: 1, max: 365 }),
      now: fc.boolean(),
    });
    let fixed = 0;
    let arrival = 0;
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            when,
            fc.oneof(
              fc
                .integer({ min: 1, max: 1500 })
                .map((percentBps) => ({ kind: "percent" as const, percentBps })),
              fc
                .integer({ min: 1, max: 9_999_999 })
                .map((amountMinor) => ({ kind: "fixed" as const, amountMinor })),
            ),
          ),
          { minLength: 0, maxLength: 5 },
        ),
        when,
        fc.option(
          fc.record({
            amountMinor: fc.integer({ min: 1, max: 9_999_999 }),
            opensDaysBefore: fc.integer({ min: 0, max: 365 }),
            returnDaysAfter: fc.integer({ min: 0, max: 60 }),
          }),
          { nil: null },
        ),
        fc.constantFrom("EUR", "TND", "JPY"),
        (shares, last, deposit, currency) => {
          let n = 0;
          const terms = (
            w: typeof last,
            amount: InstalmentTerms["amount"],
          ): PlanFields["parts"][number] => ({
            // a payment that was saved keeps its id, whatever else changes
            id: `part-${String(++n)}`,
            // the day of arrival has one way to be written
            trigger: w.now && w.trigger !== "confirmation" ? "before_arrival" : w.trigger,
            offsetDays: w.now || w.trigger === "confirmation" ? 0 : w.days,
            amount,
          });
          const parts = [
            ...shares.map(([w, a]) => terms(w, a)),
            terms(last, { kind: "remainder" }),
          ];
          const p = plan({
            parts,
            deposit,
            currency: hasAmounts({ parts, deposit }) ? currency : null,
          });
          fixed += parts.some((x) => x.amount.kind === "fixed") ? 1 : 0;
          arrival += parts.some((x) => x.trigger !== "confirmation" && x.offsetDays === 0) ? 1 : 0;
          expect(read(draftOf(p, currency), currency)).toEqual({ plan: p, problems: [] });
        },
      ),
      { numRuns: 300 },
    );
    expect(fixed).toBeGreaterThan(100);
    expect(arrival).toBeGreaterThan(100);
  });

  it("says what is wrong next to its field, and never saves a guess", () => {
    const wrong = (change: (d: ReturnType<typeof draftOf>) => void) => {
      const d = draftOf(plan(), "EUR");
      change(d);
      return read(d).problems;
    };
    expect(wrong(() => undefined)).toEqual([]);
    expect(wrong((d) => (d.parts[0]!.percent = "a lot"))).toEqual(["amount"]);
    expect(wrong((d) => (d.parts[0]!.percent = "100"))).toEqual(["nothing_left"]);
    expect(wrong((d) => Object.assign(d.parts[0]!, { share: "fixed", amount: "ten" }))).toEqual([
      "amount",
    ]);
    expect(wrong((d) => (d.parts[1]!.days = "soon"))).toEqual(["days"]);
    expect(wrong((d) => Object.assign(d, { everywhere: false, allChannels: false }))).toEqual([
      "listings",
      "channels",
    ]);
    expect(wrong((d) => Object.assign(d, { named: true, name: "  " }))).toEqual(["name"]);
    expect(wrong((d) => Object.assign(d, { parts: [] }))).toEqual(["empty"]);
    // a deposit without an amount is no deposit of nothing, and its days are days
    const deposit = (change: Partial<DepositDraft>) =>
      wrong((d) => Object.assign(d.deposit, { on: true, amount: "200", ...change }));
    expect(deposit({})).toEqual([]);
    expect(deposit({ amount: "" })).toEqual(["deposit"]);
    expect(deposit({ returns: "61" })).toEqual(["deposit_days"]);
    expect(deposit({ opens: "soon" })).toEqual(["deposit_days"]);
    expect(deposit({ on: false, amount: "a lot" })).toEqual([]);
  });

  it("the rest comes last wherever it stands on the screen, and Arabic digits read as well", () => {
    const d = draftOf(plan(), "TND");
    d.parts.reverse();
    d.parts[0]!.days = "٤٥";
    d.parts[1]!.percent = "٢٥٫٥";
    expect(read(d, "TND").plan.parts).toEqual([
      { trigger: "confirmation", offsetDays: 0, amount: { kind: "percent", percentBps: 2550 } },
      { trigger: "before_arrival", offsetDays: 45, amount: { kind: "remainder" } },
    ]);
    Object.assign(d.parts[1]!, { share: "fixed", amount: "١٥٠٫٥" });
    expect(read(d, "TND").plan).toMatchObject({
      currency: "TND",
      parts: [{ amount: { amountMinor: 150_500 } }, {}],
    });
  });

  it("one more payment always leaves a plan that works", () => {
    let parts = draftOf(null, "EUR").parts;
    const seen: number[] = [];
    for (let i = 0; i < 8; i++) {
      seen.push(parts.length);
      const r = read({ ...draftOf(null, "EUR"), parts });
      // five more shares of 20 % would be more than everything
      if (parts.length <= 4) expect(r.problems).toEqual([]);
      parts = withOneMore(parts);
    }
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 6, 6]);
    expect(
      withOneMore(draftOf(plan({ parts: [READY_PLANS.part_now[0]!] }), "EUR").parts)[1],
    ).toMatchObject({ share: "rest", id: null });
  });

  it("its amounts are in what its listings sell in", () => {
    const [eur, tnd, jpy] = ["EUR", "TND", "JPY"].map((currency) => ({ currency }));
    expect(currencyOf([eur!, tnd!, tnd!], "EUR")).toBe("EUR");
    expect(currencyOf([tnd!, jpy!, tnd!], "EUR")).toBe("TND");
    expect(currencyOf([], "EUR")).toBe("EUR");
    // shares are nobody's currency
    expect(read(draftOf(plan(), "TND"), "TND").plan.currency).toBeNull();
  });

  it("asks for a card only when there is something for it to stand for", () => {
    const [share, later] = READY_PLANS.part_now;
    expect(cardUse(READY_PLANS.all_now)).toBeNull();
    expect(cardUse([])).toBeNull();
    expect(cardUse(READY_PLANS.part_now)).toBe("later");
    expect(cardUse(READY_PLANS.before_arrival)).toBe("later");
    expect(cardUse(READY_PLANS.on_arrival)).toBe("guarantee");
    // the rest is not mentioned, so it is paid at the door
    expect(cardUse([share!])).toBe("guarantee");
    expect(cardUse([share!, { ...later!, offsetDays: 0 }])).toBe("guarantee");
  });

  it("is called after what it says until somebody names it", () => {
    expect(read(draftOf({ parts: READY_PLANS.all_now }, "EUR")).plan.name).toBe("auto");
    expect(read(draftOf(plan(), "EUR")).plan.name).toBe("Summer");
  });
});
