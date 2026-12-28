import { describe, expect, it } from "vitest";
import {
  byCharacter,
  computeStatement,
  type AgreementTerms,
  type StatementInput,
  type StatementNight,
} from "@pms/core";
import { paperFormat, paperLanguage, statementDocument } from "./statement-document.js";
import { periodName, statementPaper, type PaperSource } from "./statement-paper.js";

/** What everybody reads of a statement: the owner on the page and on paper, the team in the console. */

const agreement = (over: Partial<AgreementTerms> = {}): AgreementTerms => ({
  id: "agr-1",
  version: 1,
  ownerId: "own-1",
  propertyId: "prop-1",
  unitIds: null,
  model: { kind: "commission_pct", rateBps: 2000 },
  commissionBasis: "net_of_ota_commission",
  deductibles: { maintenance: { kind: "marked_up", markupBps: 1000 } },
  cleaningFees: { kind: "passed" },
  ownerStays: { kind: "rate", nightlyMinor: 3000 },
  ownerStayAllowanceNights: 1,
  payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
  vat: { onFee: true, rateBps: 2300 },
  currency: "EUR",
  effectiveFrom: "2026-01-01",
  effectiveTo: null,
  ...over,
});
const stay = (
  bookingId: string,
  from: string,
  nights: number,
  over: Partial<StatementNight> = {},
): StatementNight[] => {
  const at = (n: number) => new Date(Date.parse(from) + n * 86_400_000).toISOString().slice(0, 10);
  return Array.from({ length: nights }, (_, i) => ({
    bookingId,
    roomKey: bookingId,
    date: at(i),
    unitId: null,
    amountMinor: 10_000,
    otaCommissionMinor: 1_500,
    otaCommissionKind: "actual" as const,
    withheldTaxMinor: 0,
    // it hangs on the first night of the period
    cleaningFeeMinor: at(i) === (from < "2026-04-01" ? "2026-04-01" : from) ? 4_000 : 0,
    channel: "BookingCom",
    guestLabel: "Ana S.",
    arrivalDate: from,
    departureDate: at(nights),
    ...over,
  }));
};
const statement = (over: Partial<StatementInput> = {}): PaperSource & { currency: string } => {
  const r = computeStatement({
    period: { from: "2026-04-01", to: "2026-05-01" },
    currency: "EUR",
    segments: [agreement()],
    nights: [],
    expenses: [],
    lateExpenses: [],
    ownerStays: [],
    adjustments: [],
    openingBalanceMinor: 0,
    holdBackReleasedMinor: 0,
    ownerStayNightsUsedBefore: 0,
    ...over,
  });
  return {
    periodFrom: r.period.from,
    periodTo: r.period.to,
    currency: r.currency,
    totals: r.totals as unknown as Record<string, number>,
    segments: r.segments,
    warnings: r.warnings,
    anomalies: [],
    lines: r.lines.map((l, i) => ({ ...l, id: String(i) })),
  };
};
const full = () =>
  statement({
    segments: [
      agreement({ payout: { ...agreement().payout, minimumMinor: 5_000, holdBackBps: 500 } }),
    ],
    nights: [
      ...stay("b1", "2026-03-30", 5),
      ...stay("b2", "2026-04-10", 3, {
        channel: "AirBNB",
        otaCommissionKind: "estimate",
        guestLabel: "Guest .",
      }),
    ],
    expenses: [
      {
        id: "e1",
        date: "2026-04-15",
        category: "maintenance",
        description: "Boiler service",
        amountMinor: 8_000,
        vendor: "Gas Co",
        hasReceipt: true,
      },
    ],
    ownerStays: [
      { blockId: "bl", date: "2026-04-20", unitId: null },
      { blockId: "bl", date: "2026-04-21", unitId: null },
    ],
    adjustments: [
      {
        id: "w1",
        kind: "manual",
        date: "2026-04-30",
        description: "Window repaired by the owner",
        amountMinor: 4_500,
        originStatementId: "st-0",
        originBookingId: null,
      },
    ],
    openingBalanceMinor: 1_200,
    holdBackReleasedMinor: 900,
  });
const read = (st: PaperSource & { currency: string }, locale: string) =>
  statementPaper(st, locale, paperFormat(locale, st.currency));
const plain = (text: string) => text.replace(/[\u00a0\u202f\u2009]/g, " ");

