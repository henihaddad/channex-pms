"use client";

import { useActionState, useRef, useState } from "react";
import {
  announce,
  Button,
  FieldError,
  Input,
  KeptForm,
  Label,
  SubmitButton,
  cn,
} from "@/components/ui";
import { setArrivalHourAction } from "../reservations.actions";

/**
 * When the guest is expected, on the check-in tile (spec 05 BK-12): as the channel, the guest or
 * somebody here said it last. Whoever answers the phone writes it down where they read it.
 */
export function ExpectedArrival({
  bookingId,
  propertyId,
  hour,
  can,
  words,
}: {
  bookingId: string;
  propertyId: string;
  hour: string | null;
  can: boolean;
  words: {
    /** "Arrives about 22:00", when anybody knows. */
    expected: string;
    /** Set when that is before the guest may check in. */
    early: string | null;
    ask: string;
    change: string;
    label: string;
    save: string;
    saving: string;
    cancel: string;
    saved: string;
  };
}) {
  const [open, setOpen] = useState(false);
  const returnFocus = useRef(false);
  const close = () => {
    returnFocus.current = true;
    setOpen(false);
  };
  const [answer, save] = useActionState(async (_: { error?: string }, fd: FormData) => {
    const said = await setArrivalHourAction(fd);
    if (!said.error) {
      announce(words.saved);
      close();
    }
    return said;
  }, {});

  if (!open)
    return (
      <span
        className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs"
        data-testid="expected-arrival"
      >
        {hour ? (
          <span className={cn("font-semibold", words.early && "text-warning")}>
            {words.expected}
            {words.early ? <span className="block font-normal">{words.early}</span> : null}
          </span>
        ) : null}
        {can ? (
          <button
            type="button"
            ref={(el) => {
              if (el && returnFocus.current) {
                returnFocus.current = false;
                el.focus();
              }
            }}
            onClick={() => setOpen(true)}
            className="text-start font-semibold text-accent underline pointer-coarse:min-h-8"
            data-testid="change-arrival"
          >
            {hour ? words.change : words.ask}
          </button>
        ) : null}
      </span>
    );
  return (
    <KeptForm
      action={save}
      className="mt-1 flex flex-col gap-2"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="propertyId" value={propertyId} />
      <Label htmlFor="arrival-hour" className="text-xs">
        {words.label}
      </Label>
      <Input
        id="arrival-hour"
        name="arrivalHour"
        type="time"
        autoFocus
        defaultValue={hour ?? ""}
        aria-invalid={answer.error ? true : undefined}
        aria-describedby={answer.error ? "arrival-hour-err" : undefined}
        className="h-9 px-2 tabular-nums"
      />
      {answer.error ? <FieldError id="arrival-hour-err">{answer.error}</FieldError> : null}
      <span className="flex flex-wrap gap-2">
        <SubmitButton size="sm" pendingLabel={words.saving} testId="save-arrival">
          {words.save}
        </SubmitButton>
        <Button size="sm" variant="ghost" onClick={close}>
          {words.cancel}
        </Button>
      </span>
    </KeptForm>
  );
}
