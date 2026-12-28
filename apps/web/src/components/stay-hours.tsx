"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { agreeHoursAction } from "@/app/(console)/inbox/inbox.actions";
import { Alert, Button, Chip, Input, cn } from "@/components/ui";

/**
 * The hours of one stay (spec 09 §9.2a): the house times, or what was agreed with this guest. A
 * change here moves the cleaning, the door code and what the guest reads; nothing is sent.
 */
export function StayHours({
  propertyId,
  bookingId,
  checkIn,
  checkOut,
  house,
  readOnly = false,
  row = false,
}: {
  propertyId: string;
  bookingId: string;
  checkIn: string;
  checkOut: string;
  house: { checkIn: string; checkOut: string };
  readOnly?: boolean;
  /** On one line, where the page already shows the dates in large. */
  row?: boolean;
}) {
  const t = useTranslations("replies.hours");
  const [now, setNow] = useState({ checkIn, checkOut });
  const [draft, setDraft] = useState(now);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(false);
  const [busy, start] = useTransition();
  const agreedIn = now.checkIn !== house.checkIn;
  const agreedOut = now.checkOut !== house.checkOut;
  const save = (next: { checkIn: string; checkOut: string }) => {
    setError(false);
    start(async () => {
      try {
        await agreeHoursAction({
          propertyId,
          bookingId,
          checkIn: next.checkIn === house.checkIn ? null : next.checkIn,
          checkOut: next.checkOut === house.checkOut ? null : next.checkOut,
        });
        setNow(next);
        setDraft(next);
        setEditing(false);
      } catch {
        setError(true);
      }
    });
  };
  return (
    <section
      data-testid="stay-hours"
      className={cn(row && !editing && "flex flex-wrap items-center gap-x-4 gap-y-1 text-sm")}
    >
      <div className={cn("flex items-center justify-between gap-3", row && !editing && "contents")}>
        <h4 className="font-semibold">{t("title")}</h4>
        {readOnly || editing ? null : (
          <button
            type="button"
            onClick={() => {
              setDraft(now);
              setEditing(true);
            }}
            className={cn(
              "text-xs font-semibold underline pointer-coarse:min-h-11",
              row && "order-1",
            )}
            data-testid="edit-hours"
          >
            {t("edit")}
          </button>
        )}
      </div>
      {editing ? (
        <form
          className={cn("mt-2 flex flex-col gap-2.5", row && "max-w-96")}
          onSubmit={(e) => {
            e.preventDefault();
            save(draft);
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            {(["checkIn", "checkOut"] as const).map((k) => (
              <label key={k} className="flex flex-col gap-1 text-xs font-semibold">
                {t(k)}
                <Input
                  type="time"
                  required
                  step={900}
                  value={draft[k]}
                  onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                  className="h-9"
                />
              </label>
            ))}
          </div>
          <p className="text-xs text-muted">{t("hint")}</p>
          {error ? <Alert>{t("failed")}</Alert> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="primary" disabled={busy}>
              {busy ? t("saving") : t("save")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              {t("cancel")}
            </Button>
            {agreedIn || agreedOut ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => save(house)}
              >
                {t("house")}
              </Button>
            ) : null}
          </div>
        </form>
      ) : (
        <ul className={row ? "flex flex-wrap gap-x-4 gap-y-1" : "mt-1 flex flex-col gap-1"}>
          {(
            [
              ["from", now.checkIn, agreedIn, house.checkIn],
              ["until", now.checkOut, agreedOut, house.checkOut],
            ] as const
          ).map(([key, time, agreed, usual]) => (
            <li key={key} className="flex flex-wrap items-center gap-2">
              <span>{t(key, { time })}</span>
              {agreed ? (
                <Chip size="sm" color="info">
                  {t("agreed", { time: usual })}
                </Chip>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
