import { describe, expect, it } from "vitest";
import { messageParts, shortAddress } from "./message-parts";

const links = (s: string) =>
  messageParts(s)
    .filter((p) => p.href)
    .map((p) => p.href);

describe("web addresses in a message", () => {
  it("are found, without the punctuation of the sentence around them", () => {
    expect(links("Pay here: https://stay.example/pay/AbC_1-2.")).toEqual([
      "https://stay.example/pay/AbC_1-2",
    ]);
    expect(links("(map: https://maps.example/?q=38.7,-9.1), see you!")).toEqual([
      "https://maps.example/?q=38.7,-9.1",
    ]);
    expect(links("ادفع هنا https://stay.example/pay/x؟ شكراً")).toEqual([
      "https://stay.example/pay/x",
    ]);
    expect(links("https://a.example/Lisbon_(city) and http://b.example/")).toEqual([
      "https://a.example/Lisbon_(city)",
      "http://b.example/",
    ]);
  });

  it("are only http and https", () => {
    expect(links("javascript:alert(1) ftp://a.example mailto:a@b.example www.c.example")).toEqual(
      [],
    );
    expect(links("https:// nothing")).toEqual([]);
  });

  it("are shown without the key behind them, and cut where a line on a phone ends", () => {
    expect(
      shortAddress("https://www.stay.example/guest?token=CHvzn73OGhPY4bLGruZyAOjtdKGo_f94"),
    ).toBe("stay.example/guest");
    expect(shortAddress("https://maps.example/")).toBe("maps.example");
    const long = shortAddress(
      "https://stay.example/pay/qn7XJlE6ckj5m8UbIoC5Uxd6ojekCi9sbUYmW6eNFVc",
    );
    expect(long).toHaveLength(38);
    expect(long.endsWith("…")).toBe(true);
  });

  it("leave the message as it was", () => {
    for (const s of [
      "",
      "No address at all.",
      "https://a.example",
      "Two: https://a.example/x, https://b.example/y!\nBye",
      "https://a.example/(((",
      "https://a.example/)))...",
    ])
      expect(
        messageParts(s)
          .map((p) => p.text)
          .join(""),
      ).toBe(s);
  });
});
