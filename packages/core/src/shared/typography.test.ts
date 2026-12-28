import { describe, expect, it } from "vitest";
import { frenchSpacing, plainRange } from "./typography.js";

describe("frenchSpacing", () => {
  it("holds a sentence together where French sets a space", () => {
    expect(frenchSpacing("Nouvelle réservation : Alfama Loft")).toBe(
      "Nouvelle réservation\u00a0: Alfama Loft",
    );
    expect(frenchSpacing("Touchez « Partager » ! Prêt ? Oui ; allons-y.")).toBe(
      "Touchez «\u00a0Partager\u00a0»\u00a0! Prêt\u00a0? Oui\u00a0; allons-y.",
    );
  });

  it("leaves everything else alone, the patterns inside a string included", () => {
    for (const same of [
      "Arrivée le 5 mars, 12:30.",
      "{n, plural, one {# nuit} other {# nuits}}",
      "{n, number, ::percent}",
      "",
    ])
      expect(frenchSpacing(same)).toBe(same);
  });

  it("does nothing the second time", () => {
    const once = frenchSpacing("Qui ? « Moi » : oui !");
    expect(frenchSpacing(once)).toBe(once);
  });
});

describe("plainRange", () => {
  const range = (locale: string, from: string, to: string) =>
    plainRange(
      new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }),
      new Date(from),
      new Date(to),
    );
  it("writes a stretch of days with plain spaces, and none within a month", () => {
    expect(range("en-GB", "2027-04-02", "2027-04-08")).toBe("2–8 Apr");
    expect(range("en-GB", "2027-04-29", "2027-05-02")).toBe("29 Apr – 2 May");
    expect(range("en-GB", "2026-12-30", "2027-01-02")).toBe("30 Dec 2026 – 2 Jan 2027");
    expect(range("fr", "2027-04-02", "2027-04-08")).toBe("2–8 avr.");
    expect(range("ar", "2027-04-02", "2027-04-08")).toBe("2–8 أبريل");
  });
});
