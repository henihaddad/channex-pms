"use client";

import { useActionState } from "react";
import { KeptForm, SubmitButton, Textarea } from "@/components/ui";
import { setHowToPayAction } from "./plans.actions";

/** The host's own words on how to pay them; guests read them exactly as written. */
export function HowToPayForm({
  text,
  labels,
}: {
  text: string;
  labels: Record<"field" | "placeholder" | "save" | "saving" | "saved", string>;
}) {
  const [state, save] = useActionState(setHowToPayAction, { saved: 0 });
  return (
    <KeptForm action={save} password className="flex flex-col gap-3">
      <Textarea
        name="howToPay"
        aria-label={labels.field}
        defaultValue={text}
        placeholder={labels.placeholder}
        maxLength={2000}
        rows={5}
        data-testid="how-to-pay-text"
      />
      <div className="flex items-center gap-3">
        <SubmitButton variant="secondary" pendingLabel={labels.saving} testId="save-how-to-pay">
          {labels.save}
        </SubmitButton>
        <span role="status" className="text-sm text-success">
          {state.saved > 0 ? labels.saved : null}
        </span>
      </div>
    </KeptForm>
  );
}
