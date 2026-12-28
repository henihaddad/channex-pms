"use client";

import { useActionState, useState } from "react";
import { Alert, ConfirmSubmit, Description, Select } from "@/components/ui";
import { keepGuestsAction } from "./organization.actions";

/** A choice, and what it does, in words. */
export interface Keeping {
  value: string;
  label: string;
  effect: string;
  /** What is asked before it is done. */
  sure: { title: string; body: string };
}

/**
 * For how long guests are kept (spec 08 GST-6, spec 13 §13.4). The choice says what it would do
 * tonight before anything is saved: what is erased here does not come back.
 */
export function GuestDataForm({
  now,
  usual,
  choices,
  words,
}: {
  /** What holds today; empty while nobody has decided. */
  now: string;
  usual: string;
  choices: Keeping[];
  words: Record<"label" | "save" | "saving" | "keep", string>;
}) {
  const [answer, save] = useActionState(keepGuestsAction, {});
  // untouched it shows what holds, also after somebody else changed it
  const [picked, pick] = useState<string | null>(null);
  const value = picked ?? (now || usual);
  const choice = choices.find((c) => c.value === value) ?? choices[0]!;
  return (
    <form action={save} className="flex flex-col items-start gap-3">
      <div className="w-full max-w-xs">
        <Select
          label={words.label}
          name="kept"
          value={choice.value}
          onChange={pick}
          options={choices.map((c) => ({ value: c.value, label: c.label }))}
          testId="guests-kept"
        />
      </div>
      <Description aria-live="polite" data-testid="keep-effect">
        {choice.effect}
      </Description>
      {answer.error ? <Alert>{answer.error}</Alert> : null}
      {answer.saved && choice.value === now ? (
        <Alert tone="success" data-testid="keep-saved">
          {answer.saved}
        </Alert>
      ) : null}
      {choice.value === now ? null : (
        <ConfirmSubmit
          size="md"
          variant="primary"
          title={choice.sure.title}
          body={choice.sure.body}
          confirmLabel={words.save}
          cancelLabel={words.keep}
          pendingLabel={words.saving}
          password
          testId="keep-guests"
        >
          {words.save}
        </ConfirmSubmit>
      )}
    </form>
  );
}
