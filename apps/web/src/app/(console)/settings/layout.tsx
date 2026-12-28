import type React from "react";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { opens, SETTINGS } from "@/lib/console-map";
import { myRights } from "@/server/my-rights";
import { SettingsNav } from "./settings-nav";

/**
 * Settings is one section (design board "Settings — Integrations"): the title once, the
 * settings pages in a sub-nav on the left, the page on the right. Only pages that open for whoever
 * is looking are listed (spec 02 §2.4a).
 */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const [t, ts, rights] = await Promise.all([
    getTranslations("nav"),
    getTranslations("settings"),
    myRights(),
  ]);
  const label: Record<(typeof SETTINGS)[number], string> = {
    "/settings/organization": t("organization"),
    "/settings/members": ts("team"),
    "/settings/billing": t("billing"),
    "/settings/integrations": t("integrations"),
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
          items={SETTINGS.filter((page) => opens(rights, page)).map((page) => ({
            href: page,
            label: label[page],
          }))}
        />
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
