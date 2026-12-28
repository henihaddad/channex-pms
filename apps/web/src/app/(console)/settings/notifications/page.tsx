import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { loadNoticeChoices } from "@/app/notices.actions";
import { ClientMessages } from "@/components/client-messages";
import { NoticeSettings } from "@/components/notices/settings";
import { SectionTitle } from "@/components/ui";
import { guard } from "@/server/guard";
import { myHome } from "@/server/home";

export async function generateMetadata() {
  const t = await getTranslations("noticeSettings");
  return { title: t("title") };
}

/** What reaches one person, on which device and when (spec 09 §9.11). Persona: everybody on the team. */
export default async function NotificationSettingsPage() {
  if ((await myHome()) === "/cleaner") redirect("/cleaner/settings");
  const [t, { choices, nowIso }] = await Promise.all([
    getTranslations("noticeSettings"),
    guard(() => loadNoticeChoices()),
  ]);
  return (
    <ClientMessages namespaces={["notices", "noticeSettings"]}>
      <div className="flex flex-col gap-5">
        <div className="space-y-1">
          <SectionTitle>{t("title")}</SectionTitle>
          <p className="max-w-prose text-sm text-muted">{t("lead")}</p>
        </div>
        <NoticeSettings choices={choices} nowIso={nowIso} />
      </div>
    </ClientMessages>
  );
}
