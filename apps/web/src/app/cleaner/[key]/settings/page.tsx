import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LINK_LANGUAGES } from "@pms/core";
import { Card } from "@/components/ui";
import { currentLink } from "@/server/link";
import { PhoneSettings } from "../../settings/phone-settings";

export { generateMetadata } from "../../settings/page";

/** The settings of somebody with a link: what reaches them, their language, and what the link is. */
export default async function PersonalSettingsPage() {
  const link = await currentLink();
  if (!link) notFound();
  const t = await getTranslations("cleaner");
  return (
    <PhoneSettings languages={LINK_LANGUAGES}>
      <Card title={t("settings.link")} description={<bdi>{link.name}</bdi>}>
        <p className="text-sm text-muted">
          {t.rich("settings.linkNote", {
            org: () => <bdi className="font-medium">{link.orgName}</bdi>,
          })}
        </p>
      </Card>
    </PhoneSettings>
  );
}
