import type { TemplateContext } from "@pms/core";
import { describe, expect, it } from "vitest";
import { inWords } from "./guest-format.js";

const stay = (over: Partial<TemplateContext> = {}): TemplateContext => ({
  guest: { first_name: "Léa" },
  booking: {
    arrival: "2026-10-10",
    departure: "2026-10-14",
    nights: 4,
    total: "412.50 EUR",
    reference: "HM1",
  },
  property: { name: "Alfama Loft" },
  access: { code: "4711", valid_from: "2026-10-10T14:00:00Z", valid_to: "2026-10-14T10:00:00Z" },
  facts: { totalMinor: 41_250, dueMinor: 41_250, currency: "EUR", timezone: "Europe/Lisbon" },
  ...over,
});

describe("inWords", () => {
  it("words days, hours and amounts in the language of the text, where the listing is", () => {
    const en = inWords(stay(), "en");
    expect(en.booking).toMatchObject({
      arrival: "Saturday 10 October",
      departure: "Wednesday 14 October",
      total: "€412.50",
      nights: 4,
      reference: "HM1",
    });
    expect(en.access).toEqual({
      code: "4711",
      valid_from: "Saturday 10 October at 15:00",
      valid_to: "Wednesday 14 October at 11:00",
    });
    const fr = inWords(stay(), "fr-CA");
    expect(fr.booking!.arrival).toBe("samedi 10 octobre");
    expect(fr.booking!.total).toMatch(/^412,50\s€$/);
    expect(inWords(stay(), "ar").booking!.arrival).toBe("السبت، 10 أكتوبر");
  });

  it("knows the conventions of languages guests are not answered in, and survives a wrong tag", () => {
    expect(inWords(stay(), "de").booking!.arrival).toBe("Samstag, 10. Oktober");
    for (const wrong of ["", "??", "x", "not a language"])
      expect(inWords(stay(), wrong).booking!.arrival).toBe("Saturday 10 October");
  });

  it("keeps a phone number the right way round in an Arabic sentence", () => {
    const at = stay({
      property: { name: "Alfama Loft", contact_phone: "+351 210 000 000" },
      guide: { emergency_phone: "+351 112", parking: "Rua 1" },
    });
    const ar = inWords(at, "ar");
    expect(ar.property.contact_phone).toBe("\u2066+351 210 000 000\u2069");
    expect(ar.guide).toEqual({ emergency_phone: "\u2066+351 112\u2069", parking: "Rua 1" });
    expect(inWords(at, "fr")).toMatchObject({ property: at.property, guide: at.guide });
  });

  it("writes an amount with the decimals its currency has", () => {
    const total = (totalMinor: number, currency: string) =>
      inWords(stay({ facts: { totalMinor, dueMinor: 0, currency, timezone: "UTC" } }), "en")
        .booking!.total;
    expect(total(41_200, "EUR")).toBe("€412");
    expect(total(41_200, "JPY")).toBe("JP¥41,200");
    expect(total(412_345, "TND")).toMatch(/^TND\s412\.345$/);
  });

  it("keeps a guest without a booking as it is and drops the raw facts", () => {
    const bare: TemplateContext = { guest: { first_name: "Léa" }, property: { name: "Alfama" } };
    expect(inWords(bare, "en")).toEqual(bare);
    expect(inWords(stay(), "en")).not.toHaveProperty("facts");
  });
});