describe("one reading of a statement", () => {
  it("adds up to what is due, line by line and in total, whatever was agreed", () => {
    const nights = stay("b1", "2026-04-02", 4);
    for (const st of [
      full(),
      statement({ nights }),
      statement({
        nights,
        segments: [agreement({ model: { kind: "guaranteed_rent", amountMinor: 150_000 } })],
      }),
      statement({
        nights,
        segments: [agreement({ model: { kind: "fixed_fee", amountMinor: 90_000 } })],
      }),
      statement({ openingBalanceMinor: -700 }),
    ]) {
      const p = read(st, "en");
      expect(p.sum.reduce((a, s) => a + s.amountMinor, 0)).toBe(p.dueMinor);
      const lines = [...p.stays.map((s) => s.netMinor), ...p.items.map((i) => i.amountMinor)];
      expect(lines.reduce((a, b) => a + b, 0)).toBe(p.dueMinor);
      expect(p.every.reduce((a, i) => a + i.amountMinor, 0)).toBe(p.dueMinor);
    }
  });

  it("puts a stay, the cleaning fees and an owner stay on one line each", () => {
    const p = read(full(), "en");
    expect(p.stays.map((s) => [s.guest, s.channel, s.nights, s.count, s.of, s.estimated])).toEqual([
      ["Ana S.", "Booking.com", "3 of 5 nights", 3, 5, false],
      ["Guest", "Airbnb", "3 nights", 3, 3, true],
    ]);
    const what = p.items.map((i) => `${i.what} | ${i.detail ?? ""} | ${String(i.amountMinor)}`);
    expect(what).toContain("Cleaning fees of 2 stays |  | 8000");
    expect(what).toContain("Owner stay · 1 night | free, 1 of 1 nights this year | 0");
    expect(what).toContain("Owner stay · 1 night | charged per night | -3000");
    expect(what).toContain("Maintenance · Boiler service (Gas Co) |  | -8000");
    expect(what).toContain("Markup on maintenance | 10%, as agreed | -800");
    expect(what).toContain("Balance from the statement before | not paid out then | 1200");
    // the line somebody wrote, as they wrote it, and the statement it is about
    expect(p.items.find((i) => i.writtenId)).toMatchObject({
      what: "Window repaired by the owner",
      writtenId: "w1",
      originStatementId: "st-0",
    });
  });

  it("speaks the reader's language, and leaves nothing of the stored English in it", () => {
    for (const locale of ["fr", "ar"]) {
      const p = read(full(), locale);
      const texts = [
        ...p.sum.map((s) => s.label),
        ...p.items.filter((i) => !i.writtenId).flatMap((i) => [i.what, i.detail ?? ""]),
        ...p.every.filter((i) => !i.writtenId).flatMap((i) => [i.what, i.detail ?? ""]),
        ...p.terms,
        ...p.notes.map((n) => n.text),
        ...p.flags.map((n) => n.text),
      ].join("\n");
      expect(texts).not.toMatch(
        /\b(night|nights|stay|stays|fee|fees|cleaning|markup|commission of|owner|estimated|undefined|null|NaN)\b/i,
      );
    }
    expect(plain(read(full(), "fr").terms[0]!)).toBe(
      "Les frais de gestion sont de 20 % du revenu après commission du canal.",
    );
  });

  it("tells an owner what concerns them, and the team what to look at", () => {
    const st = { ...full(), anomalies: ["an expense without a receipt is billed"] };
    const p = read(st, "en");
    expect(p.notes.map((n) => n.is)).toEqual(["estimated"]);
    expect(p.flags.map((n) => n.is).sort(byCharacter)).toEqual(["estimated", "no_receipt"]);
    // said once, although the engine and the review both say it
    const twice = read({ ...st, anomalies: ["3 night(s) use an estimated OTA commission"] }, "en");
    expect(twice.flags).toHaveLength(1);
  });

  it("names the period as people do", () => {
    expect(periodName("2026-11-01", "2026-12-01", "en")).toBe("November 2026");
    expect(periodName("2026-11-01", "2026-12-01", "fr")).toBe("novembre 2026");
    expect(plain(periodName("2026-11-01", "2026-11-16", "en"))).toBe("1 – 15 November 2026");
    expect(plain(periodName("2026-12-16", "2027-01-01", "en"))).toBe("16 – 31 December 2026");
  });
});

describe("the statement as a file", () => {
  const about = { organization: "Casa Atlântico", issued: "2026-05-05T09:00:00Z" };
  const file = (st: PaperSource & { currency: string }, locale: string) =>
    statementDocument(
      { ...st, id: "0000-724829", ownerName: "Família Moreira", propertyTitle: "Alfama Terrace" },
      { ...about, locale },
    );
  const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

  it("is a PDF, the same one every time, in the owner's language", () => {
    const en = file(full(), "en");
    expect(text(en)).toMatch(/^%PDF-1\.\d/);
    expect(text(en).trimEnd()).toMatch(/%%EOF$/);
    expect(Buffer.from(en).equals(Buffer.from(file(full(), "en")))).toBe(true);
    expect(text(en)).toContain("(Due to the owner)");
    expect(text(file(full(), "fr"))).toContain("(D\u00fb au propri\u00e9taire)");
  });

  it("is in English for an owner who reads Arabic: its fonts have no Arabic letters", () => {
    expect(paperLanguage("ar")).toBe("en");
    expect(text(file(full(), "ar"))).toContain("(Due to the owner)");
  });

  it("goes on over as many pages as it needs", () => {
    const nights = Array.from({ length: 90 }, (_, i) =>
      stay(`b${String(i)}`, `2026-04-${String((i % 28) + 1).padStart(2, "0")}`, 1),
    ).flat();
    const long = text(file(statement({ nights }), "en"));
    expect(long).toMatch(/\/Count 4\b/);
    expect(long).toContain("(Page 4 of 4)");
    const short = statement({ nights: stay("b1", "2026-04-02", 2) });
    expect(text(file(short, "en"))).toMatch(/\/Count 1\b/);
  });

  it("does not print question marks for a name it cannot write", () => {
    const st = statement({ nights: stay("b1", "2026-04-02", 2, { guestLabel: "山田 T." }) });
    expect(text(file(st, "en"))).toContain("(Guest)");
    expect(text(file(st, "en"))).not.toContain("?");
  });
});
