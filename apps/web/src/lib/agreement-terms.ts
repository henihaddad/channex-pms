/**
 * The terms of an owner's agreement as a form holds them (spec 17 §17.1), and back. The page reads
 * the form with the same function to show what the terms come to, so what is shown is what is saved.
 */
import {
  computeStatement,
  Money,
  type AgreementTerms,
  type ExpenseCategory,
  type StatementTotals,
} from "@pms/core";
import { bpsToPercent, decimalToMinor, minorToDecimal, percentToBps } from "./amounts";

export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  "cleaning",
  "consumables",
  "maintenance",
  "linen",
  "other",
];

/** What was agreed, without for whom, where and from when. */
export type Terms = Pick<
  AgreementTerms,
  | "model"
  | "commissionBasis"
  | "deductibles"
  | "cleaningFees"
  | "ownerStays"
  | "ownerStayAllowanceNights"
  | "payout"
  | "vat"
>;

export type TermsProblem = "percent" | "amount" | "whole";

const MODELS = ["commission_pct", "fixed_fee", "tiered", "guaranteed_rent"] as const;
const BASES = ["gross", "net_of_ota_commission", "net_of_tax"] as const;
export const TERM_CHOICES = {
  model: MODELS,
  commissionBasis: BASES,
  passThrough: ["at_cost", "marked_up", "absorbed"],
  cleaningFees: ["kept", "passed", "split"],
  ownerStays: ["free", "at_cost", "rate"],
  payoutFrequency: ["monthly", "fortnightly"],
} as const;

const oneOf = <T extends string>(all: readonly T[], raw: string, otherwise: T): T =>
  all.find((x) => x === raw) ?? otherwise;

class Refused extends Error {
  constructor(readonly problem: TermsProblem) {
    super(problem);
  }
}

export function readTerms(
  get: (name: string) => string,
  currency: string,
): { terms: Terms } | { problem: TermsProblem } {
  const text = (k: string) => get(k).trim();
  const refuse = (problem: TermsProblem): never => {
    throw new Refused(problem);
  };
  const percent = (k: string, most = 10_000): number => {
    const bps = percentToBps(text(k));
    return typeof bps === "number" && bps <= most ? bps : refuse("percent");
  };
  const amount = (k: string): number => {
    const minor = decimalToMinor(text(k), currency);
    return typeof minor === "number" ? minor : refuse("amount");
  };
  const whole = (k: string, least: number, most: number): number => {
    const n = /^\d{1,3}$/.test(text(k)) ? Number(text(k)) : -1;
    return n >= least && n <= most ? n : refuse("whole");
  };
  const model = (): Terms["model"] => {
    const kind = oneOf(MODELS, text("model"), "commission_pct");
    if (kind === "commission_pct") return { kind, rateBps: percent("commissionPct") };
    if (kind === "fixed_fee") return { kind, amountMinor: amount("fixedFee") };
    if (kind === "guaranteed_rent") return { kind, amountMinor: amount("guaranteedRent") };
    const below = { uptoMinor: amount("tier1Upto"), rateBps: percent("tier1Rate") };
    return { kind, tiers: [below, { uptoMinor: null, rateBps: percent("tier2Rate") }] };
  };
  const costs = (category: string) => {
    const kind = oneOf(TERM_CHOICES.passThrough, text(`deductible_${category}`), "at_cost");
    return kind === "marked_up"
      ? { kind, markupBps: percent(`markup_${category}`, 99_900) }
      : { kind };
  };
  const cleaning = (): Terms["cleaningFees"] => {
    const kind = oneOf(TERM_CHOICES.cleaningFees, text("cleaningFees"), "kept");
    return kind === "split" ? { kind, ownerBps: percent("cleaningOwnerPct") } : { kind };
  };
  const stays = (): Terms["ownerStays"] => {
    const kind = oneOf(TERM_CHOICES.ownerStays, text("ownerStays"), "free");
    return kind === "free" ? { kind } : { kind, nightlyMinor: amount("ownerStayNightly") };
  };
  const or = <T>(k: string, empty: T, read: () => T): T => (text(k) === "" ? empty : read());
  try {
    const onFee = text("vatOnFee") === "on";
    return {
      terms: {
        model: model(),
        commissionBasis: oneOf(BASES, text("commissionBasis"), "net_of_ota_commission"),
        deductibles: Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c, costs(c)])),
        cleaningFees: cleaning(),
        ownerStays: stays(),
        ownerStayAllowanceNights: or("ownerStayAllowanceNights", null, () =>
          whole("ownerStayAllowanceNights", 0, 366),
        ),
        payout: {
          frequency: oneOf(TERM_CHOICES.payoutFrequency, text("payoutFrequency"), "monthly"),
          dayOfMonth: or("payoutDay", 5, () => whole("payoutDay", 1, 31)),
          minimumMinor: or("payoutMinimum", 0, () => amount("payoutMinimum")),
          holdBackBps: or("holdBackPct", 0, () => percent("holdBackPct")),
        },
        vat: { onFee, rateBps: onFee ? percent("vatRate") : 0 },
      },
    };
  } catch (e) {
    if (e instanceof Refused) return { problem: e.problem };
    throw e;
  }
}

