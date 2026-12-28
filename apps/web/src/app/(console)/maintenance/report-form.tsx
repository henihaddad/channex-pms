"use client";

import { useActionState, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Alert, Field, FormStack, Select, SubmitButton, TextareaField } from "@/components/ui";
import { submitKept } from "@/lib/submit-kept";
import type { RepairAnswer } from "@/server/maintenance";
import { reportRepairAction } from "./maintenance.actions";
import type { Choice } from "./repair-form";

/** A problem somebody saw or heard of: where, what, and how much it hurries. */
export function ReportForm({
  homes,
  severities,
  people,
  mayClose,
}: {
  homes: Choice[];
  severities: Choice[];
  people: Choice[] | null;
  /** Whether they may take nights off sale for it. */
  mayClose: boolean;
}) {
  const t = useTranslations("repairs");
  const [close, setClose] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // what was sent makes room for the next one; what was refused stays as it was typed
  const [answer, action] = useActionState(
    async (was: RepairAnswer | null, fd: FormData): Promise<RepairAnswer> => {
      const now = await reportRepairAction(was, fd);
      if (now.ok) {
        form.current?.reset();
        setClose(false);
      }
      return now;
    },
    null,
  );
  return (
    <form ref={form} action={action} onSubmit={submitKept(action)} data-testid="report-form">
      <FormStack>
        <Select id="repair-home" name="home" label={t("where")} options={homes} />
        <TextareaField name="what" label={t("what")} rows={3} maxLength={2000} required />
        <div className="grid grid-cols-2 items-start gap-3">
          <Select
            id="repair-severity"
            name="severity"
            label={t("howUrgent")}
            defaultValue="normal"
            options={severities}
          />
          <Field
            name="category"
            label={t("kind")}
            placeholder={t("kindSuch")}
            required={false}
            maxLength={60}
          />
        </div>
        {people ? (
          <Select
            id="repair-given-to"
            name="assigneeId"
            label={t("who")}
            options={[{ value: "", label: t("nobodyYet") }, ...people]}
          />
        ) : null}
        {mayClose ? (
          <div className="flex flex-col gap-3">
            <label className="flex cursor-pointer items-center gap-2.5 text-sm">
              <input
                type="checkbox"
                name="closeNights"
                checked={close}
                onChange={(e) => setClose(e.target.checked)}
                className="h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
              />
              {t("closeNights")}
            </label>
            {close ? (
              <Field
                name="nights"
                type="number"
                label={t("nights")}
                description={t("nightsHint")}
                defaultValue={3}
                min={1}
                max={365}
                inputMode="numeric"
              />
            ) : null}
          </div>
        ) : null}
        {answer && !answer.ok ? <Alert>{t(`problem.${answer.code}`)}</Alert> : null}
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton testId="report-repair" pendingLabel={t("sending")}>
            {t("report")}
          </SubmitButton>
          <p role="status" className="text-sm font-semibold text-success-soft-foreground">
            {answer?.ok ? t("reported") : null}
          </p>
        </div>
      </FormStack>
    </form>
  );
}
