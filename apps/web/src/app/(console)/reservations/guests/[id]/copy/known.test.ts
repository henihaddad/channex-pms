import { describe, expect, it } from "vitest";
import { underNames } from "./known";

const as = (name: string, email: string | null, over = {}) => ({
  ...{ name, email, phone: null, country: "FR", language: null },
  ...over,
});

describe("what is known about a guest, on their copy", () => {
  it("says each name once, with every address lent for it", () => {
    expect(
      underNames([
        as("Ana Silva", "a1@guest.example"),
        as("Ana Silva", "a2@guest.example", { phone: "+351 910 000 000", language: "pt" }),
        as("Ana Silva", "a1@guest.example", { phone: "+351 910 000 000", country: null }),
        as("Ana M. Silva", null, { country: "PT" }),
      ]),
    ).toEqual([
      {
        name: "Ana Silva",
        emails: ["a1@guest.example", "a2@guest.example"],
        ...{ phones: ["+351 910 000 000"], countries: ["FR"], languages: ["pt"] },
      },
      { name: "Ana M. Silva", ...{ emails: [], phones: [], countries: ["PT"], languages: [] } },
    ]);
  });
});
