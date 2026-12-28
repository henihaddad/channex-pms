import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { csvCell, csvLine } from "./csv.js";

/** What a spreadsheet reads back from one line. */
function read(line: string): string[] {
  const cells: string[] = [];
  let at = 0;
  while (at < line.length) {
    let text = "";
    at++; // the opening quote
    for (;;) {
      if (line[at] !== '"') text += line[at++];
      else if (line[at + 1] === '"') {
        text += '"';
        at += 2;
      } else break;
    }
    cells.push(text);
    at += 2; // the closing quote and the comma
  }
  return cells;
}

describe("csvCell", () => {
  it("quotes what it writes and leaves empty cells empty", () => {
    expect(csvLine(["Ana", 12, null, undefined, 'the "blue" room', true])).toBe(
      '"Ana","12","","","the ""blue"" room","true"',
    );
  });

  it("does not let a name run as a formula", () => {
    for (const bad of [
      '=HYPERLINK("https://x.example")',
      "@SUM(A1)",
      "+cmd|' /C calc'!A0",
      "-2+3+x",
    ])
      expect(csvCell(bad).startsWith(`"'`), bad).toBe(true);
  });

  it("leaves amounts, dates and phone numbers alone", () => {
    for (const good of [
      "-12.50",
      "-12.50 EUR",
      "-5.0%",
      "+351 912 345 678",
      "2026-12-28",
      "Ana = Maria",
      "-1,200.00",
    ])
      expect(csvCell(good), good).toBe(`"${good}"`);
  });

  it("is read back as it was written, apart from the apostrophe", () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { minLength: 1, maxLength: 6 }), (cells) => {
        const back = read(csvLine(cells));
        expect(back).toHaveLength(cells.length);
        back.forEach((text, i) => {
          expect([cells[i], `'${cells[i]!}`]).toContain(text);
        });
      }),
    );
  });
});
