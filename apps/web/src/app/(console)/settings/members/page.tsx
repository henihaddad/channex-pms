import { getLocale, getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { default as Link } from "@/components/link";
import { Card, SectionTitle } from "@/components/ui";
import { LOCALES } from "@/i18n/request";
import { languageName } from "@/lib/format";
import { guard } from "@/server/guard";
import { InviteForm } from "./invite-form";
import { loadTeam } from "./members.actions";
import { Invitations, People } from "./people";

export async function generateMetadata() {
  const t = await getTranslations("members");
  return { title: t("title") };
}

/** Team & roles (spec 02 §2.3): who can sign in, with which role. Persona: the org owner. */
export default async function MembersPage() {
  const [t, locale, team] = await Promise.all([
    getTranslations("members"),
    getLocale(),
    guard(() => loadTeam()),
  ]);
  const owners = (words: "ownersHint" | "ownerLogins") => (
    <p className="text-sm text-muted">
      {t.rich(words, {
        count: team.owners,
        link: (chunks) => (
          <Link href="/owners" className="font-semibold text-accent underline underline-offset-2">
            {chunks}
          </Link>
        ),
      })}
    </p>
  );
  return (
    <ClientMessages namespaces={["members"]}>
      <div className="space-y-6">
        <div className="space-y-1">
          <SectionTitle>{t("title")}</SectionTitle>
          <p className="max-w-prose text-sm text-muted">{t("intro")}</p>
        </div>
        {team.roles.length > 0 ? (
          <Card title={t("invite")}>
            <InviteForm
              roles={team.roles}
              locale={locale}
              languages={LOCALES.map((l) => ({ value: l, label: languageName(l, l) }))}
            />
          </Card>
        ) : null}
        {team.invitations.length > 0 ? (
          <Card title={t("pending")}>
            <Invitations invitations={team.invitations} />
          </Card>
        ) : null}
        <Card title={t("people")}>
          <People members={team.members} roles={team.roles} />
        </Card>
        {team.mayOpenOwners ? owners(team.owners > 0 ? "ownerLogins" : "ownersHint") : null}
      </div>
    </ClientMessages>
  );
}
