import type { QuoteWords } from "@/components/quote-sums";
import { longMoment } from "@/lib/format";

type Say = (key: string, values?: Record<string, string | number>) => string;

/** What the pages about quotes say alike: `t` reads the namespace `quotes`. */
export const quoteWords = (t: Say, locale: string) => ({
  sums: (nights: number): QuoteWords => ({
    nights: t("sums.nights", { n: nights }),
    included: t("sums.included"),
    vat: t("sums.vat"),
    cityTax: t("sums.cityTax"),
    total: t("sums.total"),
    now: t("sums.now"),
    nothing: t("sums.nothing"),
    later: t("sums.later"),
    insteadOf: t("sums.insteadOf"),
  }),
  people: (adults: number, children: number): string =>
    [t("adults", { n: adults }), children > 0 ? t("children", { n: children }) : null]
      .filter(Boolean)
      .join(", "),
  /** "Sunday 4 October at 10:00", on the listing's clock. */
  moment: (iso: string, timeZone: string): string => longMoment(iso, timeZone, locale),
});
