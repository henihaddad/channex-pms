"use client";

import type React from "react";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { FieldError, Input, SubmitButton, Textarea } from "@/components/ui";
import { saveArrivalAction } from "./check-in.actions";

/** The hour they come. "I don't know yet" is an answer too, so nobody makes one up. */
export function ArrivalForm({
  time,
  unknown: wasUnknown,
  preferences,
  check,
  hint,
}: {
  time: string | null;
  unknown: boolean;
  preferences: string | null;
  check: boolean;
  hint: React.ReactNode;
}) {
  const t = useTranslations("checkIn");
  const [unknown, setUnknown] = useState(wasUnknown);
  const [missing, setMissing] = useState(check);
  return (
    <form
      action={saveArrivalAction}
      onSubmit={(e) => {
        const fd = new FormData(e.currentTarget);
        if (fd.has("unknown") || fd.get("arrivalTime")) return;
        e.preventDefault();
        setMissing(true);
        document.getElementById("arrivalTime")?.focus();
      }}
      className="flex flex-col gap-5"
      noValidate
    >
      <input type="hidden" name="step" value="arrival" />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="arrivalTime" className="text-sm font-semibold">
          {t("arrival.time")}
        </label>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <Input
            id="arrivalTime"
            name="arrivalTime"
            type="time"
            defaultValue={time ?? ""}
            disabled={unknown}
            aria-invalid={missing && !unknown ? true : undefined}
            aria-describedby={missing ? "arrivalTime-hint arrivalTime-err" : "arrivalTime-hint"}
            className="h-12 w-40 text-lg font-semibold tabular-nums"
          />
          <label className="inline-flex min-h-11 items-center gap-2.5 text-sm">
            <input
              type="checkbox"
              name="unknown"
              checked={unknown}
              onChange={(e) => setUnknown(e.target.checked)}
              className="h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
            />
            {t("arrival.unknown")}
          </label>
        </div>
        <p id="arrivalTime-hint" className="text-[13px] leading-relaxed text-muted">
          {hint}
        </p>
        {missing && !unknown ? (
          <FieldError id="arrivalTime-err">{t("arrival.missing")}</FieldError>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="preferences" className="text-sm font-semibold">
          {t("arrival.wishes")} <span className="font-normal text-muted">({t("optional")})</span>
        </label>
        <Textarea
          id="preferences"
          name="preferences"
          rows={3}
          maxLength={2000}
          defaultValue={preferences ?? ""}
          placeholder={t("arrival.wishesExample")}
          // each line in its own direction, and an empty box in the page's: `dir="auto"` makes it left to right
          className="text-base [unicode-bidi:plaintext] sm:text-sm"
        />
      </div>
      <SubmitButton
        size="lg"
        className="self-start max-sm:w-full"
        testId="save-precheckin"
        pendingLabel={t("saving")}
      >
        {t("saveNext")}
      </SubmitButton>
    </form>
  );
}
