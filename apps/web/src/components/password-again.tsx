"use client";

import {
  useId,
  useState,
  useTransition,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";
import { useTranslations } from "next-intl";
import { confirmPasswordAction } from "@/app/(auth)/auth.actions";
import { Button, Dialog, FieldError, Input, KeptForm, Label } from "@/components/ui";

/** An action's answer when the password has to be typed once more (`passwordNeeded`). */
export interface PasswordNeeded {
  password?: true;
}

/**
 * Money that moves asks for the password again when the last time is over five minutes ago
 * (spec 02 §2.6). The question comes up over what the person is doing; once it is answered the
 * same thing is sent again, so nothing typed is lost. Put the node beside the page's own dialogs,
 * never inside a form.
 */
export function usePasswordAgain(): [
  ReactNode,
  <R extends PasswordNeeded>(send: () => Promise<R>) => Promise<R>,
] {
  const [asking, setAsking] = useState<((yes: boolean) => void) | null>(null);
  const done = (yes: boolean) => {
    asking?.(yes);
    setAsking(null);
  };
  const run = async <R extends PasswordNeeded>(send: () => Promise<R>): Promise<R> => {
    const first = await send();
    if (!first.password) return first;
    const yes = await new Promise<boolean>((resolve) => setAsking(() => resolve));
    return yes ? send() : first;
  };
  return [<Ask key="password" open={asking !== null} onDone={done} />, run];
}

/**
 * A form for something sensitive, whose action answers with `passwordNeeded`: the password is asked
 * over the form and then what was filled in goes out. Sent away and back instead, a person finds
 * the page as it was, and takes a payout that never left for one that did.
 */
export function SensitiveForm({
  action,
  ...form
}: Omit<ComponentProps<typeof KeptForm>, "action"> & {
  action: (fd: FormData) => Promise<PasswordNeeded>;
}) {
  const [password, withPassword] = usePasswordAgain();
  const [, start] = useTransition();
  return (
    <>
      {password}
      <KeptForm
        {...form}
        action={(fd) =>
          start(async () => {
            await withPassword(() => action(fd));
          })
        }
      />
    </>
  );
}

function Ask({ open, onDone }: { open: boolean; onDone: (yes: boolean) => void }) {
  const t = useTranslations("system.password");
  return (
    <Dialog
      open={open}
      onClose={() => onDone(false)}
      title={t("title")}
      description={t("hint")}
      testId="password-again"
    >
      <PasswordForm onDone={onDone} />
    </Dialog>
  );
}

function PasswordForm({ onDone }: { onDone: (yes: boolean) => void }) {
  const t = useTranslations("system.password");
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  // a flag of its own, not a transition: what asked for the password is still running, and React
  // ends the transitions of a page together, so this one would stay pending after a wrong answer
  const [busy, setBusy] = useState(false);
  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const typed = new FormData(e.currentTarget);
    setBusy(true);
    const wrong = await confirmPasswordAction(typed).catch(() => t("failed"));
    setBusy(false);
    if (wrong === null) onDone(true);
    else setError(wrong);
  };
  return (
    <form onSubmit={(e) => void send(e)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>{t("label")}</Label>
        <Input
          id={id}
          name="password"
          type="password"
          required
          autoFocus
          autoComplete="current-password"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        <FieldError id={`${id}-error`}>{error}</FieldError>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => onDone(false)}>
          {t("cancel")}
        </Button>
        <Button
          type="submit"
          disabled={busy}
          aria-busy={busy || undefined}
          data-testid="password-confirm"
        >
          {t("confirm")}
        </Button>
      </div>
    </form>
  );
}
