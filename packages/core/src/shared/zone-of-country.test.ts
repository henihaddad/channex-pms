import { describe, expect, it } from "vitest";
import { localTime } from "./zone-time.js";
import { zoneOfCountry } from "./zone-of-country.js";

describe("zoneOfCountry", () => {
  it("knows the zone of a country that has one, or one most people live in", () => {
    expect(zoneOfCountry("FR")).toBe("Europe/Paris");
    expect(zoneOfCountry("TN")).toBe("Africa/Tunis");
    expect(zoneOfCountry("GB")).toBe("Europe/London");
    // the Canary Islands, Madeira and Alaska come first in the list
    expect(zoneOfCountry("ES")).toBe("Europe/Madrid");
    expect(zoneOfCountry("PT")).toBe("Europe/Lisbon");
    expect(zoneOfCountry("us")).toBe("America/New_York");
  });

  it("says UTC where nothing is known", () => {
    for (const nothing of [null, undefined, "", " ", "ZZ", "Germany", "D", "49"])
      expect(zoneOfCountry(nothing)).toBe("UTC");
  });

  it("only ever answers with a zone the clock can be read in", () => {
    const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
    for (const a of letters)
      for (const b of letters)
        expect(localTime(0, zoneOfCountry(a + b)).date).toMatch(/^19(69|70)-/);
  });
});
