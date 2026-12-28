/**
 * A zip archive without compression: enough for an Excel file, which is a zip of small XML files,
 * and the same bytes for the same content on every machine.
 */
export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c >>> 0;
});

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

/** Little-endian fields, as [size in bytes, value] pairs. */
function record(fields: ReadonlyArray<readonly [2 | 4, number]>): Uint8Array {
  const bytes = new Uint8Array(fields.reduce((a, [size]) => a + size, 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return bytes;
}

const VERSION = 20;
/** Names are UTF-8. */
const FLAGS = 0x0800;
/** The first day the format can write, 1 January 1980: the file says nothing about when it was made. */
const DATE = 0x0021;

export function zip(entries: readonly ZipEntry[]): Uint8Array {
  const text = new TextEncoder();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  const add = (to: Uint8Array[], bytes: Uint8Array): void => {
    to.push(bytes);
    if (to === parts) offset += bytes.length;
  };
  for (const { name, data } of entries) {
    const path = text.encode(name);
    const start = offset;
    const about = [
      [2, VERSION],
      [2, FLAGS],
      [2, 0], // stored
      [2, 0], // time
      [2, DATE],
      [4, crc32(data)],
      [4, data.length],
      [4, data.length],
      [2, path.length],
      [2, 0],
    ] as const;
    add(parts, record([[4, 0x04034b50], ...about]));
    add(parts, path);
    add(parts, data);
    add(
      directory,
      record([[4, 0x02014b50], [2, VERSION], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, start]]),
    );
    add(directory, path);
  }
  const size = directory.reduce((a, b) => a + b.length, 0);
  const end = record([
    [4, 0x06054b50],
    [2, 0],
    [2, 0],
    [2, entries.length],
    [2, entries.length],
    [4, size],
    [4, offset],
    [2, 0],
  ]);
  const all = [...parts, ...directory, end];
  const file = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const bytes of all) {
    file.set(bytes, at);
    at += bytes.length;
  }
  return file;
}
