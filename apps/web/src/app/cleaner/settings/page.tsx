import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { OtherOrgs } from "@/components/other-orgs";
import { Card, buttonClasses } from "@/components/ui";
import { LOCALES } from "@/i18n/request";
import { currentUserProfile, memberships } from "@/server/auth-flows";
import { myWork } from "@/server/my-work";
import { currentOrgId, currentSession } from "@/server/session";
import { PhoneSettings } from "./phone-settings";
import { SignOut } from "./sign-out";

export async function generateMetadata() {
  const t = await getTranslations("cleaner");
  return { title: t("settings.title") };
}

/** What reaches a cleaner or a technician, their language, and the way out (spec 08 §8.7). */
export default async function CleanerSettingsPage() {
  const session = await currentSession();
  if (!session) redirect("/login?next=/cleaner/settings");
  // whoever has no work on the phone page has a console with settings of its own
  if (!(await myWork())) redirect("/settings/notifications");
  const [t, tNav, me, orgs, orgId] = await Promise.all([
    getTranslations("cleaner"),
    getTranslations("nav"),
    currentUserProfile(session.userId),
    memberships(session.userId),
    currentOrgId(),
  ]);
  const wide = buttonClasses("outline", "md", undefined, true);
  return (
    <PhoneSettings languages={LOCALES}>
      <Card title={t("settings.account")} description={me ? <bdi>{me.name}</bdi> : undefined}>
        <div className="flex flex-col gap-2">
          <OtherOrgs
            orgs={orgs}
            current={orgId}
            label={(name) => tNav("openOrg", { name })}
            className={wide}
          />
          <SignOut className={wide}>{tNav("signOut")}</SignOut>
        </div>
      </Card>
    </PhoneSettings>
  );
}
