import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { Money } from "../shared/money.js";
import {
  MAX_FEE_BPS,
  beforeMarkup,
  channelSplit,
  markupDue,
  markupStanding,
  markupUnconfirmed,
  markupToKeep,
  markupWaiting,
  markupsOnChannels,
  measuredFee,
} from "./channel-prices.js";
import { guestPrice } from "./defaults.js";

const eur = (minor: number) => Money.of(minor, "EUR");

describe("prices on each channel (spec 06 §6.6a)", () => {
  it("adds more than the fee, because the fee is taken from the raised price", () => {
    expect(markupToKeep(1550)).toBe(1835); // 15.5 % kept needs +18.35 %
    expect(markupToKeep(1500)).toBe(1765);
    expect(markupToKeep(300)).toBe(310);
    expect(markupToKeep(0)).toBe(0);
    expect(markupToKeep(5000)).toBe(10_000);
    // nonsense never becomes a price
    expect(markupToKeep(-5)).toBe(0);
    expect(markupToKeep(9_000)).toBe(10_000);
  });

  it("shows who gets what of a night", () => {
    const s = channelSplit(eur(14_000), 1835, 1550);
    expect(s.guestPays.minor).toBe(16_569);
    expect(s.channelKeeps.minor).toBe(2_568);
    expect(s.hostKeeps.minor).toBe(14_001);
    // nothing added: the host pays the channel
    expect(channelSplit(eur(14_000), 0, 1550).hostKeeps.minor).toBe(11_830);
    // the design's own mistake: adding the fee itself leaves the host short
    expect(channelSplit(eur(14_000), 1550, 1550).hostKeeps.minor).toBeLessThan(14_000);
  });

  it("the suggested markup keeps the host's price, to the cent, and hardly more", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 5_000_000 }),
        fc.integer({ min: 0, max: MAX_FEE_BPS }),
        (minor, fee) => {
          const s = channelSplit(eur(minor), markupToKeep(fee), fee);
          expect(s.hostKeeps.minor).toBeGreaterThanOrEqual(minor - 1);
          // one hundredth of a percent of rounding, plus the cent
          expect(s.hostKeeps.minor).toBeLessThanOrEqual(minor + Math.ceil(minor / 10_000) + 1);
          expect(s.guestPays.minor).toBe(s.channelKeeps.minor + s.hostKeeps.minor);
        },
      ),
    );
  });

  it("reads the host's own price back out of a raised one", () => {
    expect(beforeMarkup(eur(11_835), 1835).minor).toBe(10_000);
    expect(beforeMarkup(eur(9_900), 0).minor).toBe(9_900);
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        (minor, bps) => {
          const again = guestPrice(beforeMarkup(eur(minor), bps), bps);
          expect(Math.abs(again.minor - minor)).toBeLessThanOrEqual(1);
        },
      ),
    );
  });

  it("measures a fee on what the guest paid, whichever total the channel saves", () => {
    expect(measuredFee({ totalMinor: 100_000, commissionMinor: 15_000, net: false })).toBe(1500);
    // a payout of 845 after a fee of 155 is a price of 1,000
    expect(measuredFee({ totalMinor: 84_500, commissionMinor: 15_500, net: true })).toBe(1550);
    expect(measuredFee({ totalMinor: 100_000, commissionMinor: 0, net: false })).toBeNull();
    expect(measuredFee({ totalMinor: 0, commissionMinor: 500, net: false })).toBeNull();
    expect(measuredFee({ totalMinor: 1_000, commissionMinor: 900, net: false })).toBeNull();
  });

  it("has nothing to send where nothing was sent and nothing is wanted", () => {
    expect(markupWaiting({ wantedBps: 0, sentBps: null })).toBe(false);
    expect(markupWaiting({ wantedBps: 1835, sentBps: null })).toBe(true);
    expect(markupWaiting({ wantedBps: 1835, sentBps: 1835 })).toBe(false);
    expect(markupWaiting({ wantedBps: 0, sentBps: 1835 })).toBe(true);
    expect(markupWaiting({ wantedBps: 0, sentBps: 0 })).toBe(false);
  });

  it("reads what the channels have now from what was sent to them", () => {
    expect(markupsOnChannels({ AirBNB: 1835, BookingCom: null, Agoda: 900 })).toEqual({
      airbnb: 1835,
    });
    expect(markupsOnChannels(null)).toEqual({});
  });

  it("does not repeat what a channel refused, but tries another value and an outage again", () => {
    const at = "2026-10-01T09:00:00Z";
    const refused = { kind: "refused" as const, message: "no", wantedBps: 1835, at };
    expect(markupDue({ wantedBps: 1835, sentBps: 0 }, refused)).toBe(false);
    expect(markupDue({ wantedBps: 1000, sentBps: 0 }, refused)).toBe(true);
    expect(markupDue({ wantedBps: 1835, sentBps: 0 }, { ...refused, kind: "unreachable" })).toBe(
      true,
    );
    expect(markupDue({ wantedBps: 1835, sentBps: 1835 }, null)).toBe(false);
  });

  it("never sends a number saved before prices were sent from here", () => {
    expect(markupDue({ wantedBps: 1835, sentBps: null }, null)).toBe(false);
    expect(markupUnconfirmed({ wantedBps: 1835, sentBps: null })).toBe(true);
    expect(markupUnconfirmed({ wantedBps: 0, sentBps: null })).toBe(false);
    expect(markupUnconfirmed({ wantedBps: 1835, sentBps: 0 })).toBe(false);
  });

  it("says where a markup stands, and is only ever 'on its way' when the job would send it", () => {
    const at = "2026-10-01T09:00:00Z";
    const refused = { kind: "refused" as const, message: "no", wantedBps: 1835, at };
    const s = (wantedBps: number, sentBps: number | null) => ({ wantedBps, sentBps });
    expect(markupStanding(s(0, null), null, true)).toBe("none");
    expect(markupStanding(s(0, 0), null, true)).toBe("none");
    expect(markupStanding(s(1835, 1835), null, false)).toBe("on");
    expect(markupStanding(s(1835, 0), null, true)).toBe("sending");
    expect(markupStanding(s(0, 1835), null, true)).toBe("sending");
    expect(markupStanding(s(1835, 0), refused, true)).toBe("refused");
    expect(markupStanding(s(1000, 0), refused, true)).toBe("sending");
    expect(markupStanding(s(1835, null), null, true)).toBe("unconfirmed");
    expect(markupStanding(s(1835, null), null, false)).toBe("waits");
    const bps = fc.integer({ min: 0, max: 10_000 });
    fc.assert(
      fc.property(bps, fc.option(bps), fc.boolean(), fc.boolean(), (w, sent, told, sells) => {
        const problem = told ? { ...refused, wantedBps: w } : null;
        const due = sells && markupDue(s(w, sent), problem);
        expect(markupStanding(s(w, sent), problem, sells) === "sending").toBe(due);
      }),
    );
  });
});
