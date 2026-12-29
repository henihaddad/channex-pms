import { describe, expect, it } from "vitest";
import { matchesGuest } from "./search";

const ana = { name: "Ana Conceição", country: "PT" };
const jo = { name: "Jo Bloggs", country: null };

describe("the search in the guest list", () => {
  it("finds a guest by part of the name, without its accents", () => {
    expect(matchesGuest(ana, "conceicao", "en")).toBe(true);
    expect(matchesGuest(ana, " ANA ", "en")).toBe(true);
    expect(matchesGuest(jo, "ana", "en")).toBe(false);
  });
  it("finds a country by its letters and by its name in the reader's language", () => {
    expect(matchesGuest(ana, "pt", "en")).toBe(true);
    expect(matchesGuest(ana, "Portugal", "en")).toBe(true);
    expect(matchesGuest({ ...ana, country: "DE" }, "allem", "fr")).toBe(true);
    expect(matchesGuest(ana, "البرتغال", "ar")).toBe(true);
    expect(matchesGuest({ ...ana, country: "DE" }, "allemagne", "en")).toBe(false);
    expect(matchesGuest(jo, "Portugal", "en")).toBe(false);
  });
  it("does not mistake the middle of a country's name for the country", () => {
    expect(matchesGuest({ ...ana, country: "FR" }, "ran", "en")).toBe(false);
  });
});
