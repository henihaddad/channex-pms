import { describe, expect, it } from "vitest";
import { amenityName } from "./amenities";

describe("what a place has, in the guest's language", () => {
  it("knows the usual words however a host writes them", () => {
    for (const raw of ["sea_view", "Sea view", "sea-view", " SEA VIEW ", "ocean view"])
      expect(amenityName(raw, "fr")).toBe("Vue sur la mer");
    expect(amenityName("elevator", "ar")).toBe("مصعد");
    expect(["wifi", "Wi-Fi", "WiFi", "wi_fi", "internet"].map((w) => amenityName(w, "en"))).toEqual(
      Array.from({ length: 5 }, () => "Wi-Fi"),
    );
  });

  it("keeps the host's own word when it is not one of them, tidied", () => {
    expect(amenityName("vinyl collection", "fr")).toBe("Vinyl collection");
    expect(amenityName("pets_allowed", "en")).toBe("Pets allowed");
    expect(amenityName("pool with a slide", "fr")).toBe("Pool with a slide");
    // a word every object knows is still only a word
    expect(amenityName("constructor", "fr")).toBe("Constructor");
  });
});
