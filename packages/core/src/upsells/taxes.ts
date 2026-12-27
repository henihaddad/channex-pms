import type { TaxRules } from "../booking-engine/types.js";
import type { OfferPrice, StayTaxes } from "./types.js";

const NONE: TaxRules = { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null };

/** City tax for the nights that are added: a city that taxes seven nights taxes no eighth. */
function cityTax(taxes: StayTaxes | null, nights: number, added: number): number {
  const r = taxes?.rules ?? NONE;
  const cap = r.cityTaxMaxNights;
  const taxed = (n: number) => (cap === null ? n : Math.min(n, cap));
  return (
    r.cityTaxPerPersonNightMinor * (taxes?.adults ?? 0) * (taxed(nights + added) - taxed(nights))
  );
}

/**
 * What the guest pays for something bought after the booking, with the taxes the booking page
 * would have added (spec 10 §10.5). The price a guest reads is the price on the bill.
 */
export function withTaxes(
  netMinor: number,
  taxes: StayTaxes | null,
  stay: { nights: number; added: number } = { nights: 0, added: 0 },
): OfferPrice {
  const vatMinor = Math.round((netMinor * (taxes?.rules.vatBps ?? 0)) / 10_000);
  const cityTaxMinor = cityTax(taxes, stay.nights, stay.added);
  return { minor: netMinor + vatMinor + cityTaxMinor, vatMinor, cityTaxMinor };
}

/** The other way round: the taxes inside a sum the host named for all of it. */
export function outOfTotal(
  minor: number,
  taxes: StayTaxes | null,
  stay: { nights: number; added: number } = { nights: 0, added: 0 },
): OfferPrice {
  const cityTaxMinor = Math.min(minor, cityTax(taxes, stay.nights, stay.added));
  const rest = minor - cityTaxMinor;
  const net = Math.round((rest * 10_000) / (10_000 + (taxes?.rules.vatBps ?? 0)));
  return { minor, vatMinor: rest - net, cityTaxMinor };
}
