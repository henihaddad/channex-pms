import { describe, expect, it } from "vitest";
import { textParts } from "./linked-text";

describe("links in a message", () => {
  it("cuts a text where its links are, and leaves the full stop to the sentence", () => {
    expect(textParts("Park here: https://maps.example.com/p/12. See you soon!")).toEqual([
      { text: "Park here: " },
      { text: "maps.example.com/p/12", href: "https://maps.example.com/p/12" },
      { text: ". See you soon!" },
    ]);
  });

  it("shows where a long link leads, without its tail", () => {
    const href = "https://www.example.com/api/v1/guest/enter/with/a/long/path?token=abc&to=pay";
    expect(textParts(href)).toEqual([{ text: "example.com/api/v1/guest/enter/with/a…", href }]);
  });

  it("keeps a bracket that belongs to the link, and drops one around it", () => {
    expect(textParts("(https://example.com/a)").map((p) => p.href)).toEqual([
      undefined,
      "https://example.com/a",
      undefined,
    ]);
    expect(textParts("https://example.com/a_(b)")[0]!.href).toBe("https://example.com/a_(b)");
  });

  it("reads a message written to keep it busy as fast as any other", () => {
    const marks = "?!".repeat(50_000);
    const started = performance.now();
    expect(textParts(`https://example.com/${marks}x`)[0]!.text).toBe("example.com");
    expect(textParts(`https://example.com/a${marks}`)[0]!.href).toBe("https://example.com/a");
    expect(performance.now() - started).toBeLessThan(500);
  });

  it.each(["No link here", "", "javascript:alert(1)", "ftp://example.com"])(
    "leaves %j as it is",
    (text) => {
      expect(textParts(text).filter((p) => p.href)).toEqual([]);
      expect(
        textParts(text)
          .map((p) => p.text)
          .join(""),
      ).toBe(text);
    },
  );
});
