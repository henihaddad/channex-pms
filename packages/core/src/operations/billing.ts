import { Id } from "../shared/id.js";
import { LocalDate } from "../shared/local-date.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";
import type { FolioLine, FolioLineKind, Payment, PaymentMethod, TouristTaxRule } from "./types.js";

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

const sum = (rows: readonly { amountMinor: number }[]): number =>
  rows.reduce((a, r) => a + r.amountMinor, 0);

/** How a channel hands over the money it collected. The guest has paid it to them, not to us. */
const FROM_THE_CHANNEL: ReadonlySet<PaymentMethod> = new Set<PaymentMethod>([
  "ota_collected",
  "virtual_card",
]);

/**
 * What came in less what went back. The payment that is given back stays what it was, and its
 * refund is a row of its own below zero, so adding both up is the whole rule: taking the refunded
 * amount off a payment that no longer counts would take it off twice.
 *
 * On a stay whose channel collected the money, its payout written down here pays for the nights
 * that the guest does not owe us; it must not pay for the city tax that they do.
 */
export const paidOf = (
  payments: readonly Payment[],
  paymentCollect: string | null = null,
): number =>
  sum(
    payments.filter(
      (p) =>
        (p.state === "captured" || p.state === "refunded") &&
        !(paymentCollect === "ota" && FROM_THE_CHANNEL.has(p.method)),
    ),
  );

export function folioBalance(
  lines: readonly FolioLine[],
  payments: readonly Payment[],
): { chargesMinor: number; paidMinor: number; heldMinor: number; balanceMinor: number } {
  const chargesMinor = sum(lines);
  const paidMinor = paidOf(payments);
  const heldMinor = sum(payments.filter((p) => p.state === "held"));
  return { chargesMinor, paidMinor, heldMinor, balanceMinor: chargesMinor - paidMinor };
}

/** What can still be given back of one payment: never more than came in with it, or is left at all. */
export function refundableOf(payment: Payment, all: readonly Payment[]): number {
  if (payment.state !== "captured" || payment.amountMinor <= 0) return 0;
  const back = sum(all.filter((p) => p.state === "refunded" && p.refundOf === payment.id));
  return Math.max(0, Math.min(payment.amountMinor + back, paidOf(all)));
}

export interface RefundPlan {
  /** Through the payment service, newest payment first. */
  online: Array<{ paymentId: string; amountMinor: number }>;
  /** Came in as cash, by transfer or in another way that only a person can undo. */
  byHandMinor: number;
}

/** Where a sum that goes back to a guest comes from (spec 08 §8.9). */
export function planRefund(payments: readonly Payment[], amountMinor: number): RefundPlan {
  let left = Math.min(Math.max(0, amountMinor), Math.max(0, paidOf(payments)));
  const online: RefundPlan["online"] = [];
  const newestFirst = [...payments].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  for (const p of newestFirst) {
    const take = p.online ? Math.min(left, refundableOf(p, payments)) : 0;
    if (take <= 0) continue;
    online.push({ paymentId: p.id, amountMinor: take });
    left -= take;
  }
  return { online, byHandMinor: left };
}

/**
 * A sum that a person gave back themselves, over the payments it came in with: cash and transfers
 * first, because the payment service can still send back its own.
 */
export function planByHand(
  payments: readonly Payment[],
  amountMinor: number,
): Array<{ paymentId: string; amountMinor: number }> {
  let left = Math.min(Math.max(0, amountMinor), Math.max(0, paidOf(payments)));
  const out: Array<{ paymentId: string; amountMinor: number }> = [];
  const order = [...payments].sort(
    (a, b) =>
      Number(a.online ?? false) - Number(b.online ?? false) ||
      b.receivedAt.localeCompare(a.receivedAt),
  );
  for (const p of order) {
    const take = Math.min(left, refundableOf(p, payments));
    if (take <= 0) continue;
    out.push({ paymentId: p.id, amountMinor: take });
    left -= take;
  }
  return out;
}

/** What a guest owes whether or not they came: the rest of a bill belongs to the stay. */
const OWED_ANYWAY: ReadonlySet<FolioLineKind> = new Set<FolioLineKind>([
  "room", // a night that was slept
  "cancellation_fee",
  "no_show_fee",
  "damage",
]);

