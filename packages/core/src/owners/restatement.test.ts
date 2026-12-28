import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { billedNights, corrections, type EarlierCorrection } from "./restatement.js";
import { computeStatement } from "./statement.js";
import { readLine } from "./statement-lines.js";
import type { AgreementTerms, StatementInput, StatementNight, StatementResult } from "./types.js";

const APRIL = { from: "2026-04-01", to: "2026-05-01" };
const terms = (over: Partial<AgreementTerms> = {}): AgreementTerms => ({
  id: "agr-1",
  version: 1,
  ownerId: "own-1",
  propertyId: "prop-1",
  unitIds: null,
  model: { kind: "commission_pct", rateBps: 2000 },
  commissionBasis: "net_of_ota_commission",
  deductibles: {},
  cleaningFees: { kind: "kept" },
  ownerStays: { kind: "free" },
  ownerStayAllowanceNights: null,
  payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
  vat: { onFee: false, rateBps: 0 },
  currency: "EUR",
  effectiveFrom: "2026-01-01",
  effectiveTo: null,
  ...over,
});
const night = (
  bookingId: string,
  date: string,
  over: Partial<StatementNight> = {},
): StatementNight => ({
  bookingId,
  roomKey: bookingId,
  date,
  unitId: "u1",
  amountMinor: 10_000,
  otaCommissionMinor: 1_500,
  otaCommissionKind: "actual",
  withheldTaxMinor: 0,
  cleaningFeeMinor: 0,
  channel: "booking_com",
  guestLabel: "Ana S.",
  arrivalDate: "2026-04-10",
  departureDate: "2026-04-12",
  ...over,
});
const statement = (segments: AgreementTerms[], nights: StatementNight[]): StatementResult => {
  const input: StatementInput = {
    period: APRIL,
    currency: "EUR",
    segments,
    nights,
    expenses: [],
    lateExpenses: [],
    ownerStays: [],
    adjustments: [],
    openingBalanceMinor: 0,
    holdBackReleasedMinor: 0,
    ownerStayNightsUsedBefore: 0,
  };
  return computeStatement(input);
};
const putRight = (
  sent: StatementResult,
  versions: AgreementTerms[],
  now: StatementNight[],
  corrected: EarlierCorrection[] = [],
) =>
  corrections({
    statements: [
      { id: "april", period: APRIL, segments: sent.segments, nights: billedNights(sent.lines) },
    ],
    versions,
    nightsNow: () => now,
    corrected,
    date: "2026-05-31",
    currency: "EUR",
  });
const sum = (xs: ReadonlyArray<{ amountMinor: number }>) =>
  xs.reduce((a, x) => a + x.amountMinor, 0);
const asCorrected = (cs: ReturnType<typeof putRight>): EarlierCorrection[] =>
  cs.map((c) => ({
    statementId: c.originStatementId!,
    bookingId: c.originBookingId!,
    amountMinor: c.amountMinor,
    description: c.description,
  }));

