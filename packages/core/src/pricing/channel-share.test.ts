import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Money } from "../shared/money.js";
import { keptShare, leftAfter, type ChannelSales } from "./channel-share.js";
import { breakEvenMarkup, guestPrice } from "./defaults.js";

const sales = (
  propertyId: string,
  bookings: number,
  paidMinor: number,
  keptMinor: number,
  channel: ChannelSales["channel"] = "booking_com",
): ChannelSales => ({ propertyId, channel, bookings, paidMinor, keptMinor });

describe("what a channel keeps (spec 06 §6.6)", () => {
  it("is read from the property's own bookings once it has a few", () => {
    const all = [sales("loft", 4, 40_000, 6_000), sales("studio", 90, 900_000, 162_000)];
    expect(keptShare(all, "loft", "booking_com")).toEqual({ bps: 1500, from: "here" });
  });

  it("is the average of all places while this one has too few bookings", () => {
    const all = [
      sales("loft", 1, 10_000, 5_000),
      // yen and euros: only the shares can be averaged
      sales("tokyo", 3, 9_000_000, 1_350_000),
      sales("studio", 6, 60_000, 10_800),
    ];
    expect(keptShare(all, "loft", "booking_com")).toEqual({ bps: 2030, from: "everywhere" });
    expect(keptShare(all, "new", "booking_com")).toEqual({ bps: 2030, from: "everywhere" });
  });

  it("says nothing without evidence", () => {
    expect(keptShare([], "loft", "airbnb")).toBeNull();
    expect(keptShare([sales("loft", 2, 10_000, 300, "airbnb")], "loft", "airbnb")).toBeNull();
    expect(keptShare([sales("loft", 9, 90_000, 9_000)], "loft", "airbnb")).toBeNull();
  });

  it("leaves at least the calendar's price after the markup that covers it", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 5_000_000 }),
        fc.integer({ min: 0, max: 4_500 }),
        (rate, kept) => {
          const markup = breakEvenMarkup(kept);
          expect(markup).not.toBeNull();
          const night = Money.of(rate, "EUR");
          const left = leftAfter(guestPrice(night, markup!), kept);
          // within the cent that rounding the guest's price can cost
          expect(left.minor).toBeGreaterThanOrEqual(rate - 1);
          expect(left.minor).toBeLessThanOrEqual(Math.ceil(rate * 1.0011) + 1);
        },
      ),
    );
  });
});
