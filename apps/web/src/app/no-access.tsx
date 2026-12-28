import { getTranslations } from "next-intl/server";
import { firstSettings } from "./(console)/nav";
import { logoutAction } from "./(auth)/auth.actions";
import { OtherOrgs } from "@/components/other-orgs";
import { buttonClasses, LinkButton, SubmitButton } from "@/components/ui";
import { memberships } from "@/server/auth-flows";
import { homeOf, type Home } from "@/server/home";
import { myRights } from "@/server/my-rights";
import { currentOrgId, currentSession } from "@/server/session";

export async function generateMetadata() {
  const t = await getTranslations("system");
  return { title: t("forbiddenTitle") };
}

const BACK = {
  "/": "backToToday",
  "/owner": "backToPlaces",
  "/cleaner": "backToDay",
  "/settings/billing": "toBilling",
  "/settings": "toSettings",
} as const satisfies Record<Home, string>;

/**
 * Rendered with a 403 status by `forbidden()` (spec 02 RBAC-7: denied, never leaked). Inside of the
 * console and the owner portal their own frame, with its one `<main>`, stays around it.
 */
export default async function NoAccess() {
  const [t, rights, session, current] = await Promise.all([
    getTranslations("system"),
    myRights(),
    currentSession(),
    currentOrgId(),
  ]);
  const home = homeOf(rights);
  // somebody who left the team, or whose time on it is over: no page of this organization opens
  const nothing = home === "/settings" && !firstSettings(rights);
  const others = session ? await memberships(session.userId) : [];
  return (
    <div className="mx-auto flex max-w-lg flex-col gap-3 px-4 py-24">
      <h1 className="font-display text-2xl font-bold text-foreground">
        {t(nothing ? "noAccessTitle" : "forbiddenTitle")}
      </h1>
      <p className="text-sm leading-relaxed text-muted">
        {t(nothing ? "noAccessBody" : "forbiddenBody")}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {nothing ? null : <LinkButton href={home}>{t(BACK[home])}</LinkButton>}
        <OtherOrgs
          orgs={others}
          current={current}
          label={(name) => t("openOrg", { name })}
          className={buttonClasses("secondary")}
        />
        {nothing ? (
          <form action={logoutAction}>
            <SubmitButton variant="outline">{t("signOut")}</SubmitButton>
          </form>
        ) : null}
      </div>
    </div>
  );
}
