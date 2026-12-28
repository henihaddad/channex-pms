import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";

/** The editor, the chart and the switches run in the browser and need the section's own words. */
export default async function PriceRulesLayout({ children }: { children: ReactNode }) {
  const [locale, messages] = await Promise.all([getLocale(), getMessages()]);
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={{ system: messages.system, priceRules: messages.priceRules }}
    >
      {children}
    </NextIntlClientProvider>
  );
}
