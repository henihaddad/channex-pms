import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StayTerms } from "../booking-engine/stay-lines.js";
import { DEFAULT_PRICING } from "../pricing/defaults.js";
import { LocalDate } from "../shared/local-date.js";
import {
  agreeStayChange,
  priceStayChange,
  stayFixed,
  type StayChangeInput,
} from "./stay-change.js";

const start = LocalDate.parse("2026-10-04");
/** `n` nights from the `at`-th of the calendar on, each at this price. */
const nights = (n: number, price: number, at = 0): Record<string, number> =>
  Object.fromEntries(
    Array.from({ length: n }, (_, k) => [start.plusDays(at + k).toString(), price]),
  );
const calendar = (price: number) => new Map(Object.entries(nights(120, price, -20)));
const day = (n: number) => start.plusDays(n).toString();

const fee = (over: Partial<StayTerms["fees"][number]>): StayTerms["fees"][number] => ({
  id: "cleaning",
  kind: "cleaning",
  name: null,
  amountMinor: 4500,
  per: "stay",
  includedGuests: null,
  minNights: null,
  maxNights: null,
  ...over,
});
/** Sold on a €45 clean, €12 a night for the third guest, and €4 a night of city tax for 7 nights. */
const terms: NonNullable<StayChangeInput["terms"]> = {
  pets: 0,
  fees: [
    fee({}),
    fee({ id: "extra", kind: "extra_guest", amountMinor: 1200, per: "night", includedGuests: 2 }),
  ],
  waived: [],
  extras: [],
  taxes: { vatBps: 600, vatIncluded: true, cityTaxPerPersonNightMinor: 400, cityTaxMaxNights: 7 },
  discount: null,
};
const change = (over: Partial<StayChangeInput>): StayChangeInput => ({
  currency: "EUR",
  before: nights(4, 10_000),
  from: day(0),
  to: day(4),
  rates: calendar(15_000),
  today: day(-30),
  discounts: null,
  terms,
  party: { adults: 3, children: 0 },
  otherMinor: 0,
  ...over,
});

describe("priceStayChange (spec 08 §8.4)", () => {
  it("counts the fees and the city tax of the longer stay, not only its nights", () => {
    const p = priceStayChange(change({ to: day(6) }));
    expect(p.before).toEqual({
      nightsMinor: 40_000,
      feesMinor: 4500 + 4 * 1200,
      extrasMinor: 0,
      vatMinor: 0,
      cityTaxMinor: 4 * 3 * 400,
      otherMinor: 0,
      totalMinor: 40_000 + 9300 + 4800,
    });
    expect(p.after).toMatchObject({
      nightsMinor: 40_000 + 2 * 15_000,
      feesMinor: 4500 + 6 * 1200,
      cityTaxMinor: 6 * 3 * 400,
      totalMinor: 70_000 + 11_700 + 7200,
    });
    expect(p).toMatchObject({ kept: 4, added: 2, earned: null, outgrown: null, discount: null });
  });

  it("gives the nights added the discount the new length earns, and leaves the agreed ones", () => {
    const discounts = { ...DEFAULT_PRICING.discounts, weeklyBps: 1000, lastMinuteBps: 500 };
    const p = priceStayChange(change({ to: day(7), discounts }));
    expect(p.nightly[day(0)]).toBe(10_000);
    expect(p.nightly[day(6)]).toBe(13_500);
    expect(p.earned).toEqual({ kind: "weekly", bps: 1000 });
    expect(p.discount).toEqual({ kind: "weekly", bps: 1000, code: null, amountMinor: 3 * 1500 });
    // a guest in the house books no night last minute: the stay began before today
    expect(priceStayChange(change({ to: day(6), discounts, today: day(3) })).earned).toBeNull();
  });

  it("says when a shorter stay keeps a discount it would no longer earn", () => {
    const sold = change({
      before: nights(7, 9000),
      to: day(5),
      terms: {
        ...terms,
        discount: { kind: "weekly", bps: 1000, code: null, amountMinor: 7000 },
      },
    });
    const p = priceStayChange(sold);
    expect(p.after.nightsMinor).toBe(45_000);
    expect(p.outgrown).toEqual({ kind: "weekly", bps: 1000 });
    expect(p.discount).toEqual({ kind: "weekly", bps: 1000, code: null, amountMinor: 5000 });
    expect(priceStayChange({ ...sold, to: day(7) }).outgrown).toBeNull();
  });

  it("puts two different discounts of one stay in one line without a name", () => {
    const p = priceStayChange(
      change({
        to: day(7),
        discounts: { ...DEFAULT_PRICING.discounts, weeklyBps: 1000 },
        terms: {
          ...terms,
          discount: { kind: "code", bps: null, code: "HELLO", amountMinor: 2000 },
        },
      }),
    );
    expect(p.discount).toEqual({ kind: "code", bps: null, code: null, amountMinor: 2000 + 4500 });
  });

  it("names a night without a price and gives it the stay's average", () => {
    const p = priceStayChange(change({ to: day(5), rates: new Map() }));
    expect(p.unpriced).toEqual([day(4)]);
    expect(p.nightly[day(4)]).toBe(10_000);
  });

  it("knows nothing but the nights of a booking sold before terms were kept", () => {
    const p = priceStayChange(change({ to: day(5), terms: null, otherMinor: 2500 }));
    expect(p.before.totalMinor).toBe(42_500);
    expect(p.after.totalMinor).toBe(57_500);
  });

  it("prices every night once and never touches an agreed one (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 40 }),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: 40 }),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 100, max: 90_000 }),
        fc.integer({ min: 0, max: 5000 }),
        (a, n, b, m, price, weeklyBps) => {
          const p = priceStayChange(
            change({
              before: nights(n, price, a),
              from: day(b),
              to: day(b + m),
              discounts: { ...DEFAULT_PRICING.discounts, weeklyBps },
            }),
          );
          expect(Object.keys(p.nightly)).toHaveLength(m);
          expect(p.kept + p.added).toBe(m);
          for (const [date, minor] of Object.entries(p.nightly))
            if (date >= day(a) && date < day(a + n)) expect(minor).toBe(price);
          const { totalMinor, vatMinor, ...parts } = p.after;
          expect(vatMinor).toBe(0);
          expect(Object.values(parts).reduce((x, y) => x + y, 0)).toBe(totalMinor);
        },
      ),
    );
  });
});

