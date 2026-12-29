import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { csvText, readCsv } from "./csv.js";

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

describe("a file from a spreadsheet", () => {
  const cells = (text: string) => readCsv(text).map((r) => r.cells);

  it("separates with whatever its first row separates with, and nothing else", () => {
    expect(cells("a,b,c\n1;2,3,4")).toEqual([
      ["a", "b", "c"],
      ["1;2", "3", "4"],
    ]);
    expect(cells("date;price\n2026-10-04;210,50")).toEqual([
      ["date", "price"],
      ["2026-10-04", "210,50"],
    ]);
    expect(cells("a\tb, c\n1\t2,3")).toEqual([
      ["a", "b, c"],
      ["1", "2,3"],
    ]);
    // one column: a comma in it is part of the name
    expect(cells("title\nLoft, Alfama")).toEqual([["title"], ["Loft, Alfama"]]);
    // what is quoted does not count
    expect(cells('"a;b;c",d\n1,2')).toEqual([
      ["a;b;c", "d"],
      ["1", "2"],
    ]);
  });

  it("keeps quotes, separators and line breaks inside a cell, and counts lines as an editor does", () => {
    expect(cells('a,"1,200.00",c')).toEqual([["a", "1,200.00", "c"]]);
    expect(cells('x,"say ""hi""",z')).toEqual([["x", 'say "hi"', "z"]]);
    expect(cells('size,n\n5" pipe,2')[1]).toEqual(['5" pipe', "2"]);
    expect(readCsv('\uFEFFsep=;\r\na;b\r\n\r\n"two\nlines";2\r\n ; \r\nend;3')).toEqual([
      { line: 2, cells: ["a", "b"] },
      { line: 4, cells: ["two\nlines", "2"] },
      { line: 7, cells: ["end", "3"] },
    ]);
    expect(readCsv("")).toEqual([]);
    expect(readCsv(" \n\n")).toEqual([]);
  });

  it("gives back every row that was written, whichever separator wrote it", () => {
    const cell = fc
      .string({ unit: fc.constantFrom("a", " ", ",", ";", '"', "\n", "é", "7", "\t") })
      .map((c) => c.trim());
    fc.assert(
      fc.property(
        fc.constantFrom(",", ";", "\t"),
        fc.array(fc.tuple(cell, cell, cell), { maxLength: 6 }),
        (mark, table) => {
          const quote = (c: string) => `"${c.replaceAll('"', '""')}"`;
          const rows = [["one", "two", "three"], ...table];
          const text = rows.map((r) => r.map(quote).join(mark)).join("\r\n");
          expect(cells(text)).toEqual(rows.filter((r) => r.some((c) => c !== "")));
        },
      ),
    );
  });
});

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
