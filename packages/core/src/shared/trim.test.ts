import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { between, withoutEdges, withoutEnding } from "./trim.js";

describe("text without its edges", () => {
  it("takes off only what stands at the end", () => {
    expect(withoutEnding("https://app.example.com//", "/")).toBe("https://app.example.com");
    expect(withoutEnding("https://app.example.com/pms", "/")).toBe("https://app.example.com/pms");
    expect(withoutEnding("AbC==", "=")).toBe("AbC");
    expect(withoutEnding("///", "/")).toBe("");
    expect(withoutEnding("", "/")).toBe("");
  });

  it("does what the patterns did that it stands in for", () => {
    const text = fc.string({ unit: fc.constantFrom("a", "'", "-", "/", " ", "é") });
    fc.assert(
      fc.property(text, (s) => {
        expect(withoutEnding(s, "/")).toBe(s.replace(/\/+$/, ""));
        expect(withoutEdges(s, "'-")).toBe(s.replace(/^['-]+|['-]+$/g, ""));
      }),
    );
  });

  it("reads a hundred thousand slashes without starting over at each", () => {
    const long = `${"/".repeat(100_000)}a`;
    const started = performance.now();
    expect(withoutEnding(long, "/")).toBe(long);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("finds what two marks enclose", () => {
    expect(between("a <b>c</b> <b>d</b>", "<b>", "</b>")).toBe("c");
    expect(between("a <b>c", "<b>", "</b>")).toBeNull();
    expect(between("</b> <b>", "<b>", "</b>")).toBeNull();
  });
});
