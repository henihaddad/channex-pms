import { describe, expect, it } from "vitest";
import type { PriceFactor } from "@pms/core";
import { createTranslator } from "next-intl";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import {
  factorText,
  mainReason,
  roughMoney,
  signedMoney,
  signedPercent,
  type Say,
} from "./smart-pricing-text";

const say = (locale: "en" | "fr" | "ar"): Say =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale] as typeof en,
    namespace: "smartPricing",
  }) as unknown as Say;
const factor = (f: Partial<PriceFactor> & Pick<PriceFactor, "key">): PriceFactor => ({
  bps: 0,
  amountMinor: 0,
  detail: {},
  ...f,
});

const FACTORS: PriceFactor[] = [
  factor({ key: "base", amountMinor: 12_100, detail: { minor: 12_100 } }),
  factor({ key: "month", bps: -700, amountMinor: -847, detail: { month: 12 } }),
  factor({ key: "weekday", bps: 1_500, amountMinor: 1_700, detail: { weekday: 5 } }),
  factor({ key: "event", bps: 3_000, amountMinor: 3_600, detail: { name: "Web Summit" } }),
  factor({
    key: "demand",
    bps: 1_200,
    amountMinor: 1_350,
    detail: { sellable: 20, booked: 14, actualBps: 7_000, expectedBps: 5_000 },
  }),
  factor({ key: "far_out", bps: 500, amountMinor: 600, detail: { lead: 200, days: 180 } }),
  factor({ key: "last_minute", bps: -2_000, amountMinor: -2_521, detail: { lead: 3, days: 14 } }),
  factor({ key: "gap", bps: -1_500, amountMinor: -1_800, detail: { nights: 2 } }),
  factor({ key: "rounding", amountMinor: 18 }),
  factor({ key: "floor", amountMinor: 400, detail: { minor: 9_400 } }),
  factor({ key: "ceiling", amountMinor: -400, detail: { minor: 36_300 } }),
];

describe("smart price sentences", () => {
  it("names every step in every language, with nothing left untranslated", () => {
    for (const locale of ["en", "fr", "ar"] as const)
      for (const f of FACTORS) {
        const { label, hint } = factorText(f, say(locale), "EUR", locale);
        expect(label, `${locale} ${f.key}`).toBeTruthy();
        expect(`${label}${hint ?? ""}`, `${locale} ${f.key}`).not.toMatch(/smartPricing|\{|\}/);
      }
  });

  it("puts the numbers behind a step next to it", () => {
    const t = say("en");
    const text = (key: PriceFactor["key"]) =>
      factorText(
        FACTORS.find((f) => f.key === key)!,
        t,
        "EUR",
        "en",
      );
    expect(text("month")).toEqual({ label: "December", hint: null });
    expect(text("last_minute")).toEqual({ label: "Last minute", hint: "3 days to go" });
    expect(text("demand").hint).toContain("14 of 20 nights");
    expect(text("floor").hint).toContain("€94");
  });

  it("gives the reason that is particular to the night before the month's", () => {
    expect(mainReason(FACTORS.filter((f) => f.key === "base" || f.key === "month"))?.key).toBe(
      "month",
    );
    expect(mainReason(FACTORS.filter((f) => f.key !== "event"))?.key).toBe("last_minute");
    expect(mainReason([FACTORS[0]!])).toBeUndefined();
  });

  it("signs changes and rounds averages to what they can claim", () => {
    expect(signedPercent(-2_000, "en")).toBe("−20%");
    expect(signedPercent(1_250, "en")).toBe("+12.5%");
    expect(signedMoney(1_350, "EUR", "en")).toBe("+€13.50");
    expect(roughMoney(11_963, "EUR", "en")).toBe("€120");
    expect(roughMoney(11_963, "JPY", "en")).toBe("¥11,963");
  });
});
