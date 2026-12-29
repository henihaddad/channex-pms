import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { pictureTypeOf, saysPicture } from "./files.js";

const bytes = (...parts: Array<string | number[]>): Uint8Array =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.codePointAt(0)!) : p)),
  );
const rest = new Array<number>(16).fill(7);

describe("what a file from a conversation is (MSG-30)", () => {
  it("is known by its first bytes, whatever it is called", () => {
    expect(pictureTypeOf(bytes([0xff, 0xd8, 0xff, 0xe0], rest))).toBe("image/jpeg");
    expect(pictureTypeOf(bytes([0x89], "PNG\r\n", [0x1a], "\n", rest))).toBe("image/png");
    expect(pictureTypeOf(bytes("GIF89a", rest))).toBe("image/gif");
    expect(pictureTypeOf(bytes("RIFF", [1, 0, 0, 0], "WEBPVP8 ", rest))).toBe("image/webp");
  });

  it("a page, a drawing with a script and a document are no pictures", () => {
    for (const other of [
      "<!doctype html><script>alert(1)</script>",
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
      "%PDF-1.7 and some more",
      "RIFF1234WAVEfmt and more",
      "GIF",
      "",
    ])
      expect(pictureTypeOf(bytes(other))).toBeNull();
  });

  it("never takes text for a picture, and never breaks", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 40 }), (file) => {
        const type = pictureTypeOf(file);
        if (file[0] === 0x3c || file.length < 12) expect(type).toBeNull();
      }),
    );
  });

  it("the type it came with only decides how it is announced", () => {
    expect(saysPicture("image/jpeg")).toBe(true);
    expect(saysPicture("IMAGE/PNG")).toBe(true);
    for (const other of ["image/svg+xml", "image/heic", "application/pdf", "text/html", ""])
      expect(saysPicture(other)).toBe(false);
  });
});
