import type React from "react";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { myRights } from "@/server/my-rights";
import { opens, SETTINGS_PAGES } from "../nav";
import { SettingsNav } from "./settings-nav";

/**
 * Settings is one section (design board "Settings — Integrations"): the title once, the
 * settings pages in a sub-nav on the left, the page on the right. Only pages that exist, and that
 * the person can open, are listed; nothing here is a placeholder.
 */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const [t, ts, rights] = await Promise.all([
    getTranslations("nav"),
    getTranslations("settings"),
    myRights(),
  ]);
  const labels: Record<(typeof SETTINGS_PAGES)[number], string> = {
    "/settings/organization": t("organization"),
    "/settings/members": ts("team"),
    "/settings/notifications": ts("notifications"),
    "/settings/guest-emails": ts("guestEmails"),
    "/settings/billing": t("billing"),
    "/settings/integrations": t("integrations"),
    "/settings/assistant": ts("assistant"),
    "/settings/api": ts("api"),
    "/settings/plugins": ts("webhooks"),
    "/settings/audit": t("audit"),
    "/settings/support": t("support"),
  };
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("settings")} />
      <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <SettingsNav
          label={ts("pages")}
          items={SETTINGS_PAGES.filter((href) => opens(href, rights)).map((href) => ({
            href,
            label: labels[href],
          }))}
        />
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
