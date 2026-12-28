import type { BookingServiceLine, BookingTaxLine } from "../connectivity/port.js";

export interface NamedAmount {
  name: string;
  amountMinor: number;
}

/** How the total of a booking is put together, and what is said about it but not in it. */
export interface PriceMakeup {
  /** Booked with the nights and on top of their price: breakfast, cleaning. */
  services: NamedAmount[];
  /** Taxes the total adds to the nights. */
  taxes: NamedAmount[];
  /** Already inside the prices above: "includes VAT". */
  within: NamedAmount[];
  /** Not in the total: the guest pays it here, on top. */
  beside: NamedAmount[];
  /** Inside the price, and kept by the channel: it comes off what the channel pays us. */
  kept: NamedAmount[];
  /** The channel took it from the guest on top of the price and hands it on itself. */
  keptBeside: NamedAmount[];
  /** What no line explains: the total less the nights and the lines on top of them. */
  otherMinor: number;
}

const sum = (xs: readonly { amountMinor: number }[]): number =>
  xs.reduce((a, x) => a + x.amountMinor, 0);

/**
 * What a channel's lines mean for the price (docs: Bookings Collection › Taxes, Collected Taxes).
 * `is_inclusive` says whether a tax is in the price of the room, so a withheld tax only comes off our
 * money when it is: the 23.04 of city tax Booking.com takes beside a 200.00 night was never in the
 * 200.00. Whether the total holds the lines that are on top is not said for services, and nowhere
 * shown for taxes: the total itself tells, when it has room for them.
 */
export function priceMakeup(b: {
  totalMinor: number;
  nightsMinor: number;
  services: readonly BookingServiceLine[];
  taxes: readonly BookingTaxLine[];
}): PriceMakeup {
  const named = (x: { name: string; amount: number }): NamedAmount => ({
    name: x.name,
    amountMinor: x.amount,
  });
  let left = b.totalMinor - b.nightsMinor;
  /** The lines, when the total has room for them. */
  const inTotal = (xs: NamedAmount[]): NamedAmount[] | null => {
    const all = sum(xs);
    if (all <= 0 || all > left) return null;
    left -= all;
    return xs;
  };
  const services = b.services.map(named);
  const onTop = b.services.filter((x) => !x.isInclusive).map(named);
  const added = inTotal(services) ?? inTotal(onTop) ?? [];
  const own = b.taxes.filter((t) => !t.withheldByOta);
  const extra = own.filter((t) => !t.isInclusive).map(named);
  const taxes = inTotal(extra);
  const withheld = b.taxes.filter((t) => t.withheldByOta);
  return {
    services: added,
    taxes: taxes ?? [],
    within: own.filter((t) => t.isInclusive).map(named),
    beside: taxes ? [] : extra,
    kept: withheld.filter((t) => t.isInclusive).map(named),
    keptBeside: withheld.filter((t) => !t.isInclusive).map(named),
    otherMinor: left,
  };
}

/** What the channel keeps of the price besides its commission. */
export const keptMinor = (taxes: readonly BookingTaxLine[]): number =>
  taxes.reduce((a, t) => (t.withheldByOta && t.isInclusive ? a + t.amount : a), 0);
