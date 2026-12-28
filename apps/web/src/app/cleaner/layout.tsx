import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { NoticeCenter } from "@/components/notices/center";
import { SessionKeepAlive } from "@/components/session-keep-alive";
import { resolveLocale } from "@/i18n/request";
import { APP_ICONS } from "@/lib/app-icons";
import { bellOf } from "@/server/notices";

/** On a phone's Home Screen this is an app of its own, under its own name and in its own language. */
export async function generateMetadata(): Promise<Metadata> {
  const [t, locale] = await Promise.all([getTranslations("cleaner"), resolveLocale()]);
  return {
    manifest: `/cleaner.${locale}.webmanifest`,
    appleWebApp: { capable: true, title: t("title"), statusBarStyle: "default" },
    icons: APP_ICONS,
  };
}

/** The phone pages of whoever cleans or repairs: their day, and what reaches them (spec 08 §8.7). */
export default async function CleanerLayout({ children }: { children: ReactNode }) {
  const bell = await bellOf();
  return (
    <>
      <SessionKeepAlive />
      <ClientMessages
        namespaces={[
          "cleaner",
          "notices",
          "noticeSettings",
          "operations.severity",
          "repairs.there",
        ]}
      >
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
