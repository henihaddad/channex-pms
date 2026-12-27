"use client";

import { useId, useOptimistic, useState, useTransition } from "react";
import { announce, FieldError } from "@/components/ui";
import { takeClosedAction } from "../calendars.actions";

/** Whether nights that the site only keeps closed are closed here too. Saves as it is changed. */
export function TakeClosed({
  linkId,
  propertyId,
  on,
  labels,
}: {
  linkId: string;
  propertyId: string;
  on: boolean;
  labels: { label: string; hint: string; saved: string; failed: string };
}) {
  const id = useId();
  const [shown, show] = useOptimistic(on);
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex items-start gap-2.5 text-sm">
      <input
        id={id}
        type="checkbox"
        checked={shown}
        disabled={pending}
        aria-describedby={`${id}-hint`}
        onChange={(e) => {
          const takeClosed = e.target.checked;
          setFailed(false);
          start(async () => {
            show(takeClosed);
            try {
              await takeClosedAction({ linkId, propertyId, takeClosed });
              announce(labels.saved);
            } catch {
              setFailed(true);
            }
          });
        }}
        className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
        data-testid="take-closed"
      />
      <div>
        <label htmlFor={id} className="font-medium">
          {labels.label}
        </label>
        <p id={`${id}-hint`} className="text-muted">
          {labels.hint}
        </p>
        {failed ? <FieldError>{labels.failed}</FieldError> : null}
      </div>
    </div>
  );
}
