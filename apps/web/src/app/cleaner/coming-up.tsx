"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button, Chip, cn } from "@/components/ui";
import { day } from "@/lib/format";
import { placeName } from "@/lib/place";
import type { CleanStep } from "./clean-card";
import { CannotDo, Notes, QUIET, SaidNo, useCleanWords } from "./clean-parts";
import type { Coming } from "./kept";
import { Directions, FOCUS } from "./phone";

/** So many days fit on a phone before somebody asks for the rest. */
const FIRST = 8;

/**
 * The cleans after today, a line each (spec 08 §8.7): somebody plans their weeks by them, and says
 * yes or no while there is time to ask somebody else.
 */
export function ComingUp({
  cleans,
  tomorrow,
  onStep,
  onDay,
}: {
  cleans: readonly Coming[];
  tomorrow: string;
  onStep: (clean: Coming, step: CleanStep) => void;
  onDay: (date: string) => void;
}) {
  const t = useTranslations("cleaner");
  const [all, setAll] = useState(false);
  if (cleans.length === 0) return null;
  const shown = all ? cleans : cleans.slice(0, FIRST);
  return (
    <section className="flex flex-col gap-2" aria-labelledby="coming-up" data-testid="coming-up">
      <h2 id="coming-up" className="mt-1 font-semibold">
        {t("ahead.title")}
      </h2>
      {shown.map((c) =>
        c.state === "declined" ? (
          <SaidNo key={c.id} clean={c} />
        ) : (
          <Row
            key={c.id}
            clean={c}
            tomorrow={tomorrow}
            onStep={(step) => onStep(c, step)}
            onDay={() => onDay(c.date)}
          />
        ),
      )}
      {cleans.length > shown.length ? (
        <button
          type="button"
          className={cn(QUIET, "text-accent")}
          onClick={() => setAll(true)}
          data-testid="coming-all"
        >
          {t("ahead.more", { n: cleans.length - shown.length })}
        </button>
      ) : null}
    </section>
  );
}

function Row({
  clean: c,
  tomorrow,
  onStep,
  onDay,
}: {
  clean: Coming;
  tomorrow: string;
  onStep: (step: CleanStep) => void;
  onDay: () => void;
}) {
  const t = useTranslations("cleaner");
  const locale = useLocale();
  const { kind, hours, next } = useCleanWords();
  return (
    <details
      className="group rounded-card border border-default bg-surface"
      data-testid="coming"
      data-task={c.id}
      data-state={c.state}
    >
      <summary
        className={cn(
          FOCUS,
          "flex min-h-14 cursor-pointer list-none items-center gap-2 rounded-card px-3 py-2 [&::-webkit-details-marker]:hidden",
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-xs text-muted">
            {c.date === tomorrow ? t("tomorrow") : day(c.date, locale)} · {hours(c)}
          </span>
          <bdi className="block truncate font-semibold">
            {placeName(c.propertyTitle, c.unitName)}
          </bdi>
        </span>
        {c.state === "assigned" ? (
          <Chip size="sm" color="info">
            {t("ahead.new")}
          </Chip>
        ) : (
          <span className="text-xs text-muted">{t(`state.${c.state}`)}</span>
        )}
        <svg
          viewBox="0 0 24 24"
          aria-hidden
          className="size-4 shrink-0 text-muted transition-transform group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:rotate-90"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </summary>
      <div className="flex flex-col gap-3 border-t border-default p-3">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p className="text-xs text-muted">
            {kind(c)} · {next(c)}
          </p>
          <Directions address={c.address} />
        </div>
        <Notes clean={c} />
        {c.state === "assigned" ? (
          <Button
            className="w-full"
            variant="primary"
            size="lg"
            onClick={() => onStep({ state: "accepted" })}
            data-testid="accept"
          >
            {t("accept")}
          </Button>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <button type="button" className={cn(QUIET, "text-accent")} onClick={onDay}>
            {t("ahead.openDay")}
          </button>
          <CannotDo
            id={c.id}
            onSay={(why) => onStep({ state: "declined", ...(why ? { why } : {}) })}
          />
        </div>
      </div>
    </details>
  );
}