/** What the fields of the form hold for these terms; a new agreement starts from the usual ones. */
export function termFields(t: Terms | null, currency: string): Record<string, string> {
  const minor = (x: number | null | undefined) => minorToDecimal(x, currency);
  const m = t?.model;
  const tiers = m?.kind === "tiered" ? m.tiers : [];
  const fields: Record<string, string> = {
    model: m?.kind ?? "commission_pct",
    commissionPct: m?.kind === "commission_pct" ? bpsToPercent(m.rateBps) : "20",
    commissionBasis: t?.commissionBasis ?? "net_of_ota_commission",
    fixedFee: m?.kind === "fixed_fee" ? minor(m.amountMinor) : "",
    guaranteedRent: m?.kind === "guaranteed_rent" ? minor(m.amountMinor) : "",
    tier1Upto: minor(tiers[0]?.uptoMinor),
    tier1Rate: bpsToPercent(tiers[0]?.rateBps),
    tier2Rate: bpsToPercent(tiers[1]?.rateBps),
    cleaningFees: t?.cleaningFees.kind ?? "kept",
    cleaningOwnerPct: t?.cleaningFees.kind === "split" ? bpsToPercent(t.cleaningFees.ownerBps) : "",
    ownerStays: t?.ownerStays.kind ?? "free",
    ownerStayNightly: t && t.ownerStays.kind !== "free" ? minor(t.ownerStays.nightlyMinor) : "",
    ownerStayAllowanceNights: String(t?.ownerStayAllowanceNights ?? ""),
    payoutFrequency: t?.payout.frequency ?? "monthly",
    payoutDay: String(t?.payout.dayOfMonth ?? 5),
    payoutMinimum: minor(t?.payout.minimumMinor ?? 0),
    holdBackPct: bpsToPercent(t?.payout.holdBackBps ?? 0),
    vatOnFee: t?.vat.onFee ? "on" : "",
    vatRate: t?.vat.onFee ? bpsToPercent(t.vat.rateBps) : "",
  };
  for (const c of EXPENSE_CATEGORIES) {
    const rule = t?.deductibles[c];
    fields[`deductible_${c}`] =
      rule?.kind ?? (t === null && c === "consumables" ? "absorbed" : "at_cost");
    fields[`markup_${c}`] = rule?.kind === "marked_up" ? bpsToPercent(rule.markupBps) : "";
  }
  return fields;
}

export interface Example {
  takingsMinor: number;
  cleaningMinor: number;
  channelBps: number;
  totals: StatementTotals;
}

/** One month under these terms, worked out by what writes the statements: ten nights through a channel that keeps 15%. */
export function exampleMonth(terms: Terms, currency: string): Example {
  const month = { from: "2026-06-01", to: "2026-07-01" };
  // 300.00 a night; 30,000 where a currency has no smaller part
  const digits = Money.exponent(currency);
  const night = 300 * 10 ** (digits === 0 ? 2 : digits);
  const channelBps = 1_500;
  const share = Money.of(night, currency).multiply(channelBps, 10_000).minor;
  const cleaning = night / 2;
  const stay = {
    arrivalDate: month.from,
    departureDate: "2026-06-11",
    channel: "",
    guestLabel: "",
  };
  const { totals } = computeStatement({
    period: month,
    currency,
    segments: [
      {
        ...terms,
        id: "example",
        version: 1,
        ownerId: "",
        propertyId: "",
        unitIds: null,
        currency,
        effectiveFrom: month.from,
        effectiveTo: null,
      },
    ],
    nights: Array.from({ length: 10 }, (_, i) => ({
      ...stay,
      bookingId: "example",
      roomKey: "example",
      date: `2026-06-${String(i + 1).padStart(2, "0")}`,
      unitId: null,
      amountMinor: night,
      otaCommissionMinor: share,
      otaCommissionKind: "actual" as const,
      withheldTaxMinor: 0,
      cleaningFeeMinor: i === 0 ? cleaning : 0,
    })),
    expenses: [],
    lateExpenses: [],
    ownerStays: [],
    adjustments: [],
    openingBalanceMinor: 0,
    holdBackReleasedMinor: 0,
    ownerStayNightsUsedBefore: 0,
  });
  return { takingsMinor: night * 10, cleaningMinor: cleaning, channelBps, totals };
}
