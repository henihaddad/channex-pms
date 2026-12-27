import { LocalDate } from "../shared/local-date.js";

/** The price of a stay after its dates change (spec 08 §8.4). Amounts are minor units. */
export interface StayPrice {
  nightly: Record<string, number>;
  totalMinor: number;
  /** Nights the rate plan has no price for; they take this stay's own average night. */
  unpriced: string[];
  /** Nights the guest already had, at the price they agreed. */
  kept: number;
  /** Nights the change adds, at today's price. */
  added: number;
}

/**
 * A guest who extends keeps the price they agreed for the nights they already have, and pays
 * today's price for the new ones. A night nobody priced takes the average of the stay, so the
 * host sees a figure to correct and not a free night.
 */
export function priceStayChange(input: {
  before: Readonly<Record<string, number>>;
  from: string;
  to: string;
  rates: ReadonlyMap<string, number>;
}): StayPrice {
  const paid = Object.values(input.before);
  const average = paid.length > 0 ? Math.round(paid.reduce((a, b) => a + b, 0) / paid.length) : 0;
  const nightly: Record<string, number> = {};
  const unpriced: string[] = [];
  let kept = 0;
  let added = 0;
  const end = LocalDate.parse(input.to);
  for (let d = LocalDate.parse(input.from); d.isBefore(end); d = d.plusDays(1)) {
    const date = d.toString();
    const agreed = input.before[date];
    if (agreed !== undefined) {
      nightly[date] = agreed;
      kept++;
      continue;
    }
    added++;
    const rate = input.rates.get(date);
    if (rate === undefined) unpriced.push(date);
    nightly[date] = rate ?? average;
  }
  return {
    nightly,
    totalMinor: Object.values(nightly).reduce((a, b) => a + b, 0),
    unpriced,
    kept,
    added,
  };
}

/** Why the dates of a stay cannot be changed here, before any price or availability is looked at. */
export type StayFixed =
  /** Sold by a channel: the guest or the host changes it there and the change comes back. */
  | "channel"
  | "cancelled"
  /** The guest has left, or never came. */
  | "over"
  /** The guest is in the house: the check-out can move, the arrival is history. */
  | "arrived"
  /** One booking of several rooms: each room's dates are changed on its reservation. */
  | "several_rooms"
  | "no_room_type";

export function stayFixed(i: {
  direct: boolean;
  status: string;
  state: "expected" | "checked_in" | "checked_out" | "no_show";
  rooms: number;
  mapped: boolean;
  from: string;
  /** The arrival asked for. */
  newFrom: string;
}): StayFixed | null {
  if (i.status === "cancelled") return "cancelled";
  if (!i.direct) return "channel";
  if (i.state === "checked_out" || i.state === "no_show") return "over";
  if (i.rooms > 1) return "several_rooms";
  if (!i.mapped) return "no_room_type";
  if (i.state === "checked_in" && i.newFrom !== i.from) return "arrived";
  return null;
}
