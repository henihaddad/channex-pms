import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { NoticeCenter } from "@/components/notices/center";
import { SessionKeepAlive } from "@/components/session-keep-alive";
import { resolveLocale } from "@/i18n/request";
import { APP_ICONS } from "@/lib/app-icons";
import { through } from "@/lib/link";
import { cameByLink, currentLink } from "@/server/link";
import { bellOf } from "@/server/notices";
import { Visiting } from "./visiting";
import { PHONE_WORDS } from "./words";

/** On a phone's Home Screen this is an app of its own, under its own name and in its own language. */
export async function generateMetadata(): Promise<Metadata> {
  const [t, locale, byLink, link] = await Promise.all([
    getTranslations("cleaner"),
    resolveLocale(),
    cameByLink(),
    currentLink(),
  ]);
  const app = (manifest: string, title: string): Metadata => ({
    manifest,
    appleWebApp: { capable: true, title, statusBarStyle: "default" },
    icons: APP_ICONS,
  });
  if (!byLink) return app(`/cleaner.${locale}.webmanifest`, t("title"));
  return {
    // two companies are two links and two apps: each goes by the name of its company
    ...(link ? app(`${through(link.key, "/cleaner")}/app.webmanifest`, link.orgName) : {}),
    // the address is the key: no search engine keeps it, and no other site is told it
    robots: { index: false, follow: false },
    referrer: "same-origin",
  };
}

/**
 * The phone pages of whoever cleans or repairs: their day, and what reaches them (spec 08 §8.7).
 * Somebody with a link of their own has the same ones below it (§8.7a).
 */
export default async function CleanerLayout({ children }: { children: ReactNode }) {
  const [bell, link, byLink] = await Promise.all([bellOf(), currentLink(), cameByLink()]);
  return (
    <>
      {byLink ? null : <SessionKeepAlive />}
      {link?.visited ? <Visiting name={link.name} /> : null}
      <ClientMessages namespaces={PHONE_WORDS}>
        {bell ? (
          <NoticeCenter me={bell.me} initial={bell.unseen}>
            {children}
          </NoticeCenter>
        ) : (
          children
        )}
      </ClientMessages>
    </>
  );
}
