"use client";

import { useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { timeOfDay } from "@pms/core";
import { Button, FieldError, Input, Label, cn } from "@/components/ui";
import { useChange } from "@/components/use-change";
import { comesAt } from "@/lib/format";
import { setArrivalHourAction } from "./notes.actions";
import type { Stay } from "./notes";

/**
 * When the guest is expected, on the check-in tile (spec 05 BK-12): as the channel, the guest or
 * somebody here said it last. Whoever answers the phone writes it down where they read it. It agrees
 * nothing; an hour that is promised is agreed beside the hours of the stay.
 */
export function ExpectedArrival({
  stay,
  hour,
  early,
  can,
}: {
  stay: Stay;
  hour: string | null;
  /** Before the hour from which they may come. */
  early: boolean;
  can: boolean;
}) {
  const t = useTranslations("reservations.arrival");
  const { toast, busy, change } = useChange();
  const [open, setOpen] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const returnFocus = useRef(false);
  const close = () => {
    returnFocus.current = true;
    setUnreadable(false);
    setOpen(false);
  };
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // a browser without a clock to pick from hands over whatever was typed
    const typed = String(new FormData(e.currentTarget).get("hour")).trim();
    const said = timeOfDay(typed);
    if (typed !== "" && said === null) return setUnreadable(true);
    let was: string | null = null;
    change(
      async () => {
        was = await setArrivalHourAction({ ...stay, hour: said });
      },
      t("saved"),
      { done: close, back: () => setArrivalHourAction({ ...stay, hour: was }) },
    );
  };
  return (
    <div className="mt-1 text-xs" data-testid="expected-arrival">
      {open ? (
        <form
          onSubmit={save}
          className="flex flex-col gap-2"
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
          }}
        >
          <Label htmlFor="arrival-hour" className="text-xs">
            {t("label")}
          </Label>
          <Input
            id="arrival-hour"
            name="hour"
            type="time"
            autoFocus
            defaultValue={hour ?? ""}
            aria-invalid={unreadable ? true : undefined}
            aria-describedby={unreadable ? "arrival-hour-err" : undefined}
            className="h-9 px-2 tabular-nums"
          />
          {unreadable ? <FieldError id="arrival-hour-err">{t("unreadable")}</FieldError> : null}
          <span className="flex flex-wrap gap-1">
            <Button type="submit" size="sm" disabled={busy} data-testid="save-arrival">
              {busy ? t("saving") : t("save")}
            </Button>
            <Button size="sm" variant="ghost" className="px-2" disabled={busy} onClick={close}>
              {t("cancel")}
            </Button>
          </span>
        </form>
      ) : (
        <span className="flex flex-wrap items-baseline gap-x-2">
          {hour ? (
            <span className={cn("font-semibold", early && "text-warning")}>
              {t("expected", comesAt(hour))}
              {early ? <span className="block font-normal">{t("early")}</span> : null}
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
              {hour ? t("change") : t("ask")}
            </button>
          ) : null}
        </span>
      )}
      {toast}
    </div>
  );
}
