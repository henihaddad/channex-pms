import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  followLines,
  readTerms,
  standardLine,
  chargeLines,
  type PostedLine,
  type StayLine,
} from "./stay-lines.js";
import { stayCharges, type StayFee } from "./stay-price.js";

const line = (key: string, amountMinor: number, description = key): StayLine => ({
  key,
  kind: "extra",
  description,
  amountMinor,
});

const DAY = "2026-07-10";

/** What the folio reads after the changes are written. */
function write(
  posted: readonly PostedLine[],
  c: ReturnType<typeof followLines>,
  invoice = false,
): PostedLine[] {
  let n = posted.length;
  const kept = posted
    .filter((p) => !c.remove.includes(p.id))
    .map((p) => {
      const u = c.update.find((x) => x.id === p.id);
      return u ? { ...p, amountMinor: u.amountMinor, description: u.description } : p;
    });
  const added = c.add.map((a) => ({
    id: `n${String(n++)}-${a.key}`,
    ...a,
    date: DAY,
    invoiced: false,
  }));
  return [...kept, ...added].map((p) => (invoice ? { ...p, invoiced: true } : p));
}

describe("a booking's charges on its folio (BE-14)", () => {
  it("makes one line per charge, with a key that outlives a change of dates", () => {
    const fees: StayFee[] = [
      {
        id: "c",
        kind: "cleaning",
        name: null,
        amountMinor: 6_000,
        per: "stay",
        includedGuests: null,
        minNights: null,
        maxNights: null,
      },
    ];
    const extras = [
      {
        key: "k1",
        extra: { id: "b", name: "Breakfast", priceMinor: 800, per: "night" as const },
        quantity: 1,
      },
    ];
    const charges = (nights: number) =>
      stayCharges({
        currency: "EUR",
        nightsMinor: nights * 10_000,
        nights,
        party: { adults: 2, children: 0, pets: 0 },
        fees,
        extras,
        taxes: { vatBps: 1_000, cityTaxPerPersonNightMinor: 200, cityTaxMaxNights: null },
      });
    const before = chargeLines(charges(2), extras);
    expect(before).toEqual([
      { key: "fee:c", kind: "cleaning_fee", description: "Cleaning fee", amountMinor: 6_000 },
      { key: "extra:k1", kind: "extra", description: "Breakfast", amountMinor: 1_600 },
      { key: "vat", kind: "tax", description: "VAT", amountMinor: 2_760 },
      { key: "city_tax", kind: "tourist_tax", description: "City tax", amountMinor: 800 },
    ]);
    const posted = before.map((l) => ({ id: l.key, ...l, date: DAY, invoiced: false }));
    const c = followLines(chargeLines(charges(3), extras), posted, DAY);
    expect(c.add).toEqual([]);
    expect(c.remove).toEqual([]);
    // the cleaning stays as it is; breakfast, VAT and the city tax follow the third night
    expect(c.update.map((u) => [u.id, u.amountMinor])).toEqual([
      ["extra:k1", 2_400],
      ["vat", 3_840],
      ["city_tax", 1_200],
    ]);
    // the same stay a week later: every charge moves to the new arrival
    expect(followLines(before, posted, "2026-07-17").update).toHaveLength(4);
  });

  it("never touches an invoiced line: the difference goes beside it", () => {
    const posted = [
      { id: "1", key: "vat", description: "VAT", amountMinor: 500, date: DAY, invoiced: true },
    ];
    const more = followLines([line("vat", 700, "VAT")], posted, DAY);
    expect(more).toEqual({ add: [line("vat#2", 200, "VAT")], update: [], remove: [] });
    // the stay is cancelled: what was invoiced is given back
    const gone = followLines([], posted, DAY);
    expect(gone.add).toEqual([
      { key: "vat#2", kind: "adjustment", description: "VAT", amountMinor: -500 },
    ]);
  });

  it("always ends at what the stay owes, whatever was posted or invoiced before", () => {
    const keys = ["fee:a", "fee:b", "vat", "city_tax"];
    const step = fc.record({
      wanted: fc.uniqueArray(
        fc.record({ key: fc.constantFrom(...keys), amount: fc.integer({ min: 1, max: 9_999 }) }),
        { selector: (x) => x.key },
      ),
      invoice: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 6 }), (steps) => {
        let posted: PostedLine[] = [];
        for (const s of steps) {
          const wanted = s.wanted.map((w) => line(w.key, w.amount));
          const invoicedBefore = posted.filter((p) => p.invoiced);
          const c = followLines(wanted, posted, DAY);
          for (const id of [...c.remove, ...c.update.map((u) => u.id)])
            expect(invoicedBefore.some((p) => p.id === id)).toBe(false);
          posted = write(posted, c, s.invoice);
          // every posting key is unique, as the database demands
          expect(new Set(posted.map((p) => p.key)).size).toBe(posted.length);
          for (const k of keys)
            expect(
              posted
                .filter((p) => p.key === k || p.key.startsWith(`${k}#`))
                .reduce((n, p) => n + p.amountMinor, 0),
            ).toBe(wanted.find((w) => w.key === k)?.amountMinor ?? 0);
          // and writing it again changes nothing
          expect(followLines(wanted, posted, DAY)).toEqual({ add: [], update: [], remove: [] });
        }
      }),
    );
  });

  it("reads terms with missing parts as none of that thing", () => {
    expect(readTerms({})).toEqual({
      pets: 0,
      fees: [],
      waived: [],
      extras: [],
      taxes: {
        vatBps: 0,
        vatIncluded: false,
        cityTaxPerPersonNightMinor: 0,
        cityTaxMaxNights: null,
      },
      discount: null,
      rules: [],
      cancellation: null,
      askGuest: true,
    });
  });

  it("keeps what cancelling costs, in whatever shape it was written down", () => {
    expect(readTerms({ cancellation: { type: "first_night" } }).cancellation).toEqual({
      type: "first_night",
    });
    expect(readTerms({ cancellation: { type: "flexible" } }).cancellation).toEqual({
      type: "flexible",
      freeUntilDaysBefore: 3,
      lateFeePercent: 100,
    });
  });
});

describe("the words on a line", () => {
  it("knows the product's own from somebody's", () => {
    expect(standardLine("cleaning_fee", "Cleaning fee")).toBe(1);
    expect(standardLine("pet_fee", "Pet fee × 2")).toBe(2);
    expect(standardLine("cleaning_fee", "Extra clean after the party")).toBeNull();
    expect(standardLine("extra", "Breakfast")).toBeNull();
    expect(standardLine("tourist_tax", "Tourist tax")).toBe(1);
  });
});
