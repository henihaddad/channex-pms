import { Id } from "../shared/id.js";
import { LocalDate } from "../shared/local-date.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";
import type { FolioLine, Payment, TouristTaxRule } from "./types.js";

/** Room revenue lines for the nights in `days`, idempotent by posting key (spec 08 §8.9 daily close). */
export function roomLines(input: {
  bookingRoomId: string;
  days: Record<string, number>;
  description: string;
}): FolioLine[] {
  return Object.entries(input.days)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, amountMinor]) => ({
      id: Id.next(),
      kind: "room" as const,
      description: `${input.description} ${date}`,
      date,
      amountMinor,
      postingKey: `room:${input.bookingRoomId}:${date}`,
    }));
}

/** Tourist / city tax with per-jurisdiction rules: per person per night, age exemptions, night caps. */
export function touristTax(
  rule: TouristTaxRule,
  stay: { arrivalDate: string; departureDate: string; guestAges: readonly (number | null)[] },
): { amountMinor: number; nightsCharged: number; personsCharged: number } {
  const nights = Math.max(
    0,
    LocalDate.parse(stay.arrivalDate).daysUntil(LocalDate.parse(stay.departureDate)),
  );
  const nightsCharged = rule.maxNights !== undefined ? Math.min(nights, rule.maxNights) : nights;
  const personsCharged = stay.guestAges.filter(
    (age) => rule.exemptUnderAge === undefined || age === null || age >= rule.exemptUnderAge,
  ).length;
  return {
    amountMinor: rule.perPersonPerNightMinor * nightsCharged * personsCharged,
    nightsCharged,
    personsCharged,
  };
}

/**
 * What a payment adds to the money in hand. A refund is an entry of its own with a negative
 * amount; a payment that was only marked refunded, as older ones were, counts for nothing: it
 * came in and went out again. One rule, written once more in SQL (`MONEY_IN`, packages/db).
 */
export function moneyIn(p: Pick<Payment, "state" | "amountMinor">): number {
  if (p.state === "captured") return p.amountMinor;
  return p.state === "refunded" ? Math.min(0, p.amountMinor) : 0;
}

export function folioBalance(
  lines: readonly FolioLine[],
  payments: readonly Payment[],
): { chargesMinor: number; paidMinor: number; heldMinor: number; balanceMinor: number } {
  const chargesMinor = lines.reduce((a, l) => a + l.amountMinor, 0);
  const paidMinor = payments.reduce((a, p) => a + moneyIn(p), 0);
  const heldMinor = payments
    .filter((p) => p.state === "held")
    .reduce((a, p) => a + p.amountMinor, 0);
  return { chargesMinor, paidMinor, heldMinor, balanceMinor: chargesMinor - paidMinor };
}

/** Deposits: a hold can be released or captured (with a reason) once; nothing else (spec 08 §8.9). */
export function settleDeposit(
  p: Payment,
  action: "capture" | "release",
  reason: string,
): Result<Payment> {
  if (p.state !== "held")
    return err(new DomainError("deposit.state", `deposit is ${p.state}, not held`));
  if (!reason.trim()) return err(new DomainError("deposit.reason", "a reason is required"));
  return ok({ ...p, state: action === "capture" ? "captured" : "released", reason });
}

/** Cancellation fee from a policy: none, first night, a percentage, or everything, by how late it is. */
export type CancellationPolicy =
  | { type: "flexible"; freeUntilDaysBefore: number; lateFeePercent: number }
  | { type: "non_refundable" }
  | { type: "first_night" };

/** A policy as it is kept: free-form JSON from the property editor. Unknown shapes are flexible, 3 days, 100 %. */
export function parsePolicy(raw: unknown): CancellationPolicy {
  const p = (raw ?? {}) as Record<string, unknown>;
  if (p.type === "non_refundable" || p.type === "first_night") return { type: p.type };
  return {
    type: "flexible",
    freeUntilDaysBefore: Number(p.freeUntilDaysBefore ?? 3),
    lateFeePercent: Number(p.lateFeePercent ?? 100),
  };
}

/** The last day on which cancelling costs nothing; null when it costs something from the start. */
export const freeUntil = (policy: CancellationPolicy, arrivalDate: string): string | null =>
  policy.type === "flexible"
    ? LocalDate.parse(arrivalDate).minusDays(Math.max(1, policy.freeUntilDaysBefore)).toString()
    : null;

export function cancellationFee(
  policy: CancellationPolicy,
  stay: { arrivalDate: string; totalMinor: number; firstNightMinor: number },
  cancelledOn: string,
): number {
  if (policy.type === "non_refundable") return stay.totalMinor;
  if (policy.type === "first_night") return stay.firstNightMinor;
  const daysBefore = LocalDate.parse(cancelledOn).daysUntil(LocalDate.parse(stay.arrivalDate));
  return daysBefore >= policy.freeUntilDaysBefore
    ? 0
    : Math.round((stay.totalMinor * policy.lateFeePercent) / 100);
}

