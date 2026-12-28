"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import type { TeamRole } from "@/server/team";
import { Alert, Field, Select, SubmitButton } from "@/components/ui";
import { inviteMember } from "./members.actions";

/** Ask somebody to the team: where to write, what they will do, and in which language. */
export function InviteForm({
  roles,
  languages,
  locale,
}: {
  roles: readonly TeamRole[];
  languages: ReadonlyArray<{ value: string; label: string }>;
  locale: string;
}) {
  const t = useTranslations("members");
  const [state, action] = useActionState(inviteMember, {});
  const [typed, setTyped] = useState("");
  const [role, setRole] = useState<TeamRole>(
    roles.includes("property_manager") ? "property_manager" : roles[0]!,
  );
  return (
    <form
      action={(fd) => {
        setTyped(String(fd.get("email") ?? ""));
        action(fd);
      }}
      className="flex flex-col gap-4"
      data-testid="invite-form"
    >
      {state.error ? <Alert>{state.error}</Alert> : null}
      {state.sent ? <Alert tone="success">{state.sent}</Alert> : null}
      <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.8fr)]">
        <Field
          key={state.sent ?? "typing"}
          label={t("email")}
          name="email"
          type="email"
          autoComplete="off"
          spellCheck={false}
          // a refusal does not empty the form
          defaultValue={state.error ? typed : ""}
          required
        />
        <Select
          label={t("role")}
          name="roleKey"
          value={role}
          onChange={(v) => setRole(v as TeamRole)}
          options={roles.map((r) => ({ value: r, label: t(`roles.${r}`) }))}
          description={t(`about.${role}`)}
        />
        <Select
          label={t("language")}
          name="locale"
          defaultValue={locale}
          options={languages.map((l) => ({ ...l }))}
        />
      </div>
      <div>
        <SubmitButton>{t("send")}</SubmitButton>
      </div>
    </form>
  );
}
