import { describe, expect, it } from "vitest";
import { GUEST_LANGUAGES } from "../messaging/guest-words.js";
import { stayMovedMessage } from "./moved-message.js";
import { rankPlaces, type FreePlace } from "./places.js";

const place = (id: string, o: Partial<FreePlace> = {}): FreePlace => ({
  roomTypeId: id,
  roomTypeTitle: id,
  propertyId: `p-${id}`,
  propertyTitle: id,
  city: "Lisbon",
  maxOccupancy: 4,
  left: 1,
  priceMinor: 40_000,
  currency: "EUR",
  ...o,
});
const stay = {
  propertyId: "p-home",
  city: "Lisbon",
  guests: 4,
  amountMinor: 40_000,
  currency: "EUR",
};
const order = (places: FreePlace[]) => rankPlaces(stay, places).map((p) => p.roomTypeId);

describe("where a stay could go", () => {
  it("wants a bed for everyone before anything else", () => {
    expect(
      order([place("small", { propertyId: "p-home", maxOccupancy: 2 }), place("big")]),
    ).toEqual(["big", "small"]);
  });

  it("prefers the same property, then the same town, then the nearest price", () => {
    expect(
      order([
        place("porto", { city: "Porto" }),
        place("dear", { priceMinor: 90_000 }),
        place("near", { priceMinor: 42_000, city: " lisbon " }),
        place("next-door", { propertyId: "p-home", priceMinor: 90_000 }),
        place("no-price", { priceMinor: null }),
        place("other-money", { currency: "USD" }),
      ]),
    ).toEqual(["next-door", "near", "dear", "no-price", "other-money", "porto"]);
  });

  it("does not think two places without a town are in the same one", () => {
    const nowhere = { ...stay, city: null };
    expect(
      rankPlaces(nowhere, [
        place("a", { city: null, priceMinor: 60_000 }),
        place("b", { city: "Porto" }),
      ]).map((p) => p.roomTypeId),
    ).toEqual(["b", "a"]);
  });
});

describe("telling the guest", () => {
  const moved = {
    language: "en",
    firstName: "Ana",
    place: "Garden Flat",
    from: "Villa Rosa",
    address: "Rua das Flores 12, Lisbon",
    arrivalDate: "2026-10-02",
    departureDate: "2026-10-05",
    staying: false,
  };

  it("says where, when, that the price stays, and what comes next", () => {
    expect(stayMovedMessage(moved)).toBe(
      "Hi Ana,\n\nYour stay from Friday 2 October to Monday 5 October is now at Garden Flat instead of Villa Rosa. I am sorry for the change. Your dates and your price stay the same. The address is Rua das Flores 12, Lisbon.\n\nI will send you everything you need to get in before you arrive.",
    );
    const here = stayMovedMessage({ ...moved, address: null, staying: true });
    expect(here).not.toContain("address");
    expect(here).toContain("when it suits you to change over");
  });

  it("speaks the guest's language, and English to a guest whose language we do not have", () => {
    const said = GUEST_LANGUAGES.map((language) => stayMovedMessage({ ...moved, language }));
    expect(new Set(said).size).toBe(GUEST_LANGUAGES.length);
    for (const text of said) {
      expect(text).toContain("Garden Flat");
      expect(text).toContain("Villa Rosa");
      expect(text).toContain("Rua das Flores 12, Lisbon");
    }
    expect(stayMovedMessage({ ...moved, language: "pt-BR" })).toContain("A sua estadia");
    expect(stayMovedMessage({ ...moved, language: "fi" })).toBe(stayMovedMessage(moved));
  });
});
