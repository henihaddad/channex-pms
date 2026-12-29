import {
  REDUCTION_ENDED,
  standardLine,
  type ChargedExtra,
  type ChargedFee,
  type NamedAmount,
  type Quote,
  type StayDiscount,
} from "@pms/core";
import { day, exactMoney, listed, money, share } from "./format";

/**
 * How the price of a direct stay reads, line by line, wherever it is shown: the booking site,
 * the checkout, the staff form, a change of dates (spec 10 §10.2, BE-1). The figures come from
 * `priceStay` in core; this only names them, in the reader's language (`stayPrice` strings).
 */

/** The `stayPrice` strings, from `useTranslations` or `getTranslations`. */
export type PriceWords = (key: string, values?: Record<string, string | number>) => string;

export interface Priced {
  currency: string;
  nights: number;
  /** The nights before the discount. */
  roomMinor: number;
  discount: StayDiscount | null;
  fees: readonly ChargedFee[];
  extras: readonly ChargedExtra[];
  vatMinor: number;
  vatIncluded: boolean;
  cityTaxMinor: number;
}

export interface PriceRow {
  key: string;
  label: string;
  minor: number;
}

/** "Cleaning fee", "Pet fee (2 × €15)", or the name the property gave it. */
export function feeLabel(f: ChargedFee, currency: string, t: PriceWords, locale: string): string {
  const name = f.kind === "other" ? (f.name ?? t("fee.other")) : t(`fee.${f.kind}`);
  return f.quantity > 1
    ? t("times", { name, count: f.quantity, price: money(f.unitMinor, currency, locale) })
    : name;
}

/** "Weekly discount (10%)", "Discount (DIRECT10)". */
export function discountLabel(d: StayDiscount, t: PriceWords, locale: string): string {
  if (d.kind === "code") return d.code ? t("discount.code", { code: d.code }) : t("discount.other");
  return d.bps === null
    ? t(`discount.${d.kind}`)
    : t("share", {
        name: t(`discount.${d.kind}`),
        percent: share(d.bps, locale),
      });
}

/** Everything between the nights and the total. A VAT the prices contain is a note, not a row. */
export function priceRows(p: Priced, t: PriceWords, locale: string): PriceRow[] {
  const { currency } = p;
  return [
    {
      key: "nights",
      label: t("nights", {
        nights: p.nights,
        price: money(Math.round(p.roomMinor / Math.max(1, p.nights)), currency, locale),
      }),
      minor: p.roomMinor,
    },
    ...(p.discount && p.discount.amountMinor > 0
      ? [
          {
            key: "discount",
            label: discountLabel(p.discount, t, locale),
            minor: -p.discount.amountMinor,
          },
        ]
      : []),
    ...p.fees.map((f) => ({
      key: `fee:${f.id}`,
      label: feeLabel(f, currency, t, locale),
      minor: f.amountMinor,
    })),
    ...p.extras.map((e) => ({
      key: `extra:${e.id}`,
      label: e.quantity > 1 ? `${e.name} × ${String(e.quantity)}` : e.name,
      minor: e.amountMinor,
    })),
    ...(p.vatMinor > 0 && !p.vatIncluded
      ? [{ key: "vat", label: t("vat"), minor: p.vatMinor }]
      : []),
    ...(p.cityTaxMinor > 0
      ? [{ key: "city_tax", label: t("cityTax"), minor: p.cityTaxMinor }]
      : []),
  ];
}

/** "Includes €22.00 of VAT", when the prices already contain it. */
export const vatNote = (
  p: Pick<Priced, "vatIncluded" | "vatMinor" | "currency">,
  t: PriceWords,
  locale: string,
): string | null =>
  p.vatIncluded && p.vatMinor > 0
    ? t("vatIncluded", { amount: exactMoney(p.vatMinor, p.currency, locale) })
    : null;

/** "Plus a damage deposit of €200.00, given back after the stay": beside the price, never in it. */
export const depositNote = (
  deposit: { amountMinor: number } | null,
  currency: string,
  t: PriceWords,
  locale: string,
): string | null =>
  deposit && t("deposit", { amount: exactMoney(deposit.amountMinor, currency, locale) });

/**
 * When the total is paid: today, on the days the property's payment plan says, and what is left for
 * the property. Nothing when it is all paid today or all on site, which one sentence says better.
 */
export function planRows(
  q: Pick<Quote, "dueNowMinor" | "later" | "onSiteMinor"> & Partial<Pick<Quote, "byHandMinor">>,
  t: PriceWords,
  locale: string,
): PriceRow[] {
  // taken from a card, or paid to the host by hand where no card can be charged: due today all the same
  const now = q.dueNowMinor + (q.byHandMinor ?? 0);
  const rows = [
    ...(now > 0 ? [{ key: "now", label: t("today"), minor: now }] : []),
    ...q.later.map((l, n) => ({
      key: `later:${String(n)}`,
      label: t("on", { date: day(l.dueOn, locale) }),
      minor: l.amountMinor,
    })),
    ...(q.onSiteMinor > 0 ? [{ key: "on_site", label: t("onSite"), minor: q.onSiteMinor }] : []),
  ];
  return rows.length > 1 || q.later.length > 0 ? rows : [];
}

/** Folio line kinds whose words are the product's own, and the string that says them. */
const LINE_WORDS: Record<string, string> = {
  cleaning_fee: "fee.cleaning",
  linen_fee: "fee.linen",
  pet_fee: "fee.pet",
  extra_guest_fee: "fee.extra_guest",
  tourist_tax: "cityTax",
  tax: "vat",
  cancellation_fee: "cancellationFee",
  no_show_fee: "noShowFee",
};

/**
 * A line of the bill in the reader's language, or in the words of whoever wrote it. One that
 * counts says what each costs: "Extra guests (9 × €12)".
 */
export function chargeLabel(
  line: { kind: string; description: string; amountMinor: number },
  currency: string,
  t: PriceWords,
  locale: string,
): string {
  const count = standardLine(line.kind, line.description);
  const word =
    line.kind !== "adjustment"
      ? LINE_WORDS[line.kind]
      : line.description === REDUCTION_ENDED
        ? "reductionEnded"
        : line.amountMinor < 0
          ? "nightsNotCharged"
          : "nightsChargedAgain";
  if (count === null || !word) return line.description;
  if (count === 1) return t(word);
  return line.amountMinor % count === 0
    ? t("times", {
        name: t(word),
        count,
        price: money(line.amountMinor / count, currency, locale),
      })
    : `${t(word)} × ${String(count)}`;
}

/** The name a channel gave a service or a tax, some in the writing of machines: "CLEANING_FEE". */
export const channelLine = (name: string): string =>
  name.replace(/[A-Z]+(?:_[A-Z]+)+/g, (code) => {
    const words = code.replaceAll("_", " ").toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  });

/** "City tax €4 and VAT (5%) €7.29"; what is part of the price without one of its own, by name only. */
export const namedAmounts = (
  lines: readonly NamedAmount[],
  currency: string,
  locale: string,
): string =>
  listed(
    lines.map((x) => {
      const name = channelLine(x.name);
      return x.amountMinor === 0 ? name : `${name} ${exactMoney(x.amountMinor, currency, locale)}`;
    }),
    locale,
  );
