import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";

/** What the root layout already sends to every page; a nested provider replaces it, so keep it. */
const SHARED = ["system"] as const;

/**
 * Send more of the catalogue to the client components of one page, and only of that page: the
 * root layout sends four small namespaces on purpose (the whole catalogue is about 45 KB).
 */
export async function ClientMessages({
  namespaces,
  children,
}: {
  namespaces: readonly string[];
  children: ReactNode;
}) {
  const [locale, all] = await Promise.all([getLocale(), getMessages()]);
  const messages = Object.fromEntries(
    [...SHARED, ...namespaces].filter((k) => k in all).map((k) => [k, all[k]]),
  );
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}
