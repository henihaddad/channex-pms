import { describe, expect, it } from "vitest";
import { exampleMonth, readTerms, termFields, type Terms } from "./agreement-terms";

const read = (over: Record<string, string>, currency = "EUR") => {
  const fields = { ...termFields(null, currency), ...over };
  return readTerms((k) => fields[k] ?? "", currency);
};
const terms = (over: Record<string, string>, currency = "EUR"): Terms => {
  const r = read(over, currency);
  if ("problem" in r) throw new Error(r.problem);
  return r.terms;
};

describe("the terms of an agreement in a form", () => {
  it("come back as they were saved, whatever was agreed", () => {
    const agreed: Array<Record<string, string>> = [
      {},
      { commissionPct: "12,5", commissionBasis: "gross", vatOnFee: "on", vatRate: "23" },
      { model: "fixed_fee", fixedFee: "150", cleaningFees: "split", cleaningOwnerPct: "40" },
      { model: "guaranteed_rent", guaranteedRent: "1500.50", cleaningFees: "passed" },
      { model: "tiered", tier1Upto: "2000", tier1Rate: "15", tier2Rate: "20" },
      {
        deductible_maintenance: "marked_up",
        markup_maintenance: "10",
        ownerStays: "rate",
        ownerStayNightly: "30",
      },
      {
        ownerStayAllowanceNights: "14",
        payoutFrequency: "fortnightly",
        payoutDay: "10",
        payoutMinimum: "50",
        holdBackPct: "5",
      },
    ];
    for (const over of agreed) {
      const t = terms(over);
      const again = termFields(t, "EUR");
      expect(readTerms((k) => again[k] ?? "", "EUR")).toEqual({ terms: t });
    }
  });

  it("read an amount in the currency of the listing", () => {
    const rent = (raw: string, currency: string) =>
      terms({ model: "guaranteed_rent", guaranteedRent: raw }, currency).model;
    expect(rent("1500", "EUR")).toEqual({ kind: "guaranteed_rent", amountMinor: 150_000 });
    expect(rent("150000", "JPY")).toEqual({ kind: "guaranteed_rent", amountMinor: 150_000 });
    expect(rent("1500", "TND")).toEqual({ kind: "guaranteed_rent", amountMinor: 1_500_000 });
  });

  it("say what is missing or makes no sense, and only for what was chosen", () => {
    expect(read({ commissionPct: "" })).toEqual({ problem: "percent" });
    expect(read({ commissionPct: "120" })).toEqual({ problem: "percent" });
    expect(read({ model: "guaranteed_rent" })).toEqual({ problem: "amount" });
    expect(read({ model: "guaranteed_rent", guaranteedRent: "a lot" })).toEqual({
      problem: "amount",
    });
    expect(read({ ownerStays: "rate" })).toEqual({ problem: "amount" });
    expect(read({ vatOnFee: "on" })).toEqual({ problem: "percent" });
    expect(read({ payoutDay: "45" })).toEqual({ problem: "whole" });
    // the fixed fee of somebody who then chose a commission is nobody's concern
    expect(read({ fixedFee: "a lot", markup_linen: "x" })).toHaveProperty("terms");
  });

  it("show what they come to in a month", () => {
    const month = (over: Record<string, string>, currency = "EUR") =>
      exampleMonth(terms(over, currency), currency);
    const usual = month({});
    expect([usual.takingsMinor, usual.cleaningMinor]).toEqual([300_000, 15_000]);
    // 20% of what is left once the channel has taken its 15%
    expect(usual.totals).toMatchObject({
      otaCommission: 45_000,
      managementFee: 51_000,
      netDue: 204_000,
    });
    expect(month({ commissionBasis: "gross" }).totals.netDue).toBe(195_000);
    expect(month({ model: "guaranteed_rent", guaranteedRent: "1500" }).totals.netDue).toBe(150_000);
    expect(month({ cleaningFees: "passed" }).totals.netDue).toBe(219_000);
    expect(month({ payoutMinimum: "5000" }).totals.payable).toBe(0);
    expect(month({}, "JPY").takingsMinor).toBe(300_000);
  });
});
