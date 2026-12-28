import type { getTranslations } from "next-intl/server";
import { firstOfMonth, Money, type QuoteDiscount } from "@pms/core";
import type { GalleryWords } from "@/components/gallery";
import { percentBps, signed } from "@/lib/format";

export type BookT = Awaited<ReturnType<typeof getTranslations<"book">>>;

/** The search pill's labels, shared by the storefront and the property page. */
export function searchLabels(t: BookT) {
  return {
    dates: t("dates"),
    arrival: t("arrival"),
    departure: t("departure"),
    guests: t("guests"),
    adults: t("adults"),
    children: t("children"),
    promo: t("promo"),
    optional: t("optional"),
    search: t("search"),
    attributes: t("attributes"),
    adultCount: (n: number) => t("adultCount", { count: n }),
    childCount: (n: number) => t("childCount", { count: n }),
  };
}

/** What the photos of a place say to a screen reader and on their buttons. */
export const galleryWords = (t: BookT, count: number): GalleryWords => ({
  all: t("allPhotos", { count }),
  nth: t("photoNth", { n: "{n}", total: "{total}" }),
  close: t("photosClose"),
  next: t("photosNext"),
  previous: t("photosPrevious"),
});

/** "10% off for a week or more", "Code SUMMER": why the price is lower, in the guest's words (BE-12). */
export function discountLabel(
  t: BookT,
  d: Pick<QuoteDiscount, "kind" | "bps"> | null | undefined,
  locale: string,
  code: string | null = null,
): string {
  if (d?.kind === "promo") return code ? t("off.code", { code }) : t("discount");
  if (!d || d.bps === null) return t("discount");
  return t(`off.${d.kind}`, { percent: percentBps(d.bps, locale) });
}

/** "14–17 November", "28 November – 2 December": a stay as a heading reads it. */
export function stayRange(arrival: string, departure: string, locale = "en"): string {
  const f = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const text = f.formatRange(
    new Date(`${arrival.slice(0, 10)}T00:00:00Z`),
    new Date(`${departure.slice(0, 10)}T00:00:00Z`),
  );
  return firstOfMonth(text, locale);
}

/**
 * Line items read to the minor unit ("€330.00", "330,00 €", "¥12,000"), as a receipt does: the
 * locale's currency format with every decimal the currency has (ISO 4217 exponent).
 */
export function money2(minor: number, currency: string, locale: string): string {
  const code = currency.toUpperCase();
  const exp = Money.exponent(code);
  const n = new Intl.NumberFormat(locale === "en" ? "en-GB" : locale, {
    style: "currency",
    currency: code,
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(Math.abs(minor) / 10 ** exp);
  return minor < 0 ? signed("−", n, locale) : n;
}
