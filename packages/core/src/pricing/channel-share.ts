import type { Money } from "../shared/money.js";
import type { ChannelKey } from "./defaults.js";

/**
 * What a channel keeps of a stay (spec 06 §6.6, persona: the `revenue_manager` and the
 * owner-operator), read from the commissions it reported on real bookings: a host's own share
 * depends on the contract, so no usual figure is assumed.
 */

/** The bookings a channel brought one property, and how much of them it kept. */
export interface ChannelSales {
  propertyId: string;
  channel: ChannelKey;
  bookings: number;
  paidMinor: number;
  keptMinor: number;
}

export interface KeptShare {
  bps: number;
  /** Bookings of this property say it, or those of all of them while it has too few. */
  from: "here" | "everywhere";
}

/** Fewer bookings than this say little about a contract. */
const ENOUGH = 3;

const share = (s: ChannelSales): number => Math.round((s.keptMinor * 10_000) / s.paidMinor);

/** The share this channel keeps at this property; null while there is too little to say. */
export function keptShare(
  sales: readonly ChannelSales[],
  propertyId: string,
  channel: ChannelKey,
): KeptShare | null {
  const all = sales.filter((s) => s.channel === channel && s.bookings > 0 && s.paidMinor > 0);
  const here = all.find((s) => s.propertyId === propertyId);
  if (here && here.bookings >= ENOUGH) return { bps: share(here), from: "here" };
  const bookings = all.reduce((n, s) => n + s.bookings, 0);
  if (bookings < ENOUGH) return null;
  // the places may sell in different currencies: their shares are averaged, never their amounts
  const weighed = all.reduce((n, s) => n + share(s) * s.bookings, 0);
  return { bps: Math.round(weighed / bookings), from: "everywhere" };
}

/** What is left of a price once the channel has kept its share. */
export const leftAfter = (price: Money, keptBps: number): Money =>
  price.multiply(10_000 - Math.min(keptBps, 10_000), 10_000, "half-up");
