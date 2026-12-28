import { createTranslator } from "next-intl";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";

export const LOCALES = ["en", "fr", "ar"] as const;

type Say = ((key: string, values?: Record<string, string | number>) => string) & {
  has: (key: string) => boolean;
};

/** The product's own words in a test. A phrase that cannot be put together is a bug, so it throws. */
export const say = (namespace: string, locale: string = "en"): Say =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale] as unknown as typeof en,
    namespace: namespace as "priceRules",
    onError: (e) => {
      throw e;
    },
  }) as unknown as Say;
