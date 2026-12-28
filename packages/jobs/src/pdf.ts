/**
 * A small PDF writer for the papers this product hands out: A4, Helvetica in two weights, rules and
 * boxes, no dependency. The same calls give the same bytes, so a statement made twice is one file
 * (OWN-1). The fonts are the ones every reader brings along, which is why they need not be packed in;
 * they know the letters of western Europe. `write` leaves the accent off a letter they do not know, and
 * leaves out what they cannot write at all: `legible` tells beforehand.
 */
export interface TextStyle {
  size?: number;
  bold?: boolean;
  /** Grey from 0 (black) to 1 (white), or red, green and blue. */
  color?: number | [number, number, number];
  align?: "left" | "right" | "center";
}

export const A4 = { width: 595, height: 842 } as const;

/** Glyph widths of the two fonts for the codes 32 to 255, in thousandths of the size (Adobe's metrics). */
const table = (widths: string): number[] => widths.split(" ").map(Number);
const REGULAR = table(
  "278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 " +
    "556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 " +
    "722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 " +
    "556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 " +
    "260 334 584 350 556 350 222 556 333 1000 556 556 333 1000 667 333 1000 350 611 350 350 222 " +
    "222 333 333 350 556 1000 333 1000 500 333 944 350 500 667 278 333 556 556 556 556 260 556 " +
    "333 737 370 556 584 333 737 333 400 584 333 333 333 556 537 278 333 333 365 556 834 834 834 " +
    "611 667 667 667 667 667 667 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 " +
    "778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 500 556 556 556 556 278 " +
    "278 278 278 556 556 556 556 556 556 556 584 611 556 556 556 556 500 556 500",
);
const BOLD = table(
  "278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 " +
    "556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 " +
    "722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 " +
    "556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 " +
    "280 389 584 350 556 350 278 556 500 1000 556 556 333 1000 667 333 1000 350 611 350 350 278 " +
    "278 500 500 350 556 1000 333 1000 556 333 944 350 500 667 278 333 556 556 556 556 280 556 " +
    "333 737 370 556 584 333 737 333 400 584 333 333 333 611 556 278 333 333 365 556 834 834 834 " +
    "611 722 722 722 722 722 722 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 " +
    "778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 556 556 556 556 556 278 " +
    "278 278 278 611 611 611 611 611 611 611 584 611 611 611 611 611 556 611 556",
);

/** The codes 128 to 159 of the encoding, where it differs from Latin-1. */
const SPECIAL = new Map(
  Object.entries({
    "€": 128,
    "‚": 130,
    ƒ: 131,
    "„": 132,
    "…": 133,
    "†": 134,
    "‡": 135,
    "‰": 137,
    Š: 138,
    "‹": 139,
    Œ: 140,
    Ž: 142,
    "‘": 145,
    "’": 146,
    "“": 147,
    "”": 148,
    "•": 149,
    "–": 150,
    "—": 151,
    "™": 153,
    š: 154,
    "›": 155,
    œ: 156,
    ž: 158,
    Ÿ: 159,
    // a table is copied into a spreadsheet, which reads a hyphen as a minus and nothing else
    "−": 45,
    "\u2009": 160,
    "\u202f": 160,
    ł: 108,
    Ł: 76,
    đ: 100,
    Đ: 208,
    ı: 105,
    ħ: 104,
  }),
);

/** The text as codes of the encoding; a letter it lacks loses its accent, and what is left is left out. */
function encode(text: string): number[] {
  const code = (ch: string): number | undefined => {
    const c = ch.codePointAt(0) ?? 0;
    return SPECIAL.get(ch) ?? ((c >= 32 && c < 127) || (c >= 160 && c < 256) ? c : undefined);
  };
  return [...text.normalize("NFC")].flatMap((ch) => {
    const known = code(ch);
    if (known !== undefined) return [known];
    return [...ch.normalize("NFD")].flatMap((part) => code(part) ?? []);
  });
}

/** Whether the paper can write enough of a text for a person to read it. */
export const legible = (text: string): boolean => {
  const letters = [...text].filter((ch) => /[\p{L}\p{N}]/u.test(ch));
  return letters.length > 0 && encode(letters.join("")).length === letters.length;
};

export const textWidth = (text: string, size = 10, bold = false): number =>
  (encode(text).reduce((a, c) => a + ((bold ? BOLD : REGULAR)[c - 32] ?? 0), 0) * size) / 1000;