/** What is on the bill of a stay the day it is cancelled. Rooms nobody came to count as `chargedMinor`: their fee stands. */
export interface BillToCancel {
  arrivalDate: string;
  /** Its nights, the first night of every room, and those already slept. */
  nightsMinor: number;
  firstNightMinor: number;
  sleptMinor: number;
  /** What somebody put on the bill by hand, and what somebody took off it (a positive amount). */
  chargedMinor: number;
  reducedMinor: number;
}

/**
 * What a cancellation leaves owed (spec 08 §8.4): `usedMinor`, the nights already slept and what
 * was charged by hand, and `feeMinor`, the policy's share of the rest. A reduction counts against
 * what was used first; what is left of it was for nights nobody sleeps now and goes with them
 * (`goneMinor`). So a stay never costs more cancelled than kept, and never less than nothing.
 */
export function cancelBill(
  policy: CancellationPolicy,
  bill: BillToCancel,
  cancelledOn: string,
): { feeMinor: number; usedMinor: number; goneMinor: number } {
  const used = bill.sleptMinor + bill.chargedMinor;
  const kept = Math.min(bill.reducedMinor, used);
  const goneMinor = bill.reducedMinor - kept;
  const left = Math.max(0, bill.nightsMinor - bill.sleptMinor - goneMinor);
  const fee = cancellationFee(
    policy,
    {
      arrivalDate: bill.arrivalDate,
      totalMinor: left,
      firstNightMinor: Math.max(0, bill.firstNightMinor - bill.sleptMinor),
    },
    cancelledOn,
  );
  return { feeMinor: Math.min(left, fee), usedMinor: used - kept, goneMinor };
}

/**
 * What a guest who never came owes for a room (spec 08 §8.4): what the policy says of a
 * cancellation once the arrival has passed, and never more than its nights. The nights stay on
 * the bill, so `notChargedMinor` is what has to come off it. `byHand` is what else is on the
 * bill when nobody else of the party came either.
 */
export function noShowFee(
  policy: CancellationPolicy,
  room: { arrivalDate: string; nightsMinor: readonly number[] },
  byHand: { chargedMinor: number; reducedMinor: number } = { chargedMinor: 0, reducedMinor: 0 },
): { feeMinor: number; notChargedMinor: number; goneMinor: number } {
  const nightsMinor = room.nightsMinor.reduce((a, b) => a + b, 0);
  const { feeMinor, goneMinor } = cancelBill(
    policy,
    {
      arrivalDate: room.arrivalDate,
      nightsMinor,
      firstNightMinor: room.nightsMinor[0] ?? 0,
      sleptMinor: 0,
      ...byHand,
    },
    LocalDate.parse(room.arrivalDate).plusDays(1).toString(),
  );
  return {
    feeMinor,
    notChargedMinor: Math.max(0, nightsMinor - goneMinor - feeMinor),
    goneMinor: Math.min(goneMinor, nightsMinor),
  };
}

/** Invoice numbers are gapless per property and year (a legal requirement in most of Europe). The store takes the row lock; this formats. */
export const invoiceNumber = (prefix: string, year: number, seq: number): string =>
  `${prefix}-${String(year)}-${String(seq).padStart(6, "0")}`;

/** Daily close (spec 08 §8.9): what to post for a business date, idempotent through posting keys already present. */
export function planDailyClose(input: {
  businessDate: string;
  nights: Array<{
    bookingRoomId: string;
    bookingId: string;
    date: string;
    amountMinor: number;
    description: string;
  }>;
  existingPostingKeys: ReadonlySet<string>;
  departedUnbalanced: Array<{ bookingId: string; balanceMinor: number }>;
}): {
  postings: Array<{ bookingId: string; line: FolioLine }>;
  flags: Array<{ bookingId: string; balanceMinor: number }>;
} {
  const postings: Array<{ bookingId: string; line: FolioLine }> = [];
  for (const n of input.nights) {
    if (n.date !== input.businessDate) continue;
    const key = `room:${n.bookingRoomId}:${n.date}`;
    if (input.existingPostingKeys.has(key)) continue;
    postings.push({
      bookingId: n.bookingId,
      line: {
        id: Id.next(),
        kind: "room",
        description: `${n.description} ${n.date}`,
        date: n.date,
        amountMinor: n.amountMinor,
        postingKey: key,
      },
    });
  }
  return { postings, flags: input.departedUnbalanced.filter((d) => d.balanceMinor !== 0) };
}
