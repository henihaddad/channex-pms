import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { icsFile, icsInstant, icsText } from "./ics.js";

describe("a calendar file", () => {
  it("keeps what would end a value inside it", () => {
    expect(icsText("Bins; glass, paper\r\nKeys \\ box")).toBe(
      "Bins\\; glass\\, paper\\nKeys \\\\ box",
    );
  });

  it("writes an instant on the clock of the world", () => {
    expect(icsInstant(Date.UTC(2026, 11, 31, 11, 5, 9, 250))).toBe("20261231T110509Z");
  });

  it("never sends a line longer than 75 bytes, cuts no character in two and loses nothing", () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ unit: "grapheme", maxLength: 200 }), { maxLength: 4 }),
        (texts) => {
          const lines = texts.map((s) => `SUMMARY:${icsText(s)}`);
          const file = icsFile(lines);
          for (const line of file.split("\r\n"))
            expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
          // half a character would read as this one; a text may hold it, no other may come
          const halves = (s: string) => s.split("\ufffd").length;
          expect(halves(file)).toBe(halves(lines.join("")));
          expect(file.replace(/\r\n /g, "")).toBe(lines.map((l) => `${l}\r\n`).join("") || "\r\n");
        },
      ),
    );
  });
});
