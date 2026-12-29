import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { csvText } from "./csv.js";

/** One line as a spreadsheet reads it (RFC 4180): what stands between quotes is one cell. */
function read(line: string): string[] {
  const cells: string[] = [];
  let rest = line;
  for (;;) {
    const quoted = /^"((?:[^"]|"")*)"(,|$)/.exec(rest);
    const plain = /^([^",\r\n]*)(,|$)/.exec(rest);
    const cell = quoted ?? plain;
    if (!cell) throw new Error(`not a line of CSV: ${rest}`);
    cells.push(quoted ? cell[1]!.replaceAll('""', '"') : cell[1]!);
    if (cell[2] === "") return cells;
    rest = rest.slice(cell[0].length);
  }
}
/** What stands after the mark that says UTF-8. */
const body = (text: string): string => {
  expect(text.startsWith("\uFEFF")).toBe(true);
  return text.slice(1);
};
const line = (text: string): string => body(text).slice(0, -2);

describe("rows for a spreadsheet", () => {
  it("writes nothing for what is not there, and quotes only where it must", () => {
    expect(body(csvText([["a", null, undefined, 3, true]]))).toBe("a,,,3,true\r\n");
    expect(body(csvText([['He said "no"', "Rua A, 3", "two\nlines"]]))).toBe(
      '"He said ""no""","Rua A, 3","two\nlines"\r\n',
    );
    expect(body(csvText([]))).toBe("");
  });

  it("never lets a cell run as a formula", () => {
    for (const bad of ['=HYPERLINK("http://x","y")', "@SUM(A1)", "+cmd|' /C calc'!A0", "-2+3+x"])
      expect(read(line(csvText([[bad, "z"]])))[0]).toBe(`'${bad}`);
  });

  it("leaves phone numbers, amounts and days as they are", () => {
    for (const fine of ["+351 912 345 678", "-12.50", "-1,200.00", "2026-12-27", "+1 (555) 010-2"])
      expect(read(line(csvText([[fine]])))[0]).toBe(fine);
  });

  it("gives back every cell that was put in", () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ unit: fc.constantFrom("a", " ", ",", '"', "\n", "é", "7") }), {
          minLength: 1,
          maxLength: 6,
        }),
        (cells) => {
          expect(read(line(csvText([cells])))).toEqual(cells);
        },
      ),
    );
  });
});
