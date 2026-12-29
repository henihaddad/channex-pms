import { describe, expect, it } from "vitest";
import { FakeClock } from "@pms/core";
import type { WhomToAsk } from "@pms/db";
import { justCame, whyQuiet, type Asking } from "./asking.js";

const guest = (more: Partial<WhomToAsk> = {}): WhomToAsk => ({
  otaName: "Booking.com",
  agreed: true,
  address: false,
  virtualCard: false,
  unclear: false,
  stopped: false,
  cameAt: "2026-07-01T09:00:00Z",
  undelivered: false,
  ...more,
});
const LINK: Asking = { by: "link", words: null, byItself: true };

describe("why a guest is not written to about money by itself (PAY-12)", () => {
  it("says the one thing that has to change first", () => {
    const why = (more: Partial<WhomToAsk>, asking = LINK) => whyQuiet(guest(more), asking);
    expect(why({})).toBeNull();
    // what nobody here can change comes before what somebody can
    const everything = { otaName: "Airbnb", virtualCard: true, agreed: false, stopped: true };
    const off = { ...LINK, by: null, byItself: false };
    expect(why(everything, off)).toBe("airbnb");
    expect(why({ ...everything, otaName: "Expedia" }, off)).toBe("virtual_card");
    expect(why({ agreed: false, stopped: true }, off)).toBe("no_way");
    expect(why({ agreed: false, stopped: true }, { ...LINK, byItself: false })).toBe("off");
    expect(why({ agreed: false, stopped: true })).toBe("stopped");
    expect(why({ agreed: false, unclear: true })).toBe("unclear");
    expect(why({ agreed: false })).toBe("not_asked");
    // somebody has said that they pay here
    expect(why({ unclear: true })).toBeNull();
  });

  it("needs an address only where the channel has no conversations", () => {
    for (const otaName of ["direct", "Vrbo", "Agoda", null]) {
      expect(whyQuiet(guest({ otaName }), LINK), String(otaName)).toBe("no_address");
      expect(whyQuiet(guest({ otaName, address: true }), LINK)).toBeNull();
    }
    for (const otaName of ["Booking.com", "Expedia"])
      expect(whyQuiet(guest({ otaName }), LINK), otaName).toBeNull();
  });
});

it("leaves the first quarter of an hour to the channel", () => {
  const clock = new FakeClock("2026-07-01T09:14:00Z");
  expect(justCame({ clock }, guest())).toBe(true);
  // whoever books here has just been told what they pay
  expect(justCame({ clock }, guest({ otaName: "direct" }))).toBe(false);
  clock.advance({ minutes: 1 });
  expect(justCame({ clock }, guest())).toBe(false);
});
