/**
 * A QR code (ISO/IEC 18004) of a web address, for a phone to open what a computer shows. Bytes only,
 * error correction level M (a code that lost 15% still reads), up to version 10: 213 characters.
 */
const ECC_WORDS = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const LARGEST = ECC_WORDS.length;

/** Places for data and error correction, once finders, timing, format and version are drawn. */
function rawBits(version: number): number {
  const all = (16 * version + 128) * version + 64;
  if (version < 2) return all;
  const aligned = Math.floor(version / 7) + 2;
  return all - ((25 * aligned - 10) * aligned - 55) - (version >= 7 ? 36 : 0);
}
const rawWords = (version: number): number => Math.floor(rawBits(version) / 8);
const dataWords = (version: number): number =>
  rawWords(version) - ECC_WORDS[version - 1]! * BLOCKS[version - 1]!;
const countBits = (version: number): number => (version < 10 ? 8 : 16);

/** The text as the code words of one version: mode, length, bytes, and the filling after them. */
function words(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, countBits(version));
  for (const b of bytes) push(b, 8);
  const room = dataWords(version) * 8;
  push(0, Math.min(4, room - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const empty = (room - bits.length) / 8;
  for (let i = 0; i < empty; i++) push(i % 2 === 0 ? 0xec : 0x11, 8);
  return Array.from({ length: room / 8 }, (_, i) =>
    bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0),
  );
}

/** Multiplication in GF(2^8) modulo x^8 + x^4 + x^3 + x^2 + 1. */
function times(a: number, b: number): number {
  let out = 0;
  for (let i = 7; i >= 0; i--) {
    out = (out << 1) ^ ((out >>> 7) * 0x11d);
    out ^= ((b >>> i) & 1) * a;
  }
  return out;
}

/** The Reed-Solomon words of one block. */
function correction(data: readonly number[], degree: number): number[] {
  const divisor: number[] = new Array<number>(degree).fill(0).with(-1, 1);
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++)
      divisor[j] = times(divisor[j]!, root) ^ (j + 1 < degree ? divisor[j + 1]! : 0);
    root = times(root, 2);
  }
  const rest = new Array<number>(degree).fill(0);
  for (const b of data) {
    const factor = b ^ rest.shift()!;
    rest.push(0);
    for (let i = 0; i < degree; i++) rest[i] = rest[i]! ^ times(divisor[i]!, factor);
  }
  return rest;
}

