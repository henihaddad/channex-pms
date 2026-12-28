import { describe, expect, it } from "vitest";
import { columnLetters, serialDay, sheetNames, xlsx, type Workbook } from "./xlsx.js";
import { crc32, zip } from "./zip.js";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** The files of an archive that was written without compression, found through its directory. */
function unzip(file: Uint8Array): Map<string, string> {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const end = file.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const [crc, size, length, start] = [
      view.getUint32(at + 16, true),
      view.getUint32(at + 24, true),
      view.getUint16(at + 28, true),
      view.getUint32(at + 42, true),
    ];
    const name = text(file.slice(at + 46, at + 46 + length));
    expect(view.getUint32(start, true)).toBe(0x04034b50);
    const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
    const data = file.slice(from, from + size);
    expect(crc32(data)).toBe(crc);
    files.set(name, text(data));
    at += 46 + length;
  }
  return files;
}

describe("zip", () => {
  it("has the checksum everybody else has", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("keeps every file under its name, empty ones and names with accents too", () => {
    const data = (s: string) => new TextEncoder().encode(s);
    const files = unzip(
      zip([
        { name: "a.txt", data: data("hello") },
        { name: "dossier/été.txt", data: data("") },
        { name: "b.txt", data: data("ضيف") },
      ]),
    );
    expect([...files]).toEqual([
      ["a.txt", "hello"],
      ["dossier/été.txt", ""],
      ["b.txt", "ضيف"],
    ]);
  });
});

describe("xlsx", () => {
  const book: Workbook = {
    sheets: [
      {
        name: "Money: per day",
        header: ["Day", "Guest", "Amount", "Share"],
        rows: [
          [
            { date: "2026-12-27", format: "day" },
            { text: 'Ana & <b>Bo</b> "x"\u0000\ud800' },
            { number: "1234.50", format: "amount", decimals: 2 },
            { number: "0.824", format: "percent" },
          ],
          [null, { text: "=1+1" }, { number: "12.345", format: "amount", decimals: 3 }],
        ],
        footer: [[{ text: "Total", bold: true }]],
      },
      { name: "Money/per day", header: [], rows: [[{ text: "about" }]], footer: [] },
    ],
  };
  const files = unzip(xlsx(book));
  const sheet = files.get("xl/worksheets/sheet1.xml")!;

  it("holds the parts a spreadsheet program looks for", () => {
    expect([...files.keys()]).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);
    expect(files.get("xl/workbook.xml")).toContain('name="Money  per day"');
    expect(files.get("xl/workbook.xml")).toContain('name="Money per day"');
  });

  it("writes dates as days, numbers as numbers, and text that nothing can run", () => {
    expect(sheet).toMatch(/<c r="A2" s="\d+"><v>46383<\/v><\/c>/);
    expect(sheet).toMatch(/<c r="C2" s="\d+"><v>1234\.50<\/v><\/c>/);
    expect(sheet).toContain("Ana &amp; &lt;b&gt;Bo&lt;/b&gt; &quot;x&quot;</t>");
    expect(sheet).toMatch(/<c r="B3" s="\d+" t="inlineStr"><is><t xml:space="preserve">=1\+1<\/t>/);
    expect(sheet).not.toContain("<f>");
    // an empty cell is not written, and the next one keeps its place
    expect(sheet).not.toContain('r="A3"');
    expect(sheet).toContain('r="C3"');
  });

  it("keeps the names in view and filters the list without its totals", () => {
    expect(sheet).toContain('<pane ySplit="1" topLeftCell="A2"');
    expect(sheet).toContain('<autoFilter ref="A1:D3"/>');
    expect(sheet).toContain('<row r="4">');
    expect(files.get("xl/worksheets/sheet2.xml")).not.toContain("autoFilter");
  });

  it("turns around for a language that is read from the right", () => {
    expect(sheet).not.toContain("rightToLeft");
    expect(unzip(xlsx({ ...book, rightToLeft: true })).get("xl/worksheets/sheet1.xml")).toContain(
      'rightToLeft="1"',
    );
  });

  it("knows its columns, days and names", () => {
    expect([0, 25, 26, 51, 52, 701, 702].map(columnLetters)).toEqual([
      "A",
      "Z",
      "AA",
      "AZ",
      "BA",
      "ZZ",
      "AAA",
    ]);
    expect(serialDay("1900-03-01")).toBe(61);
    expect(serialDay("2026-12-27")).toBe(46383);
    expect(sheetNames(["", "a".repeat(40), "A".repeat(35), "'quoted'"])).toEqual([
      "Sheet",
      "a".repeat(31),
      `${"A".repeat(27)} (2)`,
      "quoted",
    ]);
  });
});
