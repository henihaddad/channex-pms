import {
  AIRBNB_SHORT_STAY,
  FEE_UNITS_OF,
  freeFeeId,
  latinDigits,
  MAX_DISCOUNT_BPS,
  MAX_MARKUP_BPS,
  OTA_CHANNELS,
  parseAmount,
  stayFeeProblem,
  type FeeKind,
  type FeeProblem,
  type FeeUnit,
  type Markups,
  type OtaChannel,
  type StayFee,
} from "@pms/core";
import { priceInput } from "@/components/calendar-price";
import { bpsToPercent, percentToBps } from "@/lib/amounts";
import type { ChannelAdds, Charges } from "./types";

/**
 * Fees, discounts and taxes while a host is typing them: figures stay the text that was typed
 * until they are read, so a half-written "12," is neither lost nor guessed at.
 */

/** Which lengths of stay pay a fee. */
export const RANGES = ["every", "to", "from", "between"] as const;
export type Range = (typeof RANGES)[number];

export interface DraftFee {
  id: string;
  kind: FeeKind;
  name: string;
  amount: string;
  per: FeeUnit;
  /** `extra_guest`: the guests the nightly price covers. */
  included: number;
  range: Range;
  min: string;
  max: string;
}

export interface Draft {
  fees: DraftFee[];
  weekly: string;
  monthly: string;
  early: string;
  earlyDays: number;
  late: string;
  lateDays: number;
  vat: string;
  vatIncluded: boolean;
  cityTax: string;
  cityNights: string;
  /** What each channel adds, in percent. */
  markup: Record<OtaChannel, string>;
}

export type Trouble = FeeProblem | "percent" | "markup";

export interface ReadDraft {
  /** What can be read; a fee with a problem is left out, so an example still adds up. */
  charges: Charges;
  markupBps: Markups;
  /** By field: `fee:<id>`, or the name of the field. */
  troubles: Map<string, Trouble>;
}

const rangeOf = (f: Pick<StayFee, "minNights" | "maxNights">): Range =>
  f.minNights !== null ? (f.maxNights !== null ? "between" : "from") : f.maxNights ? "to" : "every";

export type SetHere = Pick<ChannelAdds, "channel" | "markupBps">;

export function draftOf(
  c: Charges & { adds?: readonly SetHere[] },
  currency: string,
  locale: string,
): Draft {
  const amount = (minor: number) => (minor > 0 ? priceInput(minor, currency, locale) : "");
  const nights = (n: number | null) => (n === null ? "" : String(n));
  const d = c.discounts;
  return {
    fees: c.fees.map((f) => ({
      id: f.id,
      kind: f.kind,
      name: f.name ?? "",
      amount: amount(f.amountMinor),
      per: f.per,
      included: f.includedGuests ?? 2,
      range: rangeOf(f),
      min: nights(f.minNights),
      max: nights(f.maxNights),
    })),
    weekly: bpsToPercent(d.weeklyBps),
    monthly: bpsToPercent(d.monthlyBps),
    early: bpsToPercent(d.earlyBirdBps),
    earlyDays: d.earlyBirdDays,
    late: bpsToPercent(d.lastMinuteBps),
    lateDays: d.lastMinuteDays,
    vat: c.taxes.vatBps > 0 ? bpsToPercent(c.taxes.vatBps) : "",
    vatIncluded: c.taxes.vatBps > 0 ? c.taxes.vatIncluded === true : true,
    cityTax: amount(c.taxes.cityTaxPerPersonNightMinor),
    cityNights: nights(c.taxes.cityTaxMaxNights),
    markup: Object.fromEntries(
      OTA_CHANNELS.map((ch) => [
        ch,
        bpsToPercent(c.adds?.find((a) => a.channel === ch)?.markupBps || null),
      ]),
    ) as Record<OtaChannel, string>,
  };
}

export function readDraft(d: Draft, currency: string): ReadDraft {
  const troubles = new Map<string, Trouble>();
  /** Null when left empty; a figure that cannot be read, or is too large, is trouble. */
  const percent = (
    key: string,
    typed: string,
    max: number,
    trouble: Trouble = "percent",
  ): number | null => {
    const bps = percentToBps(latinDigits(typed));
    if (bps === undefined || (bps ?? 0) > max) troubles.set(key, trouble);
    return bps === undefined || bps === 0 || (bps ?? 0) > max ? null : bps;
  };
  const nights = (key: string, text: string): number | null => {
    const digits = latinDigits(text).trim();
    if (digits === "") return null;
    const n = /^\d{1,3}$/.test(digits) ? Number(digits) : 0;
    if (n >= 1 && n <= 365) return n;
    troubles.set(key, "nights");
    return null;
  };
  const fees: StayFee[] = [];
  for (const f of d.fees) {
    const key = `fee:${f.id}`;
    const minNights = f.range === "from" || f.range === "between" ? nights(key, f.min) : null;
    const maxNights = f.range === "to" || f.range === "between" ? nights(key, f.max) : null;
    const fee: StayFee = {
      id: f.id,
      kind: f.kind,
      name: f.kind === "other" ? f.name.trim() : null,
      amountMinor: parseAmount(f.amount, currency) ?? 0,
      per: f.per,
      includedGuests: f.kind === "extra_guest" ? f.included : null,
      minNights,
      maxNights,
    };
    // "only stays of … nights" without a number says nothing yet
    const open =
      (f.range === "from" && minNights === null) ||
      (f.range === "to" && maxNights === null) ||
      (f.range === "between" && (minNights === null || maxNights === null));
    const problem = stayFeeProblem(fee) ?? (open ? "nights" : null);
    if (problem) troubles.set(key, problem);
    if (!troubles.has(key)) fees.push(fee);
  }
  const vatBps = percent("vat", d.vat, 10_000) ?? 0;
  const markupBps: Markups = {};
  for (const ch of OTA_CHANNELS) {
    // "+17.7" is how a markup is often written
    const typed = d.markup[ch].replace(/^\s*\+/, "");
    const bps = percent(`markup-${ch}`, typed, MAX_MARKUP_BPS, "markup");
    if (bps !== null) markupBps[ch] = bps;
  }
  const city = d.cityTax.trim() === "" ? 0 : parseAmount(d.cityTax, currency);
  if (city === null) troubles.set("cityTax", "amount");
  return {
    charges: {
      fees,
      discounts: {
        weeklyBps: percent("weekly", d.weekly, MAX_DISCOUNT_BPS),
        monthlyBps: percent("monthly", d.monthly, MAX_DISCOUNT_BPS),
        earlyBirdBps: percent("early", d.early, MAX_DISCOUNT_BPS),
        earlyBirdDays: d.earlyDays,
        lastMinuteBps: percent("late", d.late, MAX_DISCOUNT_BPS),
        lastMinuteDays: d.lateDays,
      },
      taxes: {
        vatBps,
        vatIncluded: vatBps > 0 && d.vatIncluded,
        cityTaxPerPersonNightMinor: city ?? 0,
        cityTaxMaxNights: nights("cityNights", d.cityNights),
      },
    },
    markupBps,
    troubles,
  };
}

