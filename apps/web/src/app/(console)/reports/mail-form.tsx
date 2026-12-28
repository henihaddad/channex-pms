"use client";

import { useActionState, useState } from "react";
import type { Cadence, ReportKey } from "@pms/core";
import { Alert, Field, FormRow, KeptForm, Select, SubmitButton } from "@/components/ui";
import type { MailAnswer } from "@/server/report-mails";

/**
 * Setting a report up to go out by itself (spec 11 §11.3; personas: portfolio manager, bookkeeper).
 * Under the choices it says in words what will be in the first one and when it goes out.
 */
export function MailForm({
  action,
  report,
  propertyId,
  email,
  usual,
  promises,
  labels,
}: {
  action: (prev: MailAnswer, fd: FormData) => Promise<MailAnswer>;
  report: ReportKey;
  propertyId: string | null;
  /** The reader's own address: most people set it up for themselves. */
  email: string;
  usual: Cadence;
  promises: Record<string, string>;
  labels: {
    to: string;
    toHint: string;
    when: string;
    cadence: Record<Cadence, string>;
    file: string;
    excel: string;
    csv: string;
    save: string;
    saving: string;
  };
}) {
  const [answer, act] = useActionState(action, {});
  const [when, setWhen] = useState<string>(usual);
  return (
    <KeptForm action={act} className="flex flex-col gap-4" data-testid="mail-form">
      <input type="hidden" name="report" value={report} />
      <input type="hidden" name="property" value={propertyId ?? ""} />
      <FormRow className="items-start">
        <Field
          label={labels.to}
          name="to"
          defaultValue={email}
          description={labels.toHint}
          error={answer.error}
          inputMode="email"
          spellCheck={false}
          autoComplete="off"
          className="sm:min-w-64 sm:flex-1"
          testId="mail-to"
        />
        <Select
          name="cadence"
          label={labels.when}
          value={when}
          onChange={setWhen}
          className="sm:w-48"
          testId="mail-when"
        >
          <option value="daily">{labels.cadence.daily}</option>
          <option value="weekly">{labels.cadence.weekly}</option>
          <option value="monthly">{labels.cadence.monthly}</option>
        </Select>
        <Select name="format" label={labels.file} className="sm:w-32">
          <option value="xlsx">{labels.excel}</option>
          <option value="csv">{labels.csv}</option>
        </Select>
      </FormRow>
      <p className="text-sm text-muted" aria-live="polite" data-testid="mail-promise">
        {promises[when]}
      </p>
      <div>
        <SubmitButton pendingLabel={labels.saving} testId="save-mail">
          {labels.save}
        </SubmitButton>
      </div>
      {answer.ok ? (
        <Alert tone="success" data-testid="mail-answer">
          {answer.ok}
        </Alert>
      ) : null}
    </KeptForm>
  );
}
