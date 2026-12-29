import type { BookingServiceLine, BookingTaxLine } from "../connectivity/port.js";

/**
 * What a channel reports beside the price of the nights (docs: Bookings Collection › Booking Service,
 * Taxes, Collected Taxes).
 */
export interface ChannelReport {
  services?: readonly BookingServiceLine[] | undefined;
  taxes?: readonly BookingTaxLine[] | undefined;
}
type Line = Pick<BookingServiceLine, "name" | "amount" | "isInclusive">;

/** The lines of a channel, sorted by what they do to the money. */
function sorted(reported: ChannelReport | null | undefined) {
  const taxes = reported?.taxes ?? [];
  const ours = taxes.filter((t) => !t.withheldByOta);
  const theirs = taxes.filter((t) => t.withheldByOta);
  // a fee is reported among the taxes with the type `fee` (docs: Taxes › type); a cleaning is one
  // where the type is missing as well
  const fee = (t: BookingTaxLine) =>
    t.type === undefined ? /clean/i.test(t.name) : /^fee$/i.test(t.type);
  const extras: Line[] = [
    ...(reported?.services ?? []),
    ...ours.filter((t) => fee(t) && !t.isInclusive),
  ];
  return {
    extras,
    feesInPrice: ours.filter((t) => fee(t) && t.isInclusive),
    taxOnTop: ours.filter((t) => !fee(t) && !t.isInclusive),
    taxInPrice: ours.filter((t) => !fee(t) && t.isInclusive),
    withheld: theirs.filter((t) => t.isInclusive),
    channelPays: theirs.filter((t) => !t.isInclusive),
  };
}

/**
 * Their sums. A tax that is `isInclusive` is part of the nights' price already; every other line
 * comes on top of it.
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

export function channelCharges(reported: ChannelReport | null | undefined): ChannelCharges {
  const s = sorted(reported);
  return {
    extrasMinor: total(s.extras),
    cleaningMinor: total(s.extras.filter((x) => /clean/i.test(x.name))),
    taxOnTopMinor: total(s.taxOnTop),
    taxInPriceMinor: total(s.taxInPrice),
    withheldMinor: total(s.withheld),
    channelPaysMinor: total(s.channelPays),
  };
}

export interface NamedAmount {
  name: string;
  amountMinor: number;
}

/** How the total of a channel's booking is put together, and what is said about it but not in it. */
export interface PriceMakeup {
  /** Booked with the nights and on top of their price: breakfast, the cleaning. */
  services: NamedAmount[];
  /** Taxes the total adds to the nights. */
  taxes: NamedAmount[];
  /** Inside the prices above: "includes VAT". Nothing is asked for a line of 0. */
  within: NamedAmount[];
  /** Not in the total: the guest pays it here, on top. */
  beside: NamedAmount[];
  /** Inside the price, and kept by the channel: it comes off what the channel pays us. */
  kept: NamedAmount[];
  /** The channel took it from the guest on top of the price and hands it on itself. */
  paidThere: NamedAmount[];
  /** What no line explains: the total less the nights and the lines on top of them. */
  otherMinor: number;
}

/** Lines of one name are one: two rooms with a city tax each. */
function named(lines: readonly Line[]): NamedAmount[] {
  const by = new Map<string, number>();
  for (const l of lines) by.set(l.name, (by.get(l.name) ?? 0) + l.amount);
  return [...by].map(([name, amountMinor]) => ({ name, amountMinor }));
}

/**
 * Whether the total holds the lines that are on top of the nights is not said for services, and
 * nowhere shown for taxes: the total itself tells, when it has room for them.
 */
export function priceMakeup(
  b: { totalMinor: number; nightsMinor: number },
  reported: ChannelReport | null | undefined,
): PriceMakeup {
  const s = sorted(reported);
  let left = b.totalMinor - b.nightsMinor;
  /** The lines, when the total has room for them. */
  const inTotal = (lines: readonly Line[]): readonly Line[] | null => {
    const all = total(lines);
    if (all <= 0 || all > left) return null;
    left -= all;
    return lines;
  };
  const paid = s.extras.filter((x) => x.amount !== 0);
  const onTop = paid.filter((x) => !x.isInclusive);
  const services = inTotal(paid) ?? inTotal(onTop) ?? [];
  const taxes = inTotal(s.taxOnTop);
  return {
    services: named(services),
    taxes: named(taxes ?? []),
    within: named([
      ...s.extras.filter((x) => x.amount === 0 || (x.isInclusive && !services.includes(x))),
      ...s.feesInPrice,
      ...s.taxInPrice,
    ]),
    beside: taxes ? [] : named(s.taxOnTop),
    kept: named(s.withheld),
    paidThere: named(s.channelPays),
    otherMinor: left,
  };
}
