import type React from "react";
import { getTranslations } from "next-intl/server";
import Link from "@/components/link";
import { Facts } from "@/components/ui";
import { invitationDetails } from "@/server/auth-flows";
import { AuthCard, authLinkClass } from "../../../auth-card";
import { InviteForm } from "./invite-form";

type Params = Promise<{ orgId: string; token: string }>;

export async function generateMetadata({ params }: { params: Params }) {
  const { orgId, token } = await params;
  const [t, details] = await Promise.all([
    getTranslations("auth"),
    invitationDetails(orgId, token),
  ]);
  return { title: details ? t("joinTitle", { org: details.org }) : t("joinOverTitle") };
}

/** What an invitation leads to: whose team, which role, and as little to fill in as possible. */
export default async function InvitePage({ params }: { params: Params }) {
  const { orgId, token } = await params;
  const [t, roles, details] = await Promise.all([
    getTranslations("auth"),
    getTranslations("members.roles"),
    invitationDetails(orgId, token),
  ]);
  if (!details)
    return (
      <AuthCard title={t("joinOverTitle")}>
        <p className="text-sm leading-relaxed text-muted">{t("joinOver")}</p>
        <p className="text-sm">
          <Link href="/login" className={authLinkClass}>
            {t("signIn")}
          </Link>
        </p>
      </AuthCard>
    );
  const b = (chunks: React.ReactNode) => (
    <strong className="font-semibold text-foreground">
      <bdi>{chunks}</bdi>
    </strong>
  );
  const role = details.roleKey;
  return (
    <AuthCard title={t("joinTitle", { org: details.org })}>
      <p className="-mt-2 text-sm leading-relaxed text-muted">
        {details.by
          ? t.rich("joinBy", { name: details.by, org: details.org, b })
          : t.rich("joinByNobody", { org: details.org, b })}
      </p>
      <Facts
        className="max-sm:grid-cols-1 max-sm:gap-y-0 max-sm:[&_dd]:mb-2"
        items={[
          ...(role && roles.has(role as "viewer")
            ? [[t("joinRole"), roles(role as "viewer")] as [string, string]]
            : []),
          [
            t("joinEmail"),
            <span key="email" dir="ltr">
              {details.email}
            </span>,
          ],
        ]}
      />
      <InviteForm
        orgId={orgId}
        token={token}
        known={details.known}
        labels={{
          name: t("name"),
          password: details.byLink ? t("joinPasswordOptional") : t("joinPassword"),
          passwordHint: details.byLink ? t("joinPasswordOptionalHint") : t("passwordHint"),
          known: t("joinKnown"),
          submit: t("joinSubmit"),
        }}
      />
    </AuthCard>
  );
}
