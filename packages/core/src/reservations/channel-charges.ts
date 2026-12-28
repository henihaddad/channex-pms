import type { BookingServiceLine, BookingTaxLine } from "../connectivity/port.js";

/**
 * What a channel reports beside the price of the nights (docs: Bookings Collection › Booking Service,
 * Taxes, Collected Taxes), sorted by what it does to the money. A tax that is `isInclusive` is part of
 * the nights' price already; every other line comes on top of it.
 */
export interface ChannelCharges {
  /** Breakfast, parking, the cleaning, an extra guest: on top of the nights, and ours. */
  extrasMinor: number;
  /** The cleaning among them, which an owner may have agreed to get. */
  cleaningMinor: number;
  /** Tax on top that we collect and pay on. */
  taxOnTopMinor: number;
  /** Tax inside the price that reaches us with it. */
  taxInPriceMinor: number;
  /** Tax the channel takes out of the price: we never see it. */
  withheldMinor: number;
  /** Tax the channel pays itself and that is in none of our amounts (Booking.com's city tax). */
  channelPaysMinor: number;
}

const total = (lines: ReadonlyArray<{ amount: number }>): number =>
  lines.reduce((a, l) => a + l.amount, 0);

export function channelCharges(
  reported:
    | {
        services?: readonly BookingServiceLine[] | undefined;
        taxes?: readonly BookingTaxLine[] | undefined;
      }
    | null
    | undefined,
): ChannelCharges {
  const taxes = reported?.taxes ?? [];
  const ours = taxes.filter((t) => !t.withheldByOta);
  const theirs = taxes.filter((t) => t.withheldByOta);
  // a fee is reported among the taxes with the type `fee` (docs: Taxes › type); a cleaning is one
  // where the type is missing as well
  const fee = (t: BookingTaxLine) =>
    t.type === undefined ? /clean/i.test(t.name) : /^fee$/i.test(t.type);
  const extras = [...(reported?.services ?? []), ...ours.filter((t) => fee(t) && !t.isInclusive)];
  return {
    extrasMinor: total(extras),
    cleaningMinor: total(extras.filter((x) => /clean/i.test(x.name))),
    taxOnTopMinor: total(ours.filter((t) => !fee(t) && !t.isInclusive)),
    taxInPriceMinor: total(ours.filter((t) => !fee(t) && t.isInclusive)),
    withheldMinor: total(theirs.filter((t) => t.isInclusive)),
    channelPaysMinor: total(theirs.filter((t) => !t.isInclusive)),
  };
}
