import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { setLocaleAction } from "@/app/(console)/shell.actions";
import { logoutAction } from "@/app/(auth)/auth.actions";
import { loadNoticeChoices } from "@/app/notices.actions";
import Link from "@/components/link";
import { NoticeSettings } from "@/components/notices/settings";
import { OtherOrgs } from "@/components/other-orgs";
import { Card, buttonClasses } from "@/components/ui";
import { LOCALES } from "@/i18n/request";
import { languageName } from "@/lib/format";
import { currentUserProfile, memberships } from "@/server/auth-flows";
import { guard } from "@/server/guard";
import { myWork } from "@/server/my-work";
import { currentOrgId, currentSession } from "@/server/session";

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
  const [t, tn, tNav, locale, me, orgs, orgId, { choices, nowIso }] = await Promise.all([
    getTranslations("cleaner"),
    getTranslations("noticeSettings"),
    getTranslations("nav"),
    getLocale(),
    currentUserProfile(session.userId),
    memberships(session.userId),
    currentOrgId(),
    guard(() => loadNoticeChoices()),
  ]);
  const wide = buttonClasses("outline", "md", undefined, true);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-5 bg-background p-3 pb-10 text-sm">
      <header className="flex min-h-11 items-center gap-2">
        <Link
          href="/cleaner"
          aria-label={t("settings.back")}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-default hover:bg-default/70"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="size-5 rtl:-scale-x-100"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m15 6-6 6 6 6" />
          </svg>
        </Link>
        <h1 className="text-lg font-bold">{t("settings.title")}</h1>
      </header>
      <section className="flex flex-col gap-3" aria-labelledby="my-notifications">
        <div>
          <h2 id="my-notifications" className="font-semibold">
            {tn("title")}
          </h2>
          <p className="text-muted">{tn("lead")}</p>
        </div>
        <NoticeSettings choices={choices} nowIso={nowIso} />
      </section>
      <Card title={tNav("language")}>
        <form action={setLocaleAction} className="flex flex-wrap gap-2">
          {LOCALES.map((l) => (
            <button
              key={l}
              type="submit"
              name="locale"
              value={l}
              aria-pressed={l === locale}
              className={buttonClasses(l === locale ? "soft" : "outline", "md")}
            >
              {languageName(l, l)}
            </button>
          ))}
        </form>
      </Card>
      <Card title={t("settings.account")} description={me ? <bdi>{me.name}</bdi> : undefined}>
        <div className="flex flex-col gap-2">
          <OtherOrgs
            orgs={orgs}
            current={orgId}
            label={(name) => tNav("openOrg", { name })}
            className={wide}
          />
          <form action={logoutAction}>
            <button type="submit" className={wide} data-testid="sign-out">
              {tNav("signOut")}
            </button>
          </form>
        </div>
      </Card>
    </main>
  );
}