describe("agreeStayChange", () => {
  it("keeps the whole price the same while a night is added: its city tax is inside", () => {
    const i = change({ to: day(5) });
    const { before } = priceStayChange(i);
    const p = agreeStayChange(i, before.totalMinor)!;
    expect(p.after.totalMinor).toBe(before.totalMinor);
    expect(p.after.nightsMinor).toBe(40_000 - 1200 - 1200);
    expect(p.discount).toBeNull();
  });

  it("is no deal below the fees and taxes", () => {
    const i = change({ to: day(6), otherMinor: 1000 });
    const { leastMinor } = priceStayChange(i);
    expect(leastMinor).toBe(4500 + 6 * 1200 + 7200 + 1000);
    expect(agreeStayChange(i, leastMinor - 1)).toBeNull();
    expect(agreeStayChange(i, leastMinor)?.after.nightsMinor).toBe(0);
  });

  it("meets any total it can, to the cent where VAT comes on top (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 2500 }),
        fc.boolean(),
        (m, extra, vatBps, vatIncluded) => {
          const i = change({
            to: day(m),
            terms: { ...terms, taxes: { ...terms.taxes, vatBps, vatIncluded } },
          });
          const total = priceStayChange(i).leastMinor + extra;
          const p = agreeStayChange(i, total)!;
          expect(Math.abs(p.after.totalMinor - total)).toBeLessThanOrEqual(vatIncluded ? 0 : 1);
          expect(Object.values(p.nightly).reduce((x, y) => x + y, 0)).toBe(p.after.nightsMinor);
        },
      ),
    );
  });
});

describe("stayFixed", () => {
  const stay = {
    direct: true,
    status: "new",
    state: "expected" as const,
    rooms: 1,
    mapped: true,
    from: "2026-10-04",
    newFrom: "2026-10-05",
  };
  it("lets a direct stay move", () => {
    expect(stayFixed(stay)).toBeNull();
  });
  it("leaves a channel's booking to the channel", () => {
    expect(stayFixed({ ...stay, direct: false })).toBe("channel");
  });
  it("lets a guest in the house extend, but not arrive on another day", () => {
    expect(stayFixed({ ...stay, state: "checked_in" })).toBe("arrived");
    expect(stayFixed({ ...stay, state: "checked_in", newFrom: "2026-10-04" })).toBeNull();
  });
  it("does not change a stay that is over or cancelled", () => {
    expect(stayFixed({ ...stay, state: "checked_out" })).toBe("over");
    expect(stayFixed({ ...stay, state: "no_show" })).toBe("over");
    expect(stayFixed({ ...stay, status: "cancelled" })).toBe("cancelled");
  });
});