describe("what changed after a statement went out (STMT-4, OWN-2)", () => {
  const two = [night("b1", "2026-04-10"), night("b1", "2026-04-11")];

  it("takes back what the owner was paid for a cancelled stay, not its full price", () => {
    const sent = statement([terms()], [...two, night("b2", "2026-04-20")]);
    const [c, ...rest] = putRight(sent, [terms()], [night("b2", "2026-04-20")]);
    expect(rest).toEqual([]);
    // 200.00 of accommodation, 30.00 of it the channel's and 34.00 the manager's
    expect(c).toMatchObject({
      kind: "restatement",
      amountMinor: -(20_000 - 3_000 - 3_400),
      date: "2026-05-31",
      originStatementId: "april",
      originBookingId: "b1",
      detail: {
        why: "gone",
        period: "2026-04-01",
        from: "2026-04-10",
        nights: 2,
        accommodation: -20_000,
        channelFee: 3_000,
        managementFee: 3_400,
      },
    });
    expect(statement([terms()], [night("b2", "2026-04-20")]).totals.netDue).toBe(
      sent.totals.netDue + c!.amountMinor,
    );
  });

  it("the line on the next statement says which stay it was and what it is made of", () => {
    const sent = statement([terms()], two);
    const adjustments = putRight(sent, [terms()], []);
    const may = computeStatement({
      period: { from: "2026-05-01", to: "2026-06-01" },
      currency: "EUR",
      segments: [terms()],
      nights: [],
      expenses: [],
      lateExpenses: [],
      ownerStays: [],
      adjustments,
      openingBalanceMinor: 0,
      holdBackReleasedMinor: 0,
      ownerStayNightsUsedBefore: 0,
    });
    expect(may.totals.adjustments).toBe(-13_600);
    const line = may.lines[0]!;
    expect(line.description).toBe(
      "Ana S. · booking_com · cancelled or moved after the statement of 2026-04",
    );
    expect(line.basis.originStatementId).toBe("april");
    expect(readLine(line)).toMatchObject({
      is: "correction",
      why: "gone",
      guest: "Ana S.",
      period: "2026-04-01",
      nights: 2,
      parts: { accommodation: -20_000, channelFee: 3_000, managementFee: 3_400, before: 0 },
    });
    expect(may.totals.carriedForward).toBe(-13_600);
    expect(may.totals.payable).toBe(0);
  });

  it("gives back what was taken too much when nights were put right at their full price before", () => {
    const sent = statement([terms()], two);
    const [c] = putRight(
      sent,
      [terms()],
      [],
      ["2026-04-10", "2026-04-11"].map((d) => ({
        statementId: "april",
        bookingId: "b1",
        amountMinor: -10_000,
        description: `Cancelled after statement: night ${d} (statement 0abc12)`,
      })),
    );
    expect(c).toMatchObject({ amountMinor: 6_400, detail: { why: "gone", before: -20_000 } });
  });

  it("pays for a stay that came in late, and only for the days its agreement covers", () => {
    const versions = [
      terms({ effectiveTo: "2026-04-16" }),
      terms({ id: "agr-2", version: 2, effectiveFrom: "2026-04-16", commissionBasis: "gross" }),
    ];
    const sent = statement(versions, []);
    const late = ["2026-03-31", "2026-04-15", "2026-04-16"].map((d) => night("b9", d));
    const [c] = putRight(sent, versions, late);
    expect(c!.detail).toMatchObject({ why: "added", from: "2026-04-15", nights: 2 });
    expect(c!.amountMinor).toBe(statement(versions, late).totals.netDue);
  });

  it("follows a fee the channel reported later, but no guess about a night that has not changed", () => {
    const guess = night("b1", "2026-04-10", { otaCommissionKind: "estimate" });
    const sent = statement([terms()], [guess]);
    expect(putRight(sent, [terms()], [{ ...guess, otaCommissionMinor: 1_800 }])).toEqual([]);
    const [c] = putRight(
      sent,
      [terms()],
      [night("b1", "2026-04-10", { otaCommissionMinor: 1_800 })],
    );
    expect(c).toMatchObject({ amountMinor: -240, detail: { why: "fee", channelFee: -300 } });
  });

  it("leaves a guaranteed rent alone: the owner was promised it whatever happens", () => {
    const rent = terms({ model: { kind: "guaranteed_rent", amountMinor: 150_000 } });
    const sent = statement([rent], two);
    expect(sent.totals.netDue).toBe(150_000);
    expect(putRight(sent, [rent], [])).toEqual([]);
  });

  it("gives a stay back that stands again", () => {
    const sent = statement([terms()], two);
    const gone = putRight(sent, [terms()], []);
    const [c] = putRight(sent, [terms()], two, asCorrected(gone));
    expect(c).toMatchObject({ amountMinor: 13_600, detail: { why: "restored", nights: 0 } });
  });

  it("takes a stay back that came in late and was cancelled after all", () => {
    const sent = statement([terms()], []);
    const late = putRight(sent, [terms()], two);
    const [c] = putRight(sent, [terms()], [], asCorrected(late));
    expect(c).toMatchObject({ amountMinor: -13_600, detail: { why: "gone", before: 13_600 } });
    expect(c!.description).toMatch(/^Ana S\. · booking_com · cancelled or moved/);
  });
});

