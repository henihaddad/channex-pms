"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useLeft } from "@/components/left-work";
import Link from "@/components/link";
import { worksByLink } from "@pms/core";
import type { Team, TeamMember, TeamRole } from "@/server/team";
import { Button, Chip, Dialog, FieldError, Select, useToast } from "@/components/ui";
import {
  changeRoleAction,
  inviteAgainAction,
  removeMemberAction,
  withdrawInvitationAction,
} from "./members.actions";
import { written } from "@/lib/format";

/** The question on the screen: another role for somebody, or no access at all. */
type Asked = { who: TeamMember; role: TeamRole | null };

/** Everybody on the team, with the role in place and what it opens (spec 02 §2.2). */
export function People({ members, roles }: Pick<Team, "members" | "roles">) {
  const t = useTranslations("members");
  const router = useRouter();
  const leftWords = useLeft();
  const [toast, show] = useToast();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useTransition();
  const ask = (next: Asked | null) => {
    setError(null);
    setAsked(next);
  };
  const roleName = (key: string | null) => (key ? t(`roles.${key as TeamRole}`) : "—");
  // a link opens cleans or repairs, and nothing else (RBAC-13)
  const rolesFor = (m: TeamMember) => (m.link ? roles.filter(worksByLink) : roles);

  const answer = ({ who, role }: Asked) =>
    run(async () => {
      const r = role
        ? await changeRoleAction({ grantId: who.grantId, roleKey: role })
        : await removeMemberAction({ grantId: who.grantId });
      if (r.error !== undefined) {
        setError(r.error);
        return;
      }
      setAsked(null);
      const left = leftWords(r.left);
      show({
        text: [
          role
            ? t("changed", { name: who.name, role: roleName(role) })
            : t("removed", { name: who.name }),
          left,
        ]
          .filter(Boolean)
          .join(" "),
        ...(r.left.cleans > 0
          ? { action: { label: t("left.open"), run: () => router.push("/operations") } }
          : {}),
      });
    });

  return (
    <>
      <ul className="divide-y divide-border" data-testid="members">
        {members.map((m) => (
          <li
            key={m.grantId}
            data-member={m.email ?? m.name}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_15rem_6rem]"
          >
            <div className="col-span-2 min-w-0 sm:col-span-1">
              <p className="flex items-center gap-2 font-semibold text-foreground">
                <bdi className="truncate">{m.name}</bdi>
                {m.me ? <Chip size="sm">{t("you")}</Chip> : null}
              </p>
              {m.link ? (
                <p className="text-sm">
                  <Link href="/operations/crews#links" className="text-accent hover:underline">
                    {t("byLink")}
                  </Link>
                </p>
              ) : (
                <p className="truncate text-sm text-muted" dir="ltr">
                  <span className="block text-start">{m.email}</span>
                </p>
              )}
            </div>
            {m.mayChange && m.roleKey ? (
              <Select
                aria-label={t("roleOf", { name: m.name })}
                value={asked?.who.grantId === m.grantId && asked.role ? asked.role : m.roleKey}
                onChange={(v) => {
                  if (v !== m.roleKey) ask({ who: m, role: v as TeamRole });
                }}
                options={[...new Set<string>([...rolesFor(m), m.roleKey])].map((r) => ({
                  value: r,
                  label: roleName(r),
                }))}
                testId="member-role"
              />
            ) : (
              <p className="text-sm text-foreground">{roleName(m.roleKey)}</p>
            )}
            <div className="flex sm:justify-end">
              {m.mayRemove ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => ask({ who: m, role: null })}
                  aria-label={t("removeLabel", { name: m.name })}
                  data-testid="member-remove"
                >
                  {t("revoke")}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <Dialog
        open={asked !== null}
        onClose={() => ask(null)}
        testId="member-question"
        title={
          asked?.role
            ? t("changeTitle", { name: asked.who.name, role: roleName(asked.role) })
            : t("removeTitle", { name: asked?.who.name ?? "" })
        }
        footer={
          asked ? (
            <>
              <Button variant="secondary" onClick={() => ask(null)}>
                {asked.role ? t("keepRole") : t("removeCancel")}
              </Button>
              <Button
                variant={asked.role ? "primary" : "danger"}
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => answer(asked)}
                data-testid="member-answer"
              >
                {busy
                  ? t(asked.role ? "changing" : "removing")
                  : t(asked.role ? "changeConfirm" : "removeConfirm")}
              </Button>
            </>
          ) : null
        }
      >
        {asked ? (
          <div className="space-y-3 text-sm text-foreground">
            {asked.role ? (
              <>
                <p>{t(`about.${asked.role}`)}</p>
                <p className="text-muted">{t("workBack")}</p>
              </>
            ) : (
              <p>{t("removeBody", { name: asked.who.name })}</p>
            )}
            {error ? <FieldError>{error}</FieldError> : null}
          </div>
        ) : null}
      </Dialog>
      {toast}
    </>
  );
}

/** The invitations nobody has used: how long they still work, and a way to send or stop them. */
export function Invitations({ invitations }: Pick<Team, "invitations">) {
  const t = useTranslations("members");
  const locale = useLocale();
  const [toast, show] = useToast();
  const [busy, run] = useTransition();
  const act = (
    action: typeof inviteAgainAction | typeof withdrawInvitationAction,
    id: string,
    done: "sent" | "withdrawn",
  ) =>
    run(async () => {
      const r = await action({ id });
      show(
        r.error !== undefined
          ? { text: r.error, error: true }
          : { text: t(done, { email: r.email }) },
      );
    });
  return (
    <>
      <ul className="divide-y divide-border" data-testid="invitations">
        {invitations.map((i) => {
          const date = written(
            new Date(`${i.until}T12:00:00Z`),
            { day: "numeric", month: "long" },
            locale,
          );
          return (
            <li
              key={i.id}
              data-invitation={i.email}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
            >
              <div className="min-w-0 flex-1 basis-60">
                <p className="truncate font-semibold text-foreground" dir="ltr">
                  <span className="block text-start">{i.email}</span>
                </p>
                <p className="text-sm text-muted">
                  {i.roleKey ? t(`roles.${i.roleKey as TeamRole}`) : "—"} ·{" "}
                  <span className={i.over ? "text-warning-soft-foreground" : undefined}>
                    {t(i.over ? "over" : "until", { date })}
                  </span>
                </p>
              </div>
              {i.mine ? (
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    aria-label={t("againLabel", { email: i.email })}
                    onClick={() => act(inviteAgainAction, i.id, "sent")}
                    data-testid="invite-again"
                  >
                    {t("again")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    aria-label={t("withdrawLabel", { email: i.email })}
                    onClick={() => act(withdrawInvitationAction, i.id, "withdrawn")}
                    data-testid="invite-withdraw"
                  >
                    {t("withdraw")}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {toast}
    </>
  );
}
