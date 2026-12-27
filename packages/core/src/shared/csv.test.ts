import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { csvText } from "./csv.js";

/** What a spreadsheet reads back from one line. */
function read(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i <= line.length) {
    if (line[i] === '"') {
      let text = "";
      i += 1;
      while (!(line[i] === '"' && line[i + 1] !== '"')) {
        text += line[i];
        i += line[i] === '"' ? 2 : 1;
      }
      out.push(text);
      i += 2;
    } else {
      const end = line.indexOf(",", i);
      out.push(line.slice(i, end < 0 ? undefined : end));
      if (end < 0) break;
      i = end + 1;
    }
  }
  return out;
}

describe("rows for a spreadsheet", () => {
  it("writes nothing for what is not there, and quotes only where it must", () => {
    expect(csvText([["a", null, undefined, 3, true]])).toBe("a,,,3,true\r\n");
    expect(csvText([['He said "no"', "Rua A, 3", "two\nlines"]])).toBe(
      '"He said ""no""","Rua A, 3","two\nlines"\r\n',
    );
  });

  it("never lets a cell run as a formula", () => {
    for (const bad of ['=HYPERLINK("http://x","y")', "@SUM(A1)", "+cmd|' /C calc'!A0", "-2+3+x"])
      expect(read(csvText([[bad, "z"]]).slice(0, -2))[0]).toBe(`'${bad}`);
  });

  it("leaves phone numbers, amounts and days as they are", () => {
    for (const fine of ["+351 912 345 678", "-12.50", "-1,200.00", "2026-12-27", "+1 (555) 010-2"])
      expect(read(csvText([[fine]]).slice(0, -2))[0]).toBe(fine);
  });

  it("gives back every cell that was put in", () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ unit: fc.constantFrom("a", " ", ",", '"', "\n", "é", "7") }), {
          minLength: 1,
          maxLength: 6,
        }),
        (cells) => {
          expect(read(csvText([cells]).slice(0, -2))).toEqual(cells);
        },
      ),
    );
  });
});
