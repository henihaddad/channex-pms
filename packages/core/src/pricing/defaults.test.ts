import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { Money } from "../shared/money.js";
import {
  DEFAULT_PRICING,
  MAX_MARKUP_BPS,
  channelComparison,
  channelKey,
  parseSignedPercentBps,
  breakEvenMarkup,
  guestPrice,
  parsePricingDefaults,
  usualCommissionBps,
  parsePercentBps,
} from "./defaults.js";

describe("a signed percentage", () => {
  it("keeps the sign the host typed", () => {
    expect(parseSignedPercentBps("−15%")).toBe(-1500);
    expect(parseSignedPercentBps("-7,5")).toBe(-750);
    expect(parseSignedPercentBps("+20")).toBe(2000);
    expect(parseSignedPercentBps("20 %")).toBe(2000);
    expect(parseSignedPercentBps("")).toBeNull();
    expect(parseSignedPercentBps("a lot")).toBeNull();
  });
});

describe("pricing defaults (spec 06 §6.6)", () => {
  it("reads what was stored and drops what makes no sense", () => {
    const d = parsePricingDefaults({
      markupBps: { airbnb: 1550, booking_com: 0, vrbo: -5, expedia: 1.5, nope: 100 },
      rounding: "five",
      discounts: { weeklyBps: 800, monthlyBps: 99_000, earlyBirdDays: 0, lastMinuteDays: 7 },
    });
    expect(d.markupBps).toEqual({ airbnb: 1550, booking_com: 0 });
    expect(d.rounding).toBe("five");
    expect(d.discounts.weeklyBps).toBe(800);
    expect(d.discounts.monthlyBps).toBeNull();
    expect(d.discounts.earlyBirdDays).toBe(DEFAULT_PRICING.discounts.earlyBirdDays);
    expect(d.discounts.lastMinuteDays).toBe(7);
  });

  it("treats nothing stored as the defaults", () => {
    expect(parsePricingDefaults(undefined)).toEqual(DEFAULT_PRICING);
    expect(parsePricingDefaults({ rounding: "weird" }).rounding).toBe("unit");
  });

  it("reads a typed percentage as basis points, without floats", () => {
    expect(parsePercentBps("+15.5%")).toBe(1550);
    expect(parsePercentBps("−8%")).toBe(800);
    expect(parsePercentBps("8,25 %")).toBe(825);
    expect(parsePercentBps("0")).toBe(0);
    expect(parsePercentBps("")).toBeNull();
    expect(parsePercentBps("ten")).toBeNull();
    expect(parsePercentBps("1.234")).toBeNull();
  });

  it("names the channel whatever the source calls it", () => {
    expect(channelKey("Booking.com")).toBe("booking_com");
    expect(channelKey("BookingCom")).toBe("booking_com");
    expect(channelKey("AirBNB")).toBe("airbnb");
    expect(channelKey("HomeAway")).toBe("vrbo");
    expect(channelKey("Hotels.com")).toBe("expedia");
    expect(channelKey(null)).toBe("direct");
    expect(channelKey("Offline")).toBe("direct");
    expect(channelKey("Agoda")).toBe("other");
  });

  it("does not take every name with a booking in it for Booking.com", () => {
    expect(channelKey("BookingButton")).toBe("other");
    expect(channelKey("Hopper via Booking.com")).toBe("booking_com");
    expect(channelKey("booking_engine")).toBe("direct");
    expect(channelKey("Owner")).toBe("direct");
    // a name without a single Latin letter is a channel all the same
    expect(channelKey("ضيف")).toBe("other");
  });

  it("knows what a channel usually keeps, by the day the booking was made", () => {
    expect(usualCommissionBps("Booking.com", "2026-12-01")).toBe(1500);
    expect(usualCommissionBps("airbnb", "2026-12-01")).toBe(1550);
    expect(usualCommissionBps("expedia", "2020-01-01")).toBe(1800);
    expect(usualCommissionBps("VRBO", "2026-10-28")).toBe(500);
    expect(usualCommissionBps("vrbo", "2026-10-29")).toBe(1200);
    // nobody takes any of a direct booking, and an unknown channel is not guessed at
    for (const c of ["direct", "agoda", "toString", null])
      expect(usualCommissionBps(c, "2026-12-01")).toBe(0);
  });

  it("adds the markup, exact to the smallest unit of the currency", () => {
    expect(guestPrice(Money.of(14_000, "EUR"), 1550).minor).toBe(16_170);
    expect(guestPrice(Money.of(14_050, "EUR"), 0).minor).toBe(14_050);
    // a zero-decimal currency has no cents to be exact to
    expect(guestPrice(Money.of(10_001, "JPY"), 1000).minor).toBe(11_001);
  });

  it("says what to add so that a channel's share leaves the whole price", () => {
    expect(breakEvenMarkup(0)).toBe(0);
    // 15 % of a price raised by 15 % is more than the raise: it takes 17.7 %
    expect(breakEvenMarkup(1500)).toBe(1770);
    expect(breakEvenMarkup(1550)).toBe(1840);
    expect(breakEvenMarkup(300)).toBe(310);
    expect(breakEvenMarkup(10_000)).toBeNull();
    expect(breakEvenMarkup(6000)).toBeNull();
  });

  it("never leaves the host less than their price, nor a tenth of a percent more than needed", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_00, max: 1_000_000 }),
        fc.integer({ min: 1, max: 4900 }),
        (minor, kept) => {
          const markup = breakEvenMarkup(kept)!;
          const left = (bps: number) => (minor * (10_000 + bps) * (10_000 - kept)) / 1e8;
          expect(left(markup)).toBeGreaterThanOrEqual(minor);
          expect(left(markup - 10)).toBeLessThan(minor);
        },
      ),
    );
  });

  it("never shows a guest less than the local price", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: MAX_MARKUP_BPS }),
        (minor, markup) => {
          const shown = guestPrice(Money.of(minor, "EUR"), markup).minor;
          expect(Number.isSafeInteger(shown)).toBe(true);
          expect(shown).toBeGreaterThanOrEqual(minor);
        },
      ),
    );
  });

  it("compares with what a live channel adds, Airbnb first", () => {
    const local = Money.of(11_000, "EUR");
    expect(channelComparison(local, { airbnb: 1000, booking_com: 1500 })).toEqual({
      channel: "airbnb",
      price: Money.of(12_100, "EUR"),
    });
    // not live on Airbnb: the dearest of the others
    expect(channelComparison(local, { booking_com: 1500, vrbo: 800 })?.channel).toBe("booking_com");
    // nothing is said of a channel that adds nothing
    expect(channelComparison(local, { airbnb: 0 })).toBeNull();
    expect(channelComparison(local, {})).toBeNull();
  });

  it("never compares with a channel price below the direct price", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: MAX_MARKUP_BPS }),
        (minor, markup) => {
          const c = channelComparison(Money.of(minor, "EUR"), { booking_com: markup });
          if (markup === 0) expect(c).toBeNull();
          else expect(c!.price.minor).toBeGreaterThanOrEqual(minor);
        },
      ),
    );
  });
});
