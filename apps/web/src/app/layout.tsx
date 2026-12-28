import type React from "react";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { isRtl } from "@/i18n/direction";
import { EarlyTyping } from "@/components/early-typing";
import "./globals.css";

// Self-hosted (BE-11: no third-party requests). Bricolage Grotesque for titles, Manrope for the interface.
const display = localFont({
  src: "./fonts/bricolage-grotesque-latin.woff2",
  variable: "--font-display",
  weight: "200 800",
  display: "swap",
});
const body = localFont({
  src: "./fonts/manrope-latin.woff2",
  variable: "--font-body",
  weight: "200 800",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "OTAbridge", template: "%s · OTAbridge" },
  description:
    "Property management and channel manager for people who manage properties for other people.",
};

/**
 * The only namespaces client components translate with `useTranslations`; everything else renders on
 * the server. Sending the whole catalogue (about 45 KB gzipped) on every page, the booking site
 * included, was the largest part of each payload.
 */
const CLIENT_NAMESPACES = ["apiKeys", "oauth", "system"] as const;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const all = await getMessages();
  const messages = Object.fromEntries(
    CLIENT_NAMESPACES.filter((k) => k in all).map((k) => [k, all[k]]),
  );
  return (
    <html
      lang={locale}
      dir={isRtl(locale) ? "rtl" : "ltr"}
      className={`light h-full antialiased ${display.variable} ${body.variable}`}
      data-theme="light"
    >
      <body className="min-h-full bg-background text-foreground">
        <EarlyTyping />
        <NextIntlClientProvider locale={locale} messages={messages}>
          {children}
        </NextIntlClientProvider>
        {/* the one polite live region `announce()` writes to (WCAG 4.1.3) */}
        <div id="pms-announcer" aria-live="polite" aria-atomic="true" className="sr-only" />
      </body>
    </html>
  );
}
