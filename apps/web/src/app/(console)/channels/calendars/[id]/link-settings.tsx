"use client";

import { useActionState } from "react";
import { Alert, Checkbox, Field, KeptForm, SubmitButton } from "@/components/ui";
import type { CalendarLinkView } from "@/server/calendar-links";
import { saveLinkAction } from "../calendars.actions";
import { LinkIds } from "../parts";

/** What a link is called, and whether nights the site only keeps closed are closed here too. */
export function LinkSettings({
  link,
  labels,
}: {
  link: Pick<CalendarLinkView, "id" | "propertyId" | "name" | "takeClosed" | "tellsApart">;
  labels: Record<
    | "name"
    | "nameHint"
    | "takeClosed"
    | "takeClosedHint"
    | "sameWords"
    | "save"
    | "saving"
    | "saved",
    string
  >;
}) {
  const [state, action] = useActionState(saveLinkAction, {});
  return (
    <KeptForm action={action} className="flex flex-col items-start gap-4">
      <LinkIds link={link} />
      <Field
        label={labels.name}
        name="name"
        defaultValue={link.name}
        description={labels.nameHint}
        maxLength={80}
        testId="calendar-name"
      />
      {link.tellsApart === false ? (
        <>
          <input type="hidden" name="takeClosed" value={link.takeClosed ? "on" : "off"} />
          <p className="text-sm text-muted">{labels.sameWords}</p>
        </>
      ) : (
        <Checkbox
          name="takeClosed"
          defaultChecked={link.takeClosed}
          description={labels.takeClosedHint}
          testId="take-closed"
        >
          {labels.takeClosed}
        </Checkbox>
      )}
      <span className="flex flex-wrap items-center gap-3">
        <SubmitButton size="sm" pendingLabel={labels.saving} testId="save-calendar">
          {labels.save}
        </SubmitButton>
        {state.saved ? (
          <Alert tone="success" className="py-1.5">
            {labels.saved}
          </Alert>
        ) : null}
      </span>
    </KeptForm>
  );
}
