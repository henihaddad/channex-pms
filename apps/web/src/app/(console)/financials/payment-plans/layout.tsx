import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { PAYMENT_SENTENCE_KEYS } from "@/lib/payment-sentences";

/** The editor runs in the browser with the section's words, and shows the checkout's own sentences. */
export default async function PaymentPlansLayout({ children }: { children: ReactNode }) {
  const [locale, messages] = await Promise.all([getLocale(), getMessages()]);
  const book = messages.book as Record<string, unknown>;
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={{
        system: messages.system,
        paymentPlans: messages.paymentPlans,
        book: Object.fromEntries(
          PAYMENT_SENTENCE_KEYS.map((k) => [k, book[k]]),
        ) as typeof messages.book,
      }}
    >
      {children}
    </NextIntlClientProvider>
  );
}
