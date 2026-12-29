import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import type { CellChange } from "@pms/core";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import { moves, moveText, pricesOf, whoText, type Say } from "./history-words";

type Locale = "en" | "fr" | "ar";
const say = (locale: Locale): Say =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale],
    namespace: "priceHistory",
    onError: (e) => {
      throw e;
    },
  }) as unknown as Say;
const told = (change: CellChange, locale: Locale = "en") =>
  moves(change, say(locale), "EUR", locale).map((m) => moveText(m, say(locale)));
const ana = { name: "Ana Duarte", kind: "person" } as const;

describe("the words of a price's history (CAL-8)", () => {
  it("says what moved, from what to what, the price first", () => {
    expect(told({ minStay: [2, 3], rate: [12000, 13050], stopSell: [false, true] })).toEqual([
      "Price from €120 to €130.50",
      "Blocked",
      "Minimum stay from 2 nights to 3 nights",
    ]);
    expect(told({ rate: [null, 9000] })).toEqual(["Price from no price to €90"]);
    expect(told({ maxStay: [0, 7] })).toEqual(["Maximum stay from no limit to 7 nights"]);
    expect(told({ minStayArrival: [2, 4], closedToArrival: [true, false] })).toEqual([
      "Minimum stay when arriving on this night from 2 nights to 4 nights",
      "Check-in opened",
    ]);
  });

  it("names the person or the API key, and the product when nobody pressed a button", () => {
    const by = (source: string, who: Parameters<typeof whoText>[0]["by"], follows = "Standard") =>
      whoText({ source, by: who }, follows, say("en"));
    expect(by("manual", ana)).toBe("Changed by Ana Duarte");
    expect(by("manual", { name: "My script", kind: "key" })).toBe("Changed by My script (API key)");
    expect(by("smart_pricing", null)).toBe("Smart pricing");
    expect(by("smart_pricing", ana)).toBe("Smart price, used by Ana Duarte");
    expect(by("derived", ana)).toBe("Follows Standard, changed by Ana Duarte");
    expect(by("taken_over_shut", null)).toBe("When this listing moved here");
    expect(by("opportunity", ana)).toBe("Taken up on the Opportunities page by Ana Duarte");
    // a way nobody has written words for yet is still told
    expect(by("plugin_x", null)).toBe("Changed");
  });

  it("has every word in every language, for every way a price can change", () => {
    const ways = ["manual", "bulk", "undo", "put_back", "smart_pricing", "smart_pricing_undo"];
    const more = ["smart_pricing_off", "today", "opportunity", "rate_import", "airbnb_import"];
    for (const locale of ["en", "fr", "ar"] as const) {
      for (const source of [...ways, ...more, "taken_over", "derived", "other"])
        for (const by of [null, ana])
          expect(whoText({ source, by }, "Standard", say(locale))).not.toBe("");
      const everything: CellChange = {
        rate: [1, 2],
        rates: [null, { 1: 3 }],
        minStay: [1, 2],
        minStayArrival: [1, 2],
        minStayThrough: [2, 1],
        maxStay: [7, 0],
        closedToArrival: [false, true],
        closedToDeparture: [false, true],
        stopSell: [true, false],
      };
      expect(told(everything, locale)).toHaveLength(9);
    }
    expect(told({ minStay: [1, 3] }, "fr")).toEqual(["Séjour minimum : de 1 nuit à 3 nuits"]);
  });

  it("follows the price from the oldest change known to the last", () => {
    expect(
      pricesOf([
        { change: { rate: [9000, 8000] } },
        { change: { minStay: [1, 2] } },
        { change: { rate: [12000, 9000] } },
      ]),
    ).toEqual([12000, 9000, 8000]);
    expect(pricesOf([{ change: { rate: [null, 9000] } }])).toEqual([9000]);
  });
});
