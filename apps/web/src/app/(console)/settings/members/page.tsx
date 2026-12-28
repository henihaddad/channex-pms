import { getTranslations } from "next-intl/server";
import Link from "@/components/link";
import {
  Card,
  Chip,
  ConfirmSubmit,
  EmptyState,
  SectionTitle,
  TBody,
  THead,
  Table,
  Td,
  Th,
  Tr,
} from "@/components/ui";
import { guard } from "@/server/guard";
import { myButtons, myRights } from "@/server/my-rights";
import { inviteMember, listMembers, listPendingInvitations, revokeMember } from "./members.actions";
import { InviteForm } from "./invite-form";
import { SYSTEM_ROLES } from "@pms/authz";

export async function generateMetadata() {
  const t = await getTranslations("members");
  return { title: t("title") };
}

/**
 * Team & roles (spec 02 §2.3): who can sign in, with which role, and what that role sees. Persona:
 * the org owner. A property owner is not on this list of roles: their access belongs to one of the
 * owners and is given on that owner's page.
 */
export default async function MembersPage() {
  const t = await getTranslations("members");
  const [[members, pending], rights, can] = await Promise.all([
    guard(() => Promise.all([listMembers(), listPendingInvitations()])),
    myRights(),
    myButtons(),
  ]);
  // only an owner of the organization makes or removes one (RBAC-11), and only they hold this right
  const isOwner = rights.may("org:delete");
  const roles = SYSTEM_ROLES.filter((r) => r !== "owner" && (r !== "org_owner" || isOwner));
  const role = (key: string | null) =>
    key && t.has(`roles.${key}`) ? t(`roles.${key}`) : (key ?? "—");
  return (
    <div className="space-y-6">
      <SectionTitle>{t("title")}</SectionTitle>
      {can(inviteMember) ? (
        <Card title={t("invite")}>
          <InviteForm
            roles={roles.map((r) => ({ value: r, label: role(r), hint: t(`roleHints.${r}`) }))}
            labels={{
              email: t("email"),
              role: t("role"),
              submit: t("invite"),
              pending: t("inviting"),
            }}
          />
          <p className="mt-3 text-sm text-muted">
            {t("ownersElsewhere")}{" "}
            <Link href="/owners" className="font-semibold text-accent hover:underline">
              {t("toOwners")}
            </Link>
          </p>
        </Card>
      ) : null}
      <Card>
        {members.length <= 1 ? (
          <EmptyState title={t("empty")} description={t("emptyHint")} />
        ) : null}
        {members.length > 0 ? (
          <Table data-testid="members">
            <THead>
              <Tr>
                <Th>{t("colName")}</Th>
                <Th>{t("colEmail")}</Th>
                <Th>{t("role")}</Th>
                <Th className="text-end">
                  <span className="sr-only">{t("colActions")}</span>
                </Th>
              </Tr>
            </THead>
            <TBody>
              {members.map((m) => (
                <Tr key={m.grantId}>
                  <Td>
                    <span className="flex flex-wrap items-center gap-2">
                      <bdi>{m.name}</bdi>
                      {m.twoStep ? (
                        <Chip size="sm" color="success">
                          {t("twoStep")}
                        </Chip>
                      ) : null}
                    </span>
                  </Td>
                  <Td>{m.email}</Td>
                  <Td>{role(m.roleKey)}</Td>
                  <Td className="text-end">
                    {can(revokeMember) && (m.roleKey !== "org_owner" || isOwner) ? (
                      <form action={revokeMember}>
                        <input type="hidden" name="grantId" value={m.grantId} />
                        <ConfirmSubmit
                          title={t("removeTitle", { name: m.name })}
                          body={t("removeBody", { name: m.name })}
                          confirmLabel={t("removeConfirm")}
                          cancelLabel={t("removeCancel")}
                          pendingLabel={t("removing")}
                          aria-label={t("removeLabel", { name: m.name })}
                          testId="revoke-member"
                        >
                          {t("revoke")}
                        </ConfirmSubmit>
                      </form>
                    ) : null}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        ) : null}
      </Card>
      {pending.length > 0 ? (
        <Card title={t("pending")}>
          <ul className="text-sm text-foreground">
            {pending.map((p) => (
              <li key={p.id}>
                {p.email} · {role(p.roleKey)}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