/** What a line that takes another one off the bill is called: "Breakfast: cancelled". */
const CANCELLED = ": cancelled";
export const cancelledLine = (description: string): string => `${description}${CANCELLED}`;
/** The charge that such a line belongs to, and whether it takes that charge off. */
export function chargeOfLine(description: string): { charge: string; cancelled: boolean } {
  const cancelled = description.endsWith(CANCELLED);
  return {
    charge: cancelled ? description.slice(0, -CANCELLED.length) : description,
    cancelled,
  };
}

/**
 * A stay that is cancelled before it began has no extras, no city tax and no VAT on its nights:
 * a line for each takes it off again. The lines that were there stay readable, and one that is on
 * an invoice already is corrected by the credit note that the new line asks for.
 */
export function cancelledCharges(
  lines: readonly FolioLine[],
): Array<{ kind: FolioLineKind; description: string; amountMinor: number }> {
  const open = new Map<string, { kind: FolioLineKind; charge: string; amountMinor: number }>();
  for (const l of lines) {
    if (OWED_ANYWAY.has(l.kind)) continue;
    const { charge } = chargeOfLine(l.description);
    const key = `${l.kind}|${charge}`;
    const amountMinor = (open.get(key)?.amountMinor ?? 0) + l.amountMinor;
    open.set(key, { kind: l.kind, charge, amountMinor });
  }
  return [...open.values()]
    .filter((c) => c.amountMinor !== 0)
    .map((c) => ({
      kind: c.kind,
      description: cancelledLine(c.charge),
      amountMinor: -c.amountMinor,
    }));
}

/**
 * The bill as somebody reads it who has not followed how it came about: a charge that was taken
 * off again is not on it, and one that was partly taken off shows what is left.
 */
export function billLines<L extends Pick<FolioLine, "kind" | "description" | "amountMinor">>(
  lines: readonly L[],
): L[] {
  const keyOf = (l: L): string => `${l.kind}|${chargeOfLine(l.description).charge}`;
  const touched = new Set(
    lines.filter((l) => chargeOfLine(l.description).cancelled).map((l) => keyOf(l)),
  );
  const seen = new Set<string>();
  return lines.flatMap((l) => {
    const key = keyOf(l);
    if (!touched.has(key)) return [l];
    if (seen.has(key)) return [];
    seen.add(key);
    const amountMinor = lines
      .filter((x) => keyOf(x) === key)
      .reduce((a, x) => a + x.amountMinor, 0);
    return amountMinor === 0
      ? []
      : [{ ...l, description: chargeOfLine(l.description).charge, amountMinor }];
  });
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

export interface CancellationSettlement {
  /** Taken off the bill because the stay never began. */
  credits: ReturnType<typeof cancelledCharges>;
  /** What the guest owes all the same: the fee, a night that was slept, damage. */
  owedMinor: number;
  paidMinor: number;
  /** Goes back to the guest. */
  backMinor: number;
  /** Of that, what the payment service can send back by itself. */
  onlineMinor: number;
  /** Still to be paid by the guest: a fee larger than what they paid so far. */
  dueMinor: number;
}

/**
 * What a cancellation does to the money, worked out before anybody presses the button and again
 * when it happens, by the same sum (spec 08 §8.9, spec 10 §10.6). A stay that has begun keeps its
 * charges: which of them were used is for a person to say.
 */
export function cancellationSettlement(i: {
  lines: readonly FolioLine[];
  payments: readonly Payment[];
  feeMinor: number;
  begun: boolean;
}): CancellationSettlement {
  const credits = i.begun ? [] : cancelledCharges(i.lines);
  const owedMinor = sum(i.lines) + sum(credits) + i.feeMinor;
  const paidMinor = paidOf(i.payments);
  const backMinor = Math.max(0, paidMinor - Math.max(0, owedMinor));
  const onlineMinor = planRefund(i.payments, backMinor).online.reduce(
    (a, r) => a + r.amountMinor,
    0,
  );
  return {
    credits,
    owedMinor,
    paidMinor,
    backMinor,
    onlineMinor,
    dueMinor: Math.max(0, owedMinor - paidMinor),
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
