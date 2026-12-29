import { parsePolicy, type CancellationPolicy } from "../operations/billing.js";
import type { FolioLineKind } from "../operations/types.js";
import type { PaymentRule } from "./payment-rules.js";
import type { StayDiscount, StayCharges, FeeKind, StayFee } from "./stay-price.js";
import type { Extra, TaxRules } from "./types.js";

/**
 * A direct booking's own charges on its folio (spec 10 §10.2b): the fees, extras and taxes it
 * was sold with, kept in step with the stay. When the dates or the party change, the lines
 * change with them; a line that is already on an invoice is never touched, the difference is
 * added beside it (spec 08 §8.9: an invoice is corrected, not rewritten).
 */

/** An extra on a booking. Each time one is added it is an entry of its own, so it can be taken off again. */
export interface BookedExtra {
  key: string;
  extra: Extra;
  quantity: number;
}

/**
 * The terms a booking was sold on: the property's fees, taxes and cancellation policy as they were
 * that day, so what the host changes next month never changes a stay that is already sold.
 */
export interface StayTerms {
  pets: number;
  fees: StayFee[];
  /** Fees the host took off this booking. */
  waived: string[];
  extras: BookedExtra[];
  taxes: TaxRules;
  /** What was taken off the nights when it was sold; they are stored with it already off. */
  discount: StayDiscount | null;
  /** The payment rules that applied: what the guest was told would be taken, and when. */
  rules: PaymentRule[];
  /** What cancelling costs, as the guest accepted it; null for a stay that was not sold here. */
  cancellation: CancellationPolicy | null;
  /** Whether the guest is sent a payment link by e-mail when an amount falls due. */
  askGuest: boolean;
}

const KIND_OF_FEE: Record<FeeKind, FolioLineKind> = {
  cleaning: "cleaning_fee",
  linen: "linen_fee",
  pet: "pet_fee",
  extra_guest: "extra_guest_fee",
  other: "fee",
};
export const feeLineKind = (kind: FeeKind): FolioLineKind => KIND_OF_FEE[kind];

const FEE_TITLES: Record<FeeKind, string> = {
  cleaning: "Cleaning fee",
  linen: "Linen",
  pet: "Pet fee",
  extra_guest: "Extra guests",
  other: "Fee",
};

/** One charge the stay owes by its own terms, under a key that stays the same as the stay changes. */
export interface StayLine {
  key: string;
  kind: FolioLineKind;
  /** Plain English for exports and the API; screens name the kind in the reader's language. */
  description: string;
  amountMinor: number;
}

const times = (text: string, n: number): string => (n > 1 ? `${text} × ${String(n)}` : text);

/** What comes off the bill of a guest who never came: the nights the policy does not charge. */
const NIGHTS_NOT_CHARGED = "Did not come: nights not charged";
/** What puts back a reduction whose nights were cancelled (`cancelBill`). */
export const REDUCTION_ENDED = "Reduction ended with the stay";

/** What the product itself writes on a line of each kind; anything else was typed by somebody. */
const LINE_TITLES: Partial<Record<FolioLineKind, readonly string[]>> = {
  cleaning_fee: [FEE_TITLES.cleaning],
  linen_fee: [FEE_TITLES.linen],
  pet_fee: [FEE_TITLES.pet],
  extra_guest_fee: [FEE_TITLES.extra_guest],
  tax: ["VAT"],
  tourist_tax: ["City tax", "Tourist tax"],
  cancellation_fee: ["Cancellation fee"],
  no_show_fee: ["No-show fee"],
  adjustment: [NIGHTS_NOT_CHARGED, REDUCTION_ENDED],
};

/**
 * How many times a line written by the product counts ("Pet fee × 2" is 2), so a screen can say
 * it in the reader's language; null when the words are somebody's own and stand as they are.
 */
export function standardLine(kind: string, description: string): number | null {
  const titles = (LINE_TITLES as Record<string, readonly string[] | undefined>)[kind] ?? [];
  const [, title = "", count] = /^(.*?)(?: × (\d+))?$/.exec(description.trim()) ?? [];
  return titles.includes(title) ? Number(count ?? 1) : null;
}

/** The lines a stay's charges make, each with its own key. A charge of nothing makes no line. */
export function chargeLines(charges: StayCharges, extras: readonly BookedExtra[]): StayLine[] {
  const lines: StayLine[] = charges.fees.map((f) => ({
    key: `fee:${f.id}`,
    kind: feeLineKind(f.kind),
    description: times(f.name ?? FEE_TITLES[f.kind], f.quantity),
    amountMinor: f.amountMinor,
  }));
  // `stayCharges` prices the extras in the order they were given, less those of quantity zero
  const booked = extras.filter((e) => e.quantity > 0);
  charges.extras.forEach((e, i) => {
    lines.push({
      key: `extra:${booked[i]!.key}`,
      kind: "extra",
      description: times(e.name, e.quantity),
      amountMinor: e.amountMinor,
    });
  });
  if (!charges.vatIncluded)
    lines.push({ key: "vat", kind: "tax", description: "VAT", amountMinor: charges.vatMinor });
  lines.push({
    key: "city_tax",
    kind: "tourist_tax",
    description: "City tax",
    amountMinor: charges.cityTaxMinor,
  });
  return lines.filter((l) => l.amountMinor !== 0);
}

