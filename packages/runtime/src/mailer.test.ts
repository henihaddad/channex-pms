import { describe, expect, it, vi } from "vitest";
import type { Logger } from "pino";
import { isReservedAddress, memoryMailer, skipReserved } from "./mailer.js";

const log = { info: vi.fn(), error: vi.fn() } as unknown as Logger;

describe("mail to made-up people (spec 12 §12.3b)", () => {
  it("knows the addresses no mail server accepts", () => {
    for (const a of ["ana@example.com", "Ana <ana@guests.example>", "x@a.example.org", "o@b.test"])
      expect(isReservedAddress(a)).toBe(true);
    for (const a of [
      "ana@gmail.com",
      "sales@example-hotels.com",
      "x@testing.io",
      "y@myexample.net",
    ])
      expect(isReservedAddress(a)).toBe(false);
  });

  it("drops it without an error and still sends to real people", async () => {
    const { mailer, sent } = memoryMailer();
    const safe = skipReserved(mailer, log);
    const mail = { template: "guest_message", locale: "en", params: {} };
    await safe.send({ ...mail, to: "ana@example.com" });
    await safe.send({ ...mail, to: "ana@gmail.com" });
    expect(sent.map((m) => m.to)).toEqual(["ana@gmail.com"]);
  });
});
