"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button, cn, TextareaField } from "@/components/ui";
import { comesAt, day } from "@/lib/format";
import { placeName } from "@/lib/place";
import { isWaiting, taskPath, type Coming } from "./kept";
import { FOCUS, TAP } from "./phone";

/** What a clean is, from when to when, and who sleeps there next, in the words of the page. */
export function useCleanWords() {
  const t = useTranslations("cleaner");
  const locale = useLocale();
  return {
    kind: ({ type }: Pick<Coming, "type">): string =>
      t.has(`type.${type}`) ? t(`type.${type}`) : type,
    /** Nobody comes that day: there is an hour to begin at and none to be done by. */
    hours: (c: Pick<Coming, "windowFrom" | "windowTo">): string =>
      c.windowTo === "23:59" ? t("from", { time: c.windowFrom }) : `${c.windowFrom}–${c.windowTo}`,
    /** From when they may come, and about when they said they will. */
    next: (c: Pick<Coming, "date" | "nextArrival" | "arrivalTime" | "expectedAt">): string => {
      const from = c.arrivalTime ?? "";
      const time = c.expectedAt;
      if (!c.nextArrival) return t("nextNobody");
      if (c.nextArrival === c.date)
        return time
          ? t("nextExpected", { ...comesAt(time), from })
          : t("nextArrives", { time: from });
      const on = day(c.nextArrival, locale);
      return time
        ? t("nextExpectedOn", { day: on, ...comesAt(time) })
        : t("nextArrivesOn", { day: on, time: from });
    },
  };
}

/** What the office wrote about this clean, and what the guests before and after it asked for. */
export function Notes({ clean }: { clean: Pick<Coming, "notes" | "told"> }) {
  const t = useTranslations("cleaner");
  return (
    <>
      {clean.notes ? (
        <div className="rounded-card border border-warning/40 bg-warning-soft p-3 text-xs text-warning-soft-foreground">
          <p className="font-semibold">{t("note")}</p>
          <p dir="auto" className="whitespace-pre-line">
            {clean.notes}
          </p>
        </div>
      ) : null}
      {(["next", "last"] as const).map((about) => {
        const told = clean.told.filter((n) => n.about === about);
        return told.length > 0 ? (
          <div
            key={about}
            className="rounded-card border border-info/30 bg-info-soft p-3 text-sm text-info-soft-foreground"
            data-testid={`told-${about}`}
          >
            <p className="text-xs font-semibold">
              {t(about === "next" ? "tellsNext" : "tellsLast")}
            </p>
            {told.map((n) => (
              <p key={n.id} dir="auto" className="mt-1 whitespace-pre-line wrap-anywhere">
                {n.body}
              </p>
            ))}
          </div>
        ) : null;
      })}
    </>
  );
}

/** Something one can also do, below what there is to do. */
export const QUIET = cn(
  TAP,
  FOCUS,
  "rounded-full text-center text-xs font-semibold underline-offset-2 hover:underline",
);

/** "I can't do it" (CLN-5): one touch, a reason if they like, and the office looks for somebody else. */
export function CannotDo({ id, onSay }: { id: string; onSay: (why: string) => void }) {
  const t = useTranslations("cleaner.cannot");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={cn(QUIET, "text-muted")}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid="cannot"
      >
        {t("open")}
      </button>
      {open ? (
        <form
          className="flex w-full flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onSay(String(new FormData(e.currentTarget).get("why") ?? "").trim());
          }}
        >
          <TextareaField
            id={`why-${id}`}
            name="why"
            label={t("why")}
            description={t("hint")}
            rows={2}
            maxLength={500}
          />
          <Button
            type="submit"
            variant="danger"
            size="lg"
            className="w-full"
            data-testid="cannot-send"
          >
            {t("send")}
          </Button>
        </form>
      ) : null}
    </>
  );
}

/** Where a clean stood that somebody cannot do. */
export function SaidNo({ clean }: { clean: Coming }) {
  const t = useTranslations("cleaner.cannot");
  const locale = useLocale();
  return (
    <p
      className="rounded-card border border-dashed border-border-control px-3 py-2.5 text-xs text-muted"
      data-testid="said-no"
      data-task={clean.id}
    >
      <bdi className="font-semibold text-foreground">
        {placeName(clean.propertyTitle, clean.unitName)}
      </bdi>{" "}
      · {day(clean.date, locale)}
      <span className="block">
        {t("said")} {t(isWaiting(taskPath(clean.id)) ? "waits" : "knows")}
      </span>
    </p>
  );
}
