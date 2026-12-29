import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { isJpeg, photoTaken } from "./clean-photos.js";

const NOW = Date.parse("2026-10-04T12:00:00Z");
const bytes = (...b: number[]) => Uint8Array.from(b);

describe("photos of a clean (OPS-8)", () => {
  it("are what they begin like, not what they are called", () => {
    expect(isJpeg(bytes(0xff, 0xd8, 0xff, 0xe0, 0))).toBe(true);
    const others = [
      ...[bytes(), bytes(0xff), bytes(0xff, 0xd8), bytes(0x89, 0x50, 0x4e, 0x47)],
      new TextEncoder().encode("<svg onload='x()'></svg>"),
    ];
    expect(others.some(isJpeg)).toBe(false);
  });

  it("were taken when the phone says, unless that cannot be true", () => {
    expect(photoTaken("2026-10-04T09:12:33.000Z", NOW)).toBe("2026-10-04T09:12:33.000Z");
    // one from last week for this week's clean: whoever looks at it sees that
    expect(photoTaken("2026-09-27T09:00:00+02:00", NOW)).toBe("2026-09-27T07:00:00.000Z");
    for (const said of ["2026-10-04T12:00:01Z", "1970-01-01T00:00:00Z", "yesterday", ""])
      expect(photoTaken(said, NOW)).toBe("2026-10-04T12:00:00.000Z");
  });

  it("are never from the future, whatever the clock of the phone says", () => {
    fc.assert(
      fc.property(fc.date({ noInvalidDate: true }), (d) => {
        const taken = Date.parse(photoTaken(d.toISOString(), NOW));
        expect(taken).toBeLessThanOrEqual(NOW);
        expect(taken === NOW || taken === d.getTime()).toBe(true);
      }),
    );
  });
});
