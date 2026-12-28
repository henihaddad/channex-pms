"use client";

import { useActionState } from "react";
import { totpAction } from "../auth.actions";
import { Field, SubmitButton } from "@/components/ui";

export function TotpForm({
  labels,
  next = "",
  recovery = false,
}: {
  labels: { code: string; submit: string };
  /** The page to return to once the code is accepted. */
  next?: string;
  /** Letters as well as digits: the phone must not offer its number keys. */
  recovery?: boolean;
}) {
  const [state, action] = useActionState(totpAction, {});
  return (
    <form action={action} className="space-y-4">
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <Field
        label={labels.code}
        name="code"
        autoComplete={recovery ? "off" : "one-time-code"}
        inputMode={recovery ? "text" : "numeric"}
        spellCheck={false}
        placeholder={recovery ? "k7qm-2xne-…" : "123456"}
        error={state.error}
      />
      <SubmitButton fullWidth>{labels.submit}</SubmitButton>
    </form>
  );
}
