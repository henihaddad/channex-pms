import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LINK_LANGUAGES } from "@pms/core";
import { Card } from "@/components/ui";
import { currentLink } from "@/server/link";
import { pageBehind } from "@/server/links";
import { myWork } from "@/server/my-work";
import { PhoneSettings } from "../../settings/phone-settings";
import { InCalendar } from "./in-calendar";

export { generateMetadata } from "../../settings/page";

/** The settings of somebody with a link: what reaches them, their language, and what the link is. */
export default async function PersonalSettingsPage() {
  const link = await currentLink();
  if (!link) notFound();
  const [t, work, page] = await Promise.all([
    getTranslations("cleaner"),
    myWork(),
    pageBehind(link.key),
  ]);
  return (
    <PhoneSettings languages={LINK_LANGUAGES}>
      {work?.cleans ? <InCalendar address={`${page}/calendar.ics`} /> : null}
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
