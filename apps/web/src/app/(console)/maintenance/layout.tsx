import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";

/** The forms run in the browser and need the page's own words. */
export default async function MaintenanceLayout({ children }: { children: ReactNode }) {
  const [locale, messages] = await Promise.all([getLocale(), getMessages()]);
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={{ system: messages.system, maintenance: messages.maintenance }}
    >
      {children}
    </NextIntlClientProvider>
  );
}