/** A room nobody came to, and what its guest was told they owe for it (spec 08 §8.4). */
export interface AbsentRoom {
  bookingRoomId: string;
  /** All its nights, and those the daily close has charged so far. */
  nightsMinor: number;
  postedMinor: number;
  /** What the policy asked for when it was marked as a no-show; nothing when it was waived. */
  feeMinor: number;
}

/**
 * The line that makes such a room cost its fee and nothing else. While the booking stands its
 * nights are owed, so what is not charged comes off them. Once the channel has cancelled it, as
 * Booking.com does with a no-show it is told about, the nights are no longer owed and the fee is
 * charged beside those already posted.
 */
export function noShowLines(rooms: readonly AbsentRoom[], cancelled: boolean): StayLine[] {
  return rooms.flatMap((r): StayLine[] => {
    const amountMinor = r.feeMinor - (cancelled ? r.postedMinor : r.nightsMinor);
    if (amountMinor === 0) return [];
    const key = `no_show:${r.bookingRoomId}`;
    return amountMinor > 0
      ? [{ key: `${key}:fee`, kind: "no_show_fee", description: "No-show fee", amountMinor }]
      : [{ key, kind: "adjustment", description: NIGHTS_NOT_CHARGED, amountMinor }];
  });
}

/** A line already on the booking's folios that these rules wrote. */
export interface PostedLine {
  id: string;
  /** The key, with `#2`, `#3`… when it is a difference to an invoiced line. */
  key: string;
  description: string;
  amountMinor: number;
  /** The day it is charged on: the arrival, which moves with the stay. */
  date: string;
  invoiced: boolean;
}

export interface LineChanges {
  add: Array<StayLine>;
  update: Array<{ id: string; description: string; amountMinor: number }>;
  remove: string[];
}

const baseKey = (key: string): string => key.replace(/#\d+$/, "");

/**
 * What to write so that the folio says exactly what the stay owes now, on the day it arrives.
 * For each charge, what is invoiced stands; one open line carries the rest, and is removed when
 * there is no rest.
 */
export function followLines(
  wanted: readonly StayLine[],
  posted: readonly PostedLine[],
  date: string,
): LineChanges {
  const out: LineChanges = { add: [], update: [], remove: [] };
  const keys = new Set([...wanted.map((l) => l.key), ...posted.map((p) => baseKey(p.key))]);
  for (const key of keys) {
    const line = wanted.find((l) => l.key === key);
    const mine = posted.filter((p) => baseKey(p.key) === key);
    const invoicedMinor = mine.filter((p) => p.invoiced).reduce((n, p) => n + p.amountMinor, 0);
    const rest = (line?.amountMinor ?? 0) - invoicedMinor;
    const [open, ...more] = mine.filter((p) => !p.invoiced);
    out.remove.push(...more.map((p) => p.id));
    if (rest === 0) {
      if (open) out.remove.push(open.id);
      continue;
    }
    // a charge that is gone altogether but was invoiced is given back under the same words
    const description = line?.description ?? mine[0]!.description;
    if (open) {
      if (open.amountMinor !== rest || open.description !== description || open.date !== date)
        out.update.push({ id: open.id, description, amountMinor: rest });
      continue;
    }
    const taken = new Set(mine.map((p) => p.key));
    let n = 1;
    let free = key;
    while (taken.has(free)) free = `${key}#${String(++n)}`;
    out.add.push({ key: free, kind: line?.kind ?? "adjustment", description, amountMinor: rest });
  }
  return out;
}

/** Read stored terms defensively; missing parts are none of that thing. */
export function readTerms(raw: {
  pets?: unknown;
  fees?: unknown;
  waived?: unknown;
  extras?: unknown;
  taxes?: unknown;
  discount?: unknown;
  rules?: unknown;
  cancellation?: unknown;
  askGuest?: unknown;
}): StayTerms {
  const taxes = (raw.taxes ?? {}) as Partial<TaxRules>;
  return {
    pets: typeof raw.pets === "number" ? raw.pets : 0,
    fees: (raw.fees as StayFee[] | null) ?? [],
    waived: (raw.waived as string[] | null) ?? [],
    extras: (raw.extras as BookedExtra[] | null) ?? [],
    taxes: {
      vatBps: taxes.vatBps ?? 0,
      vatIncluded: taxes.vatIncluded === true,
      cityTaxPerPersonNightMinor: taxes.cityTaxPerPersonNightMinor ?? 0,
      cityTaxMaxNights: taxes.cityTaxMaxNights ?? null,
    },
    discount: (raw.discount as StayDiscount | null) ?? null,
    rules: (raw.rules as PaymentRule[] | null) ?? [],
    cancellation: raw.cancellation ? parsePolicy(raw.cancellation) : null,
    askGuest: raw.askGuest !== false,
  };
}