/** The text cut to a width, with an ellipsis where something is missing. */
export function fitted(text: string, width: number, size = 10, bold = false): string {
  if (textWidth(text, size, bold) <= width) return text;
  let cut = [...text];
  while (cut.length > 0 && textWidth(`${cut.join("")}…`, size, bold) > width)
    cut = cut.slice(0, -1);
  return `${cut.join("").trimEnd()}…`;
}

/** The text on as many lines as it needs. */
export function wrapped(text: string, width: number, size = 10, bold = false): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/ +/)) {
    const longer = line === "" ? word : `${line} ${word}`;
    if (line !== "" && textWidth(longer, size, bold) > width) {
      lines.push(line);
      line = word;
    } else line = longer;
  }
  return [...lines, line].map((l) => fitted(l, width, size, bold));
}

const n = (v: number): string => String(Math.round(v * 100) / 100);
const ink = (c: number | [number, number, number], stroke: boolean): string =>
  typeof c === "number"
    ? `${n(c)} ${stroke ? "G" : "g"}`
    : `${c.map(n).join(" ")} ${stroke ? "RG" : "rg"}`;
const escaped = (codes: readonly number[]): string =>
  codes
    .map((c) =>
      c === 40 || c === 41 || c === 92 ? `\\${String.fromCharCode(c)}` : String.fromCharCode(c),
    )
    .join("");

/** Positions are measured from the top left corner, downwards, as one reads. */
export class Paper {
  private readonly pages: string[][] = [[]];

  constructor(private readonly about: { title: string; author: string; language: string }) {}

  get pageCount(): number {
    return this.pages.length;
  }

  addPage(): void {
    this.pages.push([]);
  }

  text(x: number, y: number, text: string, style: TextStyle = {}, page = this.pages.length): void {
    const { size = 10, bold = false, color = 0.13, align = "left" } = style;
    const codes = encode(text);
    if (codes.length === 0) return;
    const wide = align === "left" ? 0 : textWidth(text, size, bold);
    const at = align === "left" ? x : align === "right" ? x - wide : x - wide / 2;
    this.pages[page - 1]!.push(
      `BT ${ink(color, false)} /${bold ? "F2" : "F1"} ${n(size)} Tf ${n(at)} ${n(A4.height - y)} Td (${escaped(codes)}) Tj ET`,
    );
  }

  rule(x1: number, x2: number, y: number, color: TextStyle["color"] = 0.85, width = 0.5): void {
    const at = n(A4.height - y);
    this.pages
      .at(-1)!
      .push(`${ink(color, true)} ${n(width)} w ${n(x1)} ${at} m ${n(x2)} ${at} l S`);
  }

  box(x: number, y: number, width: number, height: number, color: TextStyle["color"] = 0.95): void {
    this.pages
      .at(-1)!
      .push(
        `${ink(color, false)} ${n(x)} ${n(A4.height - y - height)} ${n(width)} ${n(height)} re f`,
      );
  }

  bytes(): Uint8Array {
    const said = (text: string) => `(${escaped(encode(text))})`;
    const font = (name: string) =>
      `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
    const first = 6;
    const ids = this.pages.map((_, i) => first + i * 2);
    const objects = [
      `<< /Type /Catalog /Pages 2 0 R /Lang ${said(this.about.language)} /ViewerPreferences << /DisplayDocTitle true >> >>`,
      `<< /Type /Pages /Kids [${ids.map((id) => `${String(id)} 0 R`).join(" ")}] /Count ${String(ids.length)} >>`,
      font("Helvetica"),
      font("Helvetica-Bold"),
      `<< /Title ${said(this.about.title)} /Author ${said(this.about.author)} >>`,
      ...this.pages.flatMap((ops, i) => {
        const stream = ops.join("\n");
        return [
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${String(A4.width)} ${String(A4.height)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${String(first + i * 2 + 1)} 0 R >>`,
          `<< /Length ${String(stream.length)} >>\nstream\n${stream}\nendstream`,
        ];
      }),
    ];
    // one character is one byte from here on: every text went through the encoding
    let out = "%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n";
    const offsets = objects.map((body, i) => {
      const at = out.length;
      out += `${String(i + 1)} 0 obj\n${body}\nendobj\n`;
      return at;
    });
    const xref = out.length;
    out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
    for (const at of offsets) out += `${String(at).padStart(10, "0")} 00000 n \n`;
    out += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
    return Uint8Array.from(out, (ch) => ch.charCodeAt(0));
  }
}
