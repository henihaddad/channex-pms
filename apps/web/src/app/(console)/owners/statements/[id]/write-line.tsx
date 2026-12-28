"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { Field, FieldError, Select, SubmitButton } from "@/components/ui";
import { submitKept } from "@/lib/submit-kept";
import { writeStatementLineAction } from "../../owners.actions";

/**
 * A line somebody of the team writes by hand (spec 17 STMT-10): on this draft, or on the next one
 * when this statement has gone out. The page gives the form a new key once a line stands, so it
 * opens empty again; what was refused stays as it was typed.
 */
export function WriteLine({
  statementId,
  currency,
  next,
}: {
  statementId: string;
  currency: string;
  next: boolean;
}) {
  const t = useTranslations("owners");
  const [refused, action, saving] = useActionState(writeStatementLineAction, null);
  const [side, setSide] = useState("owner");
  return (
    <details className="rounded-xl border border-border px-4 py-3" data-testid="write-line">
      <summary className="cursor-pointer text-sm font-semibold select-none">
        {next ? t("writeLineNext") : t("writeLine")}
      </summary>
      <form
        action={action}
        onSubmit={submitKept(action)}
        className="mt-3 flex flex-col gap-3"
        aria-describedby="write-line-hint"
      >
        <p id="write-line-hint" className="text-sm text-muted">
          {next ? t("writeLineNextHint") : t("writeLineHint")}
        </p>
        <input type="hidden" name="statementId" value={statementId} />
        <Field label={t("lineText")} name="text" maxLength={120} testId="line-text" />
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label={t("lineSide")}
            name="side"
            value={side}
            onChange={setSide}
            options={[
              { value: "owner", label: t("lineToOwner") },
              { value: "manager", label: t("lineFromOwner") },
            ]}
            testId="line-side"
          />
          <Field
            label={t("lineAmount", { currency })}
            name="amount"
            inputMode="decimal"
            testId="line-amount"
          />
        </div>
        {refused ? <FieldError>{t(`lineProblem.${refused}`)}</FieldError> : null}
        <div>
          <SubmitButton variant="secondary" disabled={saving} testId="add-line">
            {saving ? t("lineAdding") : t("lineAdd")}
          </SubmitButton>
        </div>
      </form>
    </details>
  );
}
