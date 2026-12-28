import { describe, expect, it } from "vitest";
import { frenchSpacing } from "./typography.js";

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
