"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import type { AccountView } from "@pms/core";
import Link from "@/components/link";
import { Alert, Field, FormStack, SubmitButton } from "@/components/ui";
import { submitKept } from "@/lib/submit-kept";
import { passwordAction, renameAction } from "./account.actions";

export function NameForm({ name, email }: { name: string; email: string }) {
  const t = useTranslations("account.you");
  const [said, action] = useActionState(renameAction, null);
  return (
    <form onSubmit={submitKept(action)} action={action}>
      <FormStack>
        <Field
          label={t("name")}
          name="name"
          autoComplete="name"
          maxLength={120}
          defaultValue={name}
          error={said?.error}
        />
        <Field
          label={t("email")}
          name="email"
          type="email"
          readOnly
          defaultValue={email}
          description={t("emailHint")}
        />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton variant="secondary" testId="save-name">
            {t("save")}
          </SubmitButton>
          <p className="text-sm text-muted" role="status">
            {said?.done ? t("saved") : null}
          </p>
        </div>
      </FormStack>
    </form>
  );
}

/** The old password is asked for, except of somebody who has none or has just come through their mailbox. */
export function PasswordForm({ old, email }: { old: AccountView["oldPassword"]; email: string }) {
  const t = useTranslations("account.password");
  const [said, action] = useActionState(passwordAction, null);
  const about = (field: "old" | "next") => (said?.field === field ? said.error : undefined);
  return (
    <form action={action} data-testid="password-form">
      <FormStack>
        {said?.done ? (
          <Alert key={said.done} tone="success">
            {t("done")}
          </Alert>
        ) : null}
        {said?.error && !said.field ? <Alert>{said.error}</Alert> : null}
        {old === "asked" ? null : <p className="text-sm">{t(old)}</p>}
        {/* what a password manager keeps the new password under */}
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        {old === "asked" ? (
          <div className="flex flex-col gap-1.5">
            <Field
              label={t("old")}
              name="old"
              type="password"
              autoComplete="current-password"
              error={about("old")}
            />
            <Link
              href="/login?forgot=1"
              className="self-start text-sm font-medium text-accent hover:underline"
            >
              {t("forgot")}
            </Link>
          </div>
        ) : null}
        <Field
          label={t("next")}
          name="next"
          type="password"
          minLength={12}
          autoComplete="new-password"
          description={t("hint")}
          error={about("next")}
        />
        <div>
          <SubmitButton testId="save-password">
            {t(old === "asked" ? "change" : "choose")}
          </SubmitButton>
        </div>
      </FormStack>
    </form>
  );
}
