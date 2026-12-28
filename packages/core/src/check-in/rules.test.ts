import { describe, expect, it } from "vitest";
import {
  BLANK,
  fillRules,
  isSignature,
  RULES_VARIABLES,
  rulesBlocks,
  STARTER_RULES,
} from "./index.js";

describe("the rules a guest reads", () => {
  it("fills in what is known and leaves a line for the rest", () => {
    expect(
      fillRules("{{guest.first_name}} stays at {property.name}, call {{property.contact_phone}}.", {
        "guest.first_name": "Mateus",
        "property.name": "Lagos House",
      }),
    ).toEqual({
      text: `Mateus stays at Lagos House, call ${BLANK}.`,
      missing: ["property.contact_phone"],
      unknown: [],
    });
  });

  it("never prints a door code, and says which names it does not know", () => {
    const r = fillRules("Code {{access.code}}, Wi-Fi {{unit.wifi_password}}", {});
    expect(r.unknown).toEqual(["access.code", "unit.wifi_password"]);
    expect(r.text).toBe(`Code ${BLANK}, Wi-Fi ${BLANK}`);
  });

  it("has a text to start from in every console language, with the same parts", () => {
    const values = Object.fromEntries(RULES_VARIABLES.map((v) => [v, "x"]));
    const shape = (locale: string) =>
      rulesBlocks(STARTER_RULES[locale]!).map((b) => `${b.kind}${b.lines.length}`);
    for (const locale of ["en", "fr", "es", "pt", "ar"]) {
      expect(fillRules(STARTER_RULES[locale]!, values), locale).toMatchObject({
        missing: [],
        unknown: [],
      });
      expect(shape(locale), locale).toEqual(shape("en"));
    }
    expect(shape("en")[0]).toBe("heading1");
  });

  it("reads headings, lists and paragraphs", () => {
    expect(
      rulesBlocks("Living here\n\n- No parties\n- No smoking\n\nBe kind.\nThank you."),
    ).toEqual([
      { kind: "heading", lines: ["Living here"] },
      { kind: "list", lines: ["No parties", "No smoking"] },
      { kind: "text", lines: ["Be kind.", "Thank you."] },
    ]);
  });
});

describe("a signature", () => {
  it("is strokes inside the box and nothing else", () => {
    expect(isSignature("M10 20L30 40L50 60")).toBe(true);
    expect(isSignature("M10 20L30 40L50 60M100 100L120 130")).toBe(true);
    // a tap, a single line, something outside the box, something that is no stroke
    for (const bad of [
      "",
      "M10 20",
      "M10 20L11 20",
      "M10 20L30 40L700 60",
      "M10 20L30 40L50 60Z",
      'M10 20L30 40L50 60"/><script>',
      "L10 20L30 40L50 60",
    ])
      expect(isSignature(bad), bad).toBe(false);
  });
});
