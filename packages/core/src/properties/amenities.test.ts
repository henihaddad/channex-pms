import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  AMENITIES,
  AMENITY_GROUPS,
  amenityId,
  amenityKey,
  distinctAmenities,
  drawOf,
  tellingAmenities,
} from "./amenities.js";

describe("amenities under one name", () => {
  it("puts every one in exactly one group", () => {
    const grouped: string[] = Object.values(AMENITY_GROUPS).flat();
    expect([...grouped].sort()).toEqual([...AMENITIES].sort());
  });

  it("reads what hosts type and what channels send as the same thing", () => {
    for (const said of ["Wi-Fi", "wifi", "WIRELESS_INTERNET", " wi–fi "])
      expect(amenityKey(said), said).toBe("wifi");
    expect(amenityKey("washer")).toBe("washing_machine");
    expect(amenityKey("Garden or backyard")).toBe("garden");
    expect(amenityKey("Record player")).toBeNull();
    expect(amenityId(" Record  Player")).toBe("record player");
  });

  it("knows no spelling twice", () => {
    // a spelling under two names would make the second one unreachable
    for (const key of AMENITIES) expect(amenityKey(key.replaceAll("_", " ")) ?? key).toBe(key);
  });

  it("lists each thing once, as first written", () => {
    expect(distinctAmenities(["Wi-Fi", "Kitchen", "wifi", "", "Piano", "piano"])).toEqual([
      "Wi-Fi",
      "Kitchen",
      "Piano",
    ]);
  });

  it("finds what tells places apart: never what all of them have", () => {
    const places = [
      ["Wi-Fi", "Pool", "Garden"],
      ["wifi", "Swimming pool"],
      ["WIFI", "Sea view"],
    ];
    expect(tellingAmenities(places)).toEqual(["Pool", "Garden", "Sea view"]);
    expect(tellingAmenities([["Pool"]])).toEqual([]);
    fc.assert(
      fc.property(fc.array(fc.array(fc.constantFrom("Pool", "Sauna", "Wi-Fi", "tv"))), (xs) => {
        for (const a of tellingAmenities(xs)) {
          const having = xs.filter((l) => l.some((b) => amenityId(b) === amenityId(a))).length;
          expect(having).toBeGreaterThan(0);
          expect(having).toBeLessThan(xs.length);
        }
      }),
    );
  });

  it("puts on a card what draws people, else the rarest thing the place has", () => {
    const telling = ["Garden", "High chair", "swimming pool", "Record player"];
    expect(drawOf(["high chair", "garden"], telling)).toBe("Garden");
    expect(drawOf(["Garden", "Pool"], telling)).toBe("swimming pool");
    expect(drawOf(["High chair", "record player"], telling)).toBe("Record player");
    // the sea view every place has says nothing about this one
    expect(drawOf(["Sea view"], telling)).toBeUndefined();
  });
});
