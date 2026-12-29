"use client";

import { useActionState, type ComponentProps } from "react";
import { Alert, KeptForm } from "./ui";

/** What the action of such a form answers: it is done, or why not, in the words of whoever asked. */
export interface FormAnswer {
  saved?: true;
  error?: string;
}

/**
 * A form with fields the server may refuse, such as an amount nobody can read: the reason stands at
 * its end and everything typed is still there. Once it is saved, the fields show what is kept now.
 */
export function CheckedForm({
  action,
  children,
  ...rest
}: Omit<ComponentProps<typeof KeptForm>, "action" | "done"> & {
  action: (before: FormAnswer, fd: FormData) => Promise<FormAnswer>;
}) {
  const [answer, send] = useActionState(action, {});
  return (
    <KeptForm {...rest} action={send} done={answer.saved && answer}>
      {children}
      {answer.error ? (
        <Alert tone="error" className="col-span-full" data-testid="form-refused">
          {answer.error}
        </Alert>
      ) : null}
    </KeptForm>
  );
}
