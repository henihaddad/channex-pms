"use client";

import { useActionState } from "react";
import { Alert, ConfirmSubmit } from "@/components/ui";
import { eraseGuestAction } from "../../guests.actions";

/** The last step of erasing (GST-6): what cannot be taken back is asked once more, with the password. */
export function EraseForm({
  id,
  words,
}: {
  id: string;
  words: Record<"go" | "title" | "body" | "keep" | "going", string>;
}) {
  const [answer, erase] = useActionState(eraseGuestAction, {});
  return (
    <form action={erase} className="flex flex-col items-start gap-3">
      <input type="hidden" name="guestId" value={id} />
      {answer.error ? <Alert>{answer.error}</Alert> : null}
      <ConfirmSubmit
        size="md"
        variant="danger"
        title={words.title}
        body={words.body}
        confirmLabel={words.go}
        cancelLabel={words.keep}
        pendingLabel={words.going}
        password
        testId="erase-for-good"
      >
        {words.go}
      </ConfirmSubmit>
    </form>
  );
}