/** Data and correction, the blocks woven into each other so that a stain hurts every one a little. */
function woven(data: readonly number[], version: number): number[] {
  const [blocks, ecc, raw] = [BLOCKS[version - 1]!, ECC_WORDS[version - 1]!, rawWords(version)];
  const short = blocks - (raw % blocks);
  const length = Math.floor(raw / blocks) - ecc;
  let at = 0;
  const parts = Array.from({ length: blocks }, (_, i) => {
    const part = data.slice(at, (at += length + (i < short ? 0 : 1)));
    return { part, ecc: correction(part, ecc) };
  });
  const out: number[] = [];
  for (let i = 0; i <= length; i++)
    for (const p of parts) if (i < p.part.length) out.push(p.part[i]!);
  for (let i = 0; i < ecc; i++) for (const p of parts) out.push(p.ecc[i]!);
  return out;
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a code is on a camera: long runs, blocks, false finders, too dark or too light. */
function penalty(dark: readonly (readonly boolean[])[]): number {
  const size = dark.length;
  const lines = dark.flatMap((row, y) => [
    row.map((d) => (d ? "1" : "0")).join(""),
    row.map((_, x) => (dark[x]![y] ? "1" : "0")).join(""),
  ]);
  let sum = 0;
  for (const l of lines) {
    for (const run of l.match(/0{5,}|1{5,}/g) ?? []) sum += run.length - 2;
    for (let i = 0; i + 11 <= size; i++)
      if (/^(10111010000|00001011101)$/.test(l.slice(i, i + 11))) sum += 40;
  }
  for (let y = 0; y + 1 < size; y++)
    for (let x = 0; x + 1 < size; x++)
      if (
        dark[y]![x] === dark[y]![x + 1] &&
        dark[y]![x] === dark[y + 1]![x] &&
        dark[y]![x] === dark[y + 1]![x + 1]
      )
        sum += 3;
  const share = dark.flat().filter(Boolean).length / (size * size);
  return sum + Math.floor(Math.abs(share * 100 - 50) / 5) * 10;
}

/** Rows of dark and light squares, without the light border a reader needs around them. */
export function qrCode(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (4 + countBits(version) + bytes.length * 8 > dataWords(version) * 8)
    if (++version > LARGEST) throw new RangeError("too long for a QR code");
  const size = version * 4 + 17;
  const dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const draw = (x: number, y: number, on: boolean): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    dark[y]![x] = on;
    fixed[y]![x] = true;
  };

  for (let i = 0; i < size; i++) {
    draw(6, i, i % 2 === 0);
    draw(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const)
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        draw(cx + dx, cy + dy, ring !== 2 && ring !== 4);
      }
  if (version > 1) {
    const n = Math.floor(version / 7) + 2;
    const step = Math.ceil((size - 13) / (n * 2 - 2)) * 2;
    const at = [6, ...Array.from({ length: n - 1 }, (_, i) => size - 7 - (n - 2 - i) * step)];
    at.forEach((cx, i) => {
      at.forEach((cy, j) => {
        const finder = (i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0);
        if (finder) return;
        for (let dy = -2; dy <= 2; dy++)
          for (let dx = -2; dx <= 2; dx++)
            draw(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
  }
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let i = 0; i < 18; i++) {
      const on = ((bits >>> i) & 1) === 1;
      draw(size - 11 + (i % 3), Math.floor(i / 3), on);
      draw(Math.floor(i / 3), size - 11 + (i % 3), on);
    }
  }
  const format = (mask: number): void => {
    // level M is 00 in front of the number of the mask
    let rest = mask;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412;
    const on = (i: number): boolean => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) draw(8, i, on(i));
    draw(8, 7, on(6));
    draw(8, 8, on(7));
    draw(7, 8, on(8));
    for (let i = 9; i < 15; i++) draw(14 - i, 8, on(i));
    for (let i = 0; i < 8; i++) draw(size - 1 - i, 8, on(i));
    for (let i = 8; i < 15; i++) draw(8, size - 15 + i, on(i));
    draw(8, size - 8, true);
  };
  format(0);

  const code = woven(words(bytes, version), version);
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++)
      for (const x of [right, right - 1]) {
        const y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
        if (fixed[y]![x] || i >= code.length * 8) continue;
        dark[y]![x] = ((code[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
  }

  const flip = (mask: number): void => {
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        if (!fixed[y]![x] && MASKS[mask]!(x, y)) dark[y]![x] = !dark[y]![x];
  };
  let best = { mask: 0, cost: Infinity };
  for (let mask = 0; mask < MASKS.length; mask++) {
    flip(mask);
    format(mask);
    const cost = penalty(dark);
    if (cost < best.cost) best = { mask, cost };
    flip(mask);
  }
  flip(best.mask);
  format(best.mask);
  return dark;
}

/** The dark squares as one SVG path, with the light border of four squares: `0 0 size size`. */
export function qrPath(text: string): { size: number; path: string } {
  const dark = qrCode(text);
  const path = dark
    .flatMap((row, y) =>
      [
        ...row
          .map((d) => (d ? "1" : "0"))
          .join("")
          .matchAll(/1+/g),
      ].map(
        (run) =>
          `M${String(run.index + 4)} ${String(y + 4)}h${String(run[0].length)}v1h-${String(run[0].length)}z`,
      ),
    )
    .join("");
  return { size: dark.length + 8, path };
}
