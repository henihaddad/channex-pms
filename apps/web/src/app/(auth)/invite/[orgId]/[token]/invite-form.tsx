"use client";

import { useActionState } from "react";
import { acceptInviteAction } from "../../../auth.actions";
import { Alert, Field, SubmitButton } from "@/components/ui";

/** Somebody new says who they are and chooses a password; somebody who has an account only accepts. */
export function InviteForm({
  orgId,
  token,
  email,
  known,
  labels,
}: {
  orgId: string;
  token: string;
  email: string;
  known: boolean;
  labels: { name: string; password: string; passwordHint: string; submit: string };
}) {
  const [state, action] = useActionState(acceptInviteAction, {});
  // the invitation names the email, so an email problem is about the invitation, not a field here
  const error = state.error ?? state.fieldErrors?.email;
  return (
    <form action={action} className="space-y-4">
      {error ? <Alert>{error}</Alert> : null}
      <input type="hidden" name="orgId" value={orgId} />
      <input type="hidden" name="token" value={token} />
      {known ? null : (
        <>
          <Field
            label={labels.name}
            name="name"
            autoComplete="name"
            defaultValue={state.values?.name}
            error={state.fieldErrors?.name}
          />
          {/* what a password manager keeps the password under */}
          <input
            type="email"
            autoComplete="username"
            value={email}
            readOnly
            hidden
            aria-hidden="true"
          />
          <Field
            label={labels.password}
            name="password"
            type="password"
            autoComplete="new-password"
            description={labels.passwordHint}
            error={state.fieldErrors?.password}
          />
        </>
      )}
      <SubmitButton fullWidth>{labels.submit}</SubmitButton>
    </form>
  );
}
