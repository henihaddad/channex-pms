import { describe, expect, it } from "vitest";
import { namesCountry } from "./country-search";

describe("a country, as somebody types it", () => {
  it("is its two letters, or its name in the reader's language", () => {
    expect(namesCountry("pt", "en")("PT")).toBe(true);
    expect(namesCountry(" Portugal ", "en")("PT")).toBe(true);
    expect(namesCountry("allem", "fr")("DE")).toBe(true);
    expect(namesCountry("reunion", "fr")("RE")).toBe(true);
    expect(namesCountry("البرتغال", "ar")("PT")).toBe(true);
    expect(namesCountry("allemagne", "en")("DE")).toBe(false);
  });

  it("is not the middle of a name, nor two letters that begin one", () => {
    expect(namesCountry("ran", "en")("FR")).toBe(false);
    expect(namesCountry("po", "en")("PT")).toBe(false);
    expect(namesCountry("", "en")("PT")).toBe(false);
  });
});
