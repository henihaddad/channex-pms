import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { qrCode, qrPath } from "./qr.js";

const drawn = (text: string) =>
  qrCode(text)
    .map((row) => row.map(Number).join(""))
    .join("\n");

describe("a QR code", () => {
  // 76 codes of 1 to 213 bytes were read back with OpenCV on 2026-12-28; these are three of them
  it.each([
    ["https://app.otabridge.com/phone", 29, "757c3c55f9e5479e"],
    [
      "https://app.otabridge.com/clean/UEA_iIWE8xrfLjR9JjbPzv4TQaNCcOTzKxFQYH8PnFc",
      37,
      "0c23c5e4ec78272a",
    ],
    ["x".repeat(213), 57, "f8a692e420006d88"],
  ])("is the one a camera read: %s", (text, size, print) => {
    expect(qrCode(text)).toHaveLength(size);
    expect(createHash("sha256").update(drawn(text)).digest("hex").slice(0, 16)).toBe(print);
  });

  it("grows with the text, and says when there is no room for it", () => {
    expect(qrCode("a")).toHaveLength(21);
    expect(qrCode("a".repeat(14))).toHaveLength(21);
    expect(qrCode("a".repeat(15))).toHaveLength(25);
    expect(() => qrCode("a".repeat(214))).toThrow("too long");
  });

  it("is drawn with a light border, as one path", () => {
    const { size, path } = qrPath("a");
    expect(size).toBe(29);
    expect(path.startsWith("M4 4h7v1h-7z")).toBe(true);
    const squares = [...path.matchAll(/h(\d+)v1/g)].reduce((n, m) => n + Number(m[1]), 0);
    expect(squares).toBe(qrCode("a").flat().filter(Boolean).length);
  });
});
