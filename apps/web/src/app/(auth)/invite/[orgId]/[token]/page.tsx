import { getTranslations } from "next-intl/server";
import Link from "@/components/link";
import { readInvitation } from "@/server/auth-flows";
import { AuthCard, AuthFootnote, authLinkClass } from "../../../auth-card";
import { InviteForm } from "./invite-form";

export async function generateMetadata() {
  const t = await getTranslations("auth");
  return { title: t("acceptInvite"), robots: { index: false, follow: false } };
}

/**
 * An invitation says who it is from and as what before it asks for anything, and one that has been
 * used or has run out says that. Only somebody new chooses a password here: an account that exists is
 * signed in to as always (spec 02 §2.6).
 */
export default async function InvitePage({
  params,
}: {
  params: Promise<{ orgId: string; token: string }>;
}) {
  const { orgId, token } = await params;
  const [invitation, t, m] = await Promise.all([
    readInvitation(orgId, token),
    getTranslations("auth"),
    getTranslations("members"),
  ]);
  const toSignIn = (
    <Link className={authLinkClass} href="/login">
      {t("signIn")}
    </Link>
  );
  if (!invitation)
    return (
      <AuthCard title={t("inviteOver")}>
        <p className="-mt-2 text-sm text-muted">{t("inviteOverHint")}</p>
        <AuthFootnote>{toSignIn}</AuthFootnote>
      </AuthCard>
    );
  const role = invitation.roleKey;
  return (
    <AuthCard title={t("inviteTitle", { org: invitation.org })}>
      <dl
        className="-mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm"
        data-testid="invitation"
      >
        {role && m.has(`roles.${role}`) ? (
          <>
            <dt className="text-muted">{t("inviteRole")}</dt>
            <dd className="font-medium text-foreground">{m(`roles.${role}`)}</dd>
          </>
        ) : null}
        <dt className="text-muted">{t("inviteEmail")}</dt>
        <dd className="font-medium break-all text-foreground" dir="ltr">
          {invitation.email}
        </dd>
      </dl>
      {invitation.known ? <p className="text-sm text-muted">{t("inviteKnown")}</p> : null}
      <InviteForm
        orgId={orgId}
        token={token}
        email={invitation.email}
        known={invitation.known}
        labels={{
          name: t("name"),
          password: t("setPassword"),
          passwordHint: t("passwordHint"),
          submit: t("acceptInvite"),
        }}
      />
    </AuthCard>
  );
}
