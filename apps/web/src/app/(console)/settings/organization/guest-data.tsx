"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { usePasswordAgain } from "@/components/password-again";
import { ConfirmSubmit, Description, KeptForm, Select } from "@/components/ui";
import { ASK_FIRST, useChange } from "@/components/use-change";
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
}: {
  /** What holds today; empty while nobody has decided. */
  now: string;
  usual: string;
  choices: Keeping[];
}) {
  const t = useTranslations("guests.keep");
  const { toast, change } = useChange();
  const [password, withPassword] = usePasswordAgain();
  // untouched it shows what holds, also after somebody else changed it
  const [picked, pick] = useState<string | null>(null);
  const value = picked ?? (now || usual);
  const choice = choices.find((c) => c.value === value) ?? choices[0]!;
  const save = () =>
    change(async () => {
      const answer = await withPassword(() => keepGuestsAction(choice.value));
      return answer.password ? ASK_FIRST : answer;
    }, t("saved"));
  return (
    <>
      {password}
      <KeptForm action={save} className="flex flex-col items-start gap-3">
        <div className="w-full max-w-xs">
          <Select
            label={t("label")}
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
        {choice.value === now ? null : (
          <ConfirmSubmit
            size="md"
            variant="primary"
            title={choice.sure.title}
            body={choice.sure.body}
            confirmLabel={t("save")}
            cancelLabel={t("cancel")}
            pendingLabel={t("saving")}
            testId="keep-guests"
          >
            {t("save")}
          </ConfirmSubmit>
        )}
      </KeptForm>
      {toast}
    </>
  );
}
