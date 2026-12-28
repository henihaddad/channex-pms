import { Id } from "../shared/id.js";
import { LocalDate } from "../shared/local-date.js";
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
 * What one payment row adds to what the guest has paid (spec 08 §8.9). There is one definition:
 * every balance, list, report and message goes through this or its SQL twin (`countsForSql` in
 * @pms/db). Money given back is a row of its own with a negative amount. A positive row marked
 * `refunded` is how a whole refund was kept before that: the money came and went, so it counts for
 * nothing. A deposit that is only held, a refund on its way and one that was refused moved nothing.
 */
export function countsFor(p: Pick<Payment, "state" | "amountMinor">): number {
  if (p.state === "captured") return p.amountMinor;
  if (p.state === "refunded") return Math.min(p.amountMinor, 0);
  return 0;
}

export function folioBalance(
  lines: readonly FolioLine[],
  payments: readonly Payment[],
): { chargesMinor: number; paidMinor: number; heldMinor: number; balanceMinor: number } {
  const chargesMinor = lines.reduce((a, l) => a + l.amountMinor, 0);
  const paidMinor = payments.reduce((a, p) => a + countsFor(p), 0);
  const heldMinor = payments
    .filter((p) => p.state === "held")
    .reduce((a, p) => a + p.amountMinor, 0);
  return { chargesMinor, paidMinor, heldMinor, balanceMinor: chargesMinor - paidMinor };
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

/** What a stay that comes to nothing leaves to pay. */
export interface StayEnding {
  /** What the property's policy asks for. */
  feeMinor: number;
  /** The most a fee can be: what the stay costs, less the nights that were slept and charged. */
  mostMinor: number;
  /** What stays on the bill whatever the fee is. */
  restMinor: number;
}

/**
 * The end of a stay that is cancelled, or whose guest never came (spec 08 §8.4, §8.10). The policy
 * speaks of the price after discounts, and nobody pays for a night twice: once slept, a night is on
 * the bill already and the fee can only be about the others.
 */
export function stayEnding(i: {
  policy: CancellationPolicy;
  today: string;
  arrival: string;
  /** What the room costs, discounts taken off. */
  priceMinor: number;
  firstNightMinor: number;
  /** Nights that are charged already and stay so. */
  spentMinor: number;
  restMinor: number;
}): StayEnding {
  const price = Math.max(0, i.priceMinor);
  const mostMinor = Math.max(0, price - i.spentMinor);
  const fee = cancellationFee(
    i.policy,
    {
      arrivalDate: i.arrival,
      totalMinor: price,
      firstNightMinor: Math.min(i.firstNightMinor, price),
    },
    i.today,
  );
  return { feeMinor: Math.min(fee, mostMinor), mostMinor, restMinor: i.restMinor };
}

/** Invoice numbers are gapless per property and year (a legal requirement in most of Europe). The store takes the row lock; this formats. */
export const invoiceNumber = (prefix: string, year: number, seq: number): string =>
  `${prefix}-${String(year)}-${String(seq).padStart(6, "0")}`;

/** A night as it stands on the bill: one line per room and night, whoever posts it. */
export const nightCharge = (n: {
  bookingRoomId: string;
  date: string;
  amountMinor: number;
  description: string;
}): Omit<FolioLine, "id"> & { postingKey: string } => ({
  kind: "room",
  description: `${n.description} ${n.date}`,
  date: n.date,
  amountMinor: n.amountMinor,
  postingKey: `room:${n.bookingRoomId}:${n.date}`,
});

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
    const line = nightCharge(n);
    if (input.existingPostingKeys.has(line.postingKey)) continue;
    postings.push({ bookingId: n.bookingId, line: { id: Id.next(), ...line } });
  }
  return { postings, flags: input.departedUnbalanced.filter((d) => d.balanceMinor !== 0) };
}