describe("corrections (property-based)", () => {
  const arbNights = fc
    .array(
      fc.record({
        stay: fc.integer({ min: 1, max: 6 }),
        day: fc.integer({ min: 1, max: 30 }),
        gross: fc.integer({ min: 0, max: 40_000 }),
        commission: fc.integer({ min: 0, max: 6_000 }),
        withheld: fc.integer({ min: 0, max: 2_000 }),
        cleaning: fc.integer({ min: 0, max: 5_000 }),
      }),
      { maxLength: 24 },
    )
    .map((rows) => {
      const seen = new Set<string>();
      return rows.flatMap((r) => {
        const id = `b${String(r.stay)}`;
        const date = `2026-04-${String(r.day).padStart(2, "0")}`;
        if (seen.has(`${id}:${date}`)) return [];
        seen.add(`${id}:${date}`);
        return [
          night(id, date, {
            amountMinor: r.gross,
            otaCommissionMinor: r.commission,
            withheldTaxMinor: r.withheld,
            cleaningFeeMinor: r.cleaning,
          }),
        ];
      });
    });
  const arbVersions = fc
    .record({
      model: fc.constantFrom<AgreementTerms["model"]>(
        { kind: "commission_pct", rateBps: 1_850 },
        { kind: "fixed_fee", amountMinor: 25_000 },
        { kind: "guaranteed_rent", amountMinor: 90_000 },
        {
          kind: "tiered",
          tiers: [
            { uptoMinor: 100_000, rateBps: 2_500 },
            { uptoMinor: null, rateBps: 1_500 },
          ],
        },
      ),
      basis: fc.constantFrom<AgreementTerms["commissionBasis"]>(
        "gross",
        "net_of_ota_commission",
        "net_of_tax",
      ),
      cleaning: fc.constantFrom<AgreementTerms["cleaningFees"]>(
        { kind: "kept" },
        { kind: "passed" },
        { kind: "split", ownerBps: 4_000 },
      ),
      vat: fc.boolean(),
      split: fc.boolean(),
    })
    .map((x) => {
      const v1 = terms({
        model: x.model,
        commissionBasis: x.basis,
        cleaningFees: x.cleaning,
        vat: { onFee: x.vat, rateBps: 2_300 },
      });
      if (!x.split) return [v1];
      return [
        { ...v1, effectiveTo: "2026-04-16" },
        terms({ id: "agr-2", version: 2, effectiveFrom: "2026-04-16" }),
      ];
    });

  it("brings the owner to what the statement would say today, and does so once", () => {
    fc.assert(
      fc.property(arbVersions, arbNights, arbNights, (versions, before, after) => {
        const sent = statement(versions, before);
        const cs = putRight(sent, versions, after);
        const today = statement(versions, after).totals.netDue;
        // a percentage is rounded for every stay by itself, on the fee and on its VAT
        const cents =
          2 * versions.length * (new Set([...before, ...after].map((n) => n.bookingId)).size + 1);
        expect(Math.abs(sent.totals.netDue + sum(cs) - today)).toBeLessThanOrEqual(cents);
        for (const c of cs) {
          const d = c.detail!;
          const parts = [
            "accommodation",
            "channelFee",
            "withheld",
            "cleaning",
            "managementFee",
            "feeVat",
          ];
          expect(parts.reduce((a, k) => a + Number(d[k]), 0)).toBe(c.amountMinor);
        }
        expect(putRight(sent, versions, after, asCorrected(cs))).toEqual([]);
      }),
      { numRuns: 400 },
    );
  });

  it("two rounds of changes come to the same as one", () => {
    fc.assert(
      fc.property(arbVersions, arbNights, arbNights, arbNights, (versions, a, b, c) => {
        const sent = statement(versions, a);
        const first = putRight(sent, versions, b);
        const second = putRight(sent, versions, c, asCorrected(first));
        expect(sum(first) + sum(second)).toBe(sum(putRight(sent, versions, c)));
      }),
      { numRuns: 400 },
    );
  });
});
