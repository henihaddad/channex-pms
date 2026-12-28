import { describe, expect, it } from "vitest";
import { receiptResponse, receiptType } from "./receipts";

const bytes = (text: string) => Uint8Array.from([...text].map((c) => c.charCodeAt(0)));

describe("receipts of expenses", () => {
  it("knows a photo and a PDF by how they begin, whatever they are called", () => {
    expect(receiptType(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(receiptType(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d))).toBe("image/png");
    expect(receiptType(bytes("RIFF1234WEBPVP8 "))).toBe("image/webp");
    expect(receiptType(bytes("%PDF-1.7"))).toBe("application/pdf");
    for (const no of [
      "",
      "<html><script>",
      "<svg xmlns=",
      "RIFF1234WAVE",
      "PK\u0003\u0004",
      " %PDF-1.7",
    ])
      expect(receiptType(bytes(no)), no).toBeNull();
  });

  it("is shown as what it is, under the name it had", async () => {
    const res = receiptResponse({
      name: 'Reçu "café".pdf',
      type: "application/pdf",
      bytes: bytes("%PDF-1.7"),
    });
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe(
      "inline; filename*=UTF-8''Re%C3%A7u%20%22caf%C3%A9%22.pdf",
    );
    expect(await res.text()).toBe("%PDF-1.7");
    expect(() => receiptResponse(null)).toThrow();
  });
});
