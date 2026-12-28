import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import type { NightChange } from "@pms/core";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import ar from "../messages/ar.json";
import { changeLines, lineText, whoText, type Say } from "./price-history-text";

const say = (locale: "en" | "fr" | "ar"): Say =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale],
    namespace: "priceHistory",
    onError: (e) => {
      throw e;
    },
  }) as unknown as Say;
const told = (change: NightChange, locale: "en" | "fr" | "ar" = "en") =>
  changeLines(change, say(locale), "EUR", locale).map((l) => lineText(l, say(locale)));

describe("the words of a price's history (CAL-8)", () => {
  it("says what moved, from what to what, the price first", () => {
    expect(told({ minStay: [2, 3], rate: [12000, 13050], stopSell: [false, true] })).toEqual([
      "Price from €120 to €130.50",
      "Closed for sale",
      "Minimum stay from 2 nights to 3 nights",
    ]);
    expect(told({ rate: [null, 9000] })).toEqual(["Price from no price to €90"]);
    expect(told({ maxStay: [0, 7] })).toEqual(["Maximum stay from no maximum to 7 nights"]);
    expect(told({ minStayArrival: [null, 4], closedToArrival: [true, false] })).toEqual([
      "Minimum stay when arriving on this night from as the minimum stay to 4 nights",
      "Check-in allowed again",
    ]);
  });

  it("names the person, or the product when nobody pressed a button", () => {
    const ana = { name: "Ana Duarte" };
    expect(whoText({ source: "manual", by: ana }, null, say("en"))).toBe("Changed by Ana Duarte");
    expect(whoText({ source: "smart_pricing", by: null }, null, say("en"))).toBe("Smart pricing");
    expect(whoText({ source: "smart_pricing", by: ana }, null, say("en"))).toBe(
      "Smart price, applied by Ana Duarte",
    );
    expect(whoText({ source: "derived", by: ana }, "Standard", say("en"))).toBe(
      "Follows Standard, changed by Ana Duarte",
    );
    // a source nobody has written words for yet is still told
    expect(whoText({ source: "plugin_x", by: null }, null, say("en"))).toBe("Changed");
  });

  it("has every word in every language, for every way a price can change", () => {
    for (const locale of ["en", "fr", "ar"] as const) {
      for (const source of [
        "manual",
        "bulk",
        "undo",
        "put_back",
        "smart_pricing",
        "rate_import",
        "opportunity",
        "airbnb_import",
        "derived",
        "other",
      ])
        for (const by of [null, { name: "Ana" }])
          expect(whoText({ source, by }, "Standard", say(locale))).not.toBe("");
      expect(
        told(
          {
            rate: [1, 2],
            rates: [null, { 1: 3 }],
            minStay: [1, 2],
            minStayArrival: [null, 2],
            minStayThrough: [2, null],
            maxStay: [7, 0],
            closedToArrival: [false, true],
            closedToDeparture: [false, true],
            stopSell: [true, false],
          },
          locale,
        ),
      ).toHaveLength(9);
    }
    expect(told({ minStay: [1, 3] }, "fr")).toEqual(["Séjour minimum : de 1 nuit à 3 nuits"]);
    expect(told({ minStay: [2, 3] }, "ar")).toEqual(["الحد الأدنى للإقامة: من ليلتان إلى 3 ليالٍ"]);
  });
});
