/** How a calendar file is written (RFC 5545), whatever is in it. */

/** Text as a value: what would end it early does not (§3.3.11). */
export const icsText = (s: string): string =>
  s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");

/** An instant on the clock of the world: `20261231T110000Z`. */
export const icsInstant = (ms: number): string =>
  new Date(ms).toISOString().replace(/[-:]|\.\d+/g, "");

const octets = (ch: string): number => {
  const code = ch.codePointAt(0)!;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
};

/** No line is longer than 75 octets, and no character is cut in two (§3.1). */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  let size = 0;
  for (const ch of line) {
    const n = octets(ch);
    if (size + n > 75) {
      out.push(cur);
      cur = " ";
      size = 1;
    }
    cur += ch;
    size += n;
  }
  return [...out, cur].join("\r\n");
}

/** The lines as they are sent. */
export const icsFile = (lines: readonly string[]): string => lines.map(fold).join("\r\n") + "\r\n";
