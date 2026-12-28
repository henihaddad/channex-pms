import { describe, expect, it } from "vitest";
import { GUEST_ORDERS, GUEST_PILLS } from "@pms/db";
import { guestAddress, guestHref, GUESTS_SHOWN, guestWords } from "./guest-address";

const read = (href: string) => Object.fromEntries(new URL(href, "http://x").searchParams);

describe("the address of the guest list (spec 08 §8.12)", () => {
  it("starts with everybody, whoever booked last first", () => {
    const start = { pill: "all", order: "latest", limit: GUESTS_SHOWN };
    expect(guestAddress({})).toEqual(start);
    expect(guestHref(guestAddress({}))).toBe("/reservations/guests");
    // an address is typed and kept: what it says wrong is what the page starts with
    for (const said of [
      { pill: "vip", order: "name", limit: "lots", q: "  " },
      { pill: "", order: "", limit: "-5", q: "" },
      { limit: "3" },
    ])
      expect(guestAddress(said)).toEqual(start);
  });

  it("says the same when it is read back", () => {
    for (const pill of GUEST_PILLS)
      for (const order of GUEST_ORDERS)
        for (const q of [undefined, "Müller & Söhne", "+351 911", "50%"]) {
          const at = guestAddress({ pill, order, q });
          expect(guestAddress(read(guestHref(at)))).toEqual(at);
        }
  });

  it("changes one thing at a time and begins again at the top", () => {
    const at = guestAddress({ pill: "returning", q: "ana", limit: "150" });
    expect(at.limit).toBe(150);
    expect(guestHref(at, { order: "nights" })).toBe(
      "/reservations/guests?pill=returning&order=nights&q=ana",
    );
    expect(guestHref(at, { pill: "all" })).toBe("/reservations/guests?q=ana");
    expect(guestHref(at, { limit: 200 })).toBe(
      "/reservations/guests?pill=returning&q=ana&limit=200",
    );
    // the file takes the same words as the page
    expect(guestWords(at)).toBe("pill=returning&q=ana&limit=150");
  });

  it("shows no more than a browser can draw", () => {
    expect(guestAddress({ limit: "999999" }).limit).toBe(2000);
    expect(guestAddress({ q: "x".repeat(500) }).q).toHaveLength(100);
  });
});