/** The channels whose figure is not the one that is set now. */
export const changedMarkups = (adds: readonly SetHere[], next: Markups): OtaChannel[] =>
  adds.filter((a) => a.markupBps !== (next[a.channel] ?? 0)).map((a) => a.channel);

/** The parts that differ, as a save sends them; the taxes compare as they are charged. */
export function changedParts(before: Charges, after: Charges): Partial<Charges> {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const taxes = (c: Charges) => [
    c.taxes.vatBps,
    c.taxes.vatBps > 0 && c.taxes.vatIncluded === true,
    c.taxes.cityTaxPerPersonNightMinor,
    c.taxes.cityTaxMaxNights,
  ];
  const fees = (c: Charges) =>
    c.fees.map((f) => [
      f.id,
      f.kind,
      f.name,
      f.amountMinor,
      f.per,
      f.includedGuests,
      f.minNights,
      f.maxNights,
    ]);
  const discounts = (c: Charges) => [
    c.discounts.weeklyBps,
    c.discounts.monthlyBps,
    c.discounts.earlyBirdBps,
    c.discounts.earlyBirdDays,
    c.discounts.lastMinuteBps,
    c.discounts.lastMinuteDays,
  ];
  return {
    ...(same(fees(before), fees(after)) ? {} : { fees: after.fees }),
    ...(same(discounts(before), discounts(after)) ? {} : { discounts: after.discounts }),
    ...(same(taxes(before), taxes(after)) ? {} : { taxes: after.taxes }),
  };
}

const SHORT = String(AIRBNB_SHORT_STAY);
const LONGER = String(AIRBNB_SHORT_STAY + 1);

/**
 * One more fee, and its id. A second cleaning fee is the one for short stays: it takes the
 * stays of up to two nights and the first keeps the rest, so no stay pays both.
 */
export function withFee(
  fees: readonly DraftFee[],
  kind: FeeKind,
): { fees: DraftFee[]; id: string } {
  const id = freeFeeId(kind, fees);
  const fresh: DraftFee = {
    id,
    kind,
    name: "",
    amount: "",
    per: FEE_UNITS_OF[kind][0]!,
    included: 2,
    range: "every",
    min: "",
    max: "",
  };
  const whole = fees.filter((f) => f.kind === kind && f.range === "every");
  if (kind !== "cleaning" || whole.length !== 1) return { fees: [...fees, fresh], id };
  const short: DraftFee = { ...fresh, range: "to", max: SHORT };
  return {
    fees: fees.flatMap((f) => (f === whole[0] ? [{ ...f, range: "from", min: LONGER }, short] : f)),
    id,
  };
}

/** That range with its nights filled in, so choosing one never leaves a hole: up to 2, from 3, 3 to 6. */
export function withRange(f: DraftFee, range: Range): Partial<DraftFee> {
  const min = f.min.trim() || LONGER;
  if (range === "from") return { range, min };
  if (range === "to") return { range, max: f.max.trim() || SHORT };
  if (range === "every") return { range };
  const from = Number(latinDigits(min)) || Number(LONGER);
  const to = Number(latinDigits(f.max)) || 0;
  return { range, min, max: to >= from ? f.max : String(from + 3) };
}

/** Without that fee; the other half of a pair of cleaning fees goes back to every stay. */
export function withoutFee(fees: readonly DraftFee[], id: string): DraftFee[] {
  const gone = fees.find((f) => f.id === id);
  const rest = fees.filter((f) => f.id !== id);
  const twin = rest.filter((f) => gone?.kind === "cleaning" && f.kind === "cleaning");
  if (twin.length !== 1 || !gone) return rest;
  const [short, long] = gone.range === "to" ? [gone, twin[0]!] : [twin[0]!, gone];
  const pair =
    short.range === "to" && long.range === "from" && Number(long.min) === Number(short.max) + 1;
  return pair
    ? rest.map((f) => (f === twin[0] ? { ...f, range: "every" as const, min: "", max: "" } : f))
    : rest;
}
