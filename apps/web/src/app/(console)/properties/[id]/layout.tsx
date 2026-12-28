import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { opens } from "@/lib/console-map";
import { myRights } from "@/server/my-rights";
import { TabsOverride } from "../tabs-override";

/**
 * One property's own pages as tabs under its title (design "Property"): Overview, Rooms &
 * rates, Guide, Pricing, Booking site, Photos, Rules & policies, Settings. Rooms, photos, rules
 * and settings are sections of the overview; the guide, pricing and the booking site are pages
 * of their own.
 */
export default async function PropertyLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [t, rights] = await Promise.all([getTranslations("properties.detailTabs"), myRights()]);
  const base = `/properties/${id}`;
  return (
    <TabsOverride
      ariaLabel={t("label")}
      items={[
        { href: base, label: t("overview"), exact: true },
        { href: `${base}#rooms`, label: t("rooms") },
        { href: `${base}/guide`, label: t("guide"), testId: "open-guide" },
        { href: `${base}/pricing`, label: t("pricing"), testId: "open-pricing" },
        { href: `${base}/booking-engine`, label: t("bookingSite") },
        { href: `${base}#photos`, label: t("photos") },
        { href: `${base}#rules`, label: t("rules") },
        { href: `${base}#settings`, label: t("settings") },
      ].filter((tab) => opens(rights, tab.href))}
    >
      {children}
    </TabsOverride>
  );
}
