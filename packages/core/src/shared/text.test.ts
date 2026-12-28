import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { baseUrl, byCharacter, isMailAddress, trimEndOf, trimStartOf } from "./text.js";

describe("the ends of a text", () => {
  it("loses the characters it was asked to lose, and no other", () => {
    expect(trimEndOf("Ana Silva.,", ".,")).toBe("Ana Silva");
    expect(trimEndOf("a.b", ".")).toBe("a.b");
    expect(trimEndOf("...", ".")).toBe("");
    expect(trimStartOf("«« Olá »»", "« ")).toBe("Olá »»");
    fc.assert(
      fc.property(fc.string(), fc.string({ maxLength: 4 }), (text, chars) => {
        const kept = trimEndOf(text, chars);
        expect(text.startsWith(kept)).toBe(true);
        if (kept !== "") expect(chars).not.toContain(kept.at(-1));
        expect([...text.slice(kept.length)].every((c) => chars.includes(c))).toBe(true);
      }),
    );
  });

  it("makes the front of an address of what somebody configured", () => {
    expect(baseUrl("https://pms.example")).toBe("https://pms.example");
    expect(baseUrl("https://pms.example//")).toBe("https://pms.example");
    expect(baseUrl("https://pms.example/house/")).toBe("https://pms.example/house");
  });

  it("does not take longer for a text that is made to take long", () => {
    const from = performance.now();
    expect(trimEndOf(`${"/".repeat(200_000)}x`, "/")).toHaveLength(200_001);
    expect(isMailAddress(`a@${"b.".repeat(100_000)}@`)).toBe(false);
    expect(performance.now() - from).toBeLessThan(1_000);
  });
});

describe("the form of a mail address", () => {
  it("is a name, a sign and a site with a dot in it", () => {
    for (const yes of ["ana@casa.example", "a.b+c@mail.casa.example", "josé@casa.pt"])
      expect(isMailAddress(yes), yes).toBe(true);
    for (const no of ["", "ana", "ana@casa", "@casa.pt", "ana@casa.", "a@b@c.pt", "ana @casa.pt"])
      expect(isMailAddress(no), no).toBe(false);
  });
});

describe("the order of dates, ids and keys", () => {
  it("is the one a list has without a language", () => {
    fc.assert(
      fc.property(fc.array(fc.string({ unit: "binary" })), (list) => {
        const sorted = [...list].sort(byCharacter);
        sorted.slice(1).forEach((s, i) => expect(sorted[i]! <= s).toBe(true));
        for (const s of list)
          expect(sorted.filter((x) => x === s)).toEqual(list.filter((x) => x === s));
      }),
    );
    expect(["b", "ä", "a", "B"].sort(byCharacter)).toEqual(["B", "a", "b", "ä"]);
  });
});
