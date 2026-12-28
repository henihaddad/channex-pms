"use client";

import { useActionState } from "react";
import { ConfirmSubmit, FieldError } from "@/components/ui";
import { moveBackAction, type MoveState } from "./move.actions";

/** "Move back", asked once: the way out of a move nobody wanted (spec 08 §8.4b). */
export function MoveBack({
  bookingId,
  propertyId,
  labels,
}: {
  bookingId: string;
  propertyId: string;
  labels: { go: string; going: string; title: string; body: string; keep: string };
}) {
  const [state, action] = useActionState<MoveState, FormData>(moveBackAction, {});
  return (
    <form action={action} className="flex flex-col gap-1.5">
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="propertyId" value={propertyId} />
      <ConfirmSubmit
        variant="outline"
        confirmVariant="primary"
        size="sm"
        title={labels.title}
        body={labels.body}
        confirmLabel={labels.go}
        cancelLabel={labels.keep}
        pendingLabel={labels.going}
        testId="move-back"
      >
        {labels.go}
      </ConfirmSubmit>
      {state.error ? <FieldError>{state.error}</FieldError> : null}
    </form>
  );
}
