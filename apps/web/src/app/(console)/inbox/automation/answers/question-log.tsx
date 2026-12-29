"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { LoggedAnswer, LoggedState } from "@pms/db";
import { GuestReads } from "@/components/automatic/bubbles";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Card, Chip, Select, type ChipColor } from "@/components/ui";
import { whyWords } from "@/lib/auto-answers";
import { clock, dateThere, moment } from "@/lib/format";
import { useFirst } from "./use-first";

const STATES = ["all", "sent", "left", "waiting", "passed", "stopped"] as const;
type Which = (typeof STATES)[number];
const COLOUR: Record<LoggedState, ChipColor> = {
  sent: "success",
  left: "warning",
  waiting: "accent",
  passed: "default",
  stopped: "default",
};

/** The last questions, each with what became of it (ANS-1): what was said in the house's name. */
export function QuestionLog({ log }: { log: readonly LoggedAnswer[] }) {
  const t = useTranslations("answersPage.log");
  const [which, setWhich] = useState<Which>("all");
  const some = log.filter((r) => which === "all" || r.state === which);
  const [first, more] = useFirst(some, 10);
  return (
    <Card
      title={t("title")}
      data-testid="question-log"
      {...(log.length > 0
        ? {
            actions: (
              <Select
                size="sm"
                aria-label={t("filter")}
                value={which}
                onChange={(v) => setWhich(v as Which)}
                options={STATES.map((v) => ({ value: v, label: t(`states.${v}`) }))}
                testId="question-filter"
              />
            ),
          }
        : {})}
    >
      {some.length === 0 ? (
        <p className="text-sm text-muted">{t(log.length === 0 ? "none" : "noneOf")}</p>
      ) : null}
      <ul className="-my-3 divide-y divide-border">
        {first.map((r) => (
          <Line key={r.id} r={r} />
        ))}
      </ul>
      {more}
    </Card>
  );
}

function Line({ r }: { r: LoggedAnswer }) {
  const t = useTranslations("answersPage");
  const tr = useTranslations("replies");
  const locale = useLocale();
  const due = r.dueAt;
  const today =
    due && dateThere(due, r.timezone) === dateThere(new Date().toISOString(), r.timezone);
  return (
    <li
      className="flex flex-col gap-1.5 py-3 text-sm"
      data-testid="question-row"
      data-state={r.state}
    >
      <div className="flex items-start justify-between gap-4">
        <p className="min-w-0 text-xs text-muted">
          <Dotted
            parts={[
              <Link
                key="guest"
                href={`/inbox?view=all&thread=${r.threadId}`}
                className="font-semibold text-foreground hover:underline"
              >
                {r.guestName ?? t("guest")}
              </Link>,
              r.propertyTitle,
              moment(r.at, locale, r.timezone),
            ]}
          />
        </p>
        <Chip size="sm" color={r.wrong ? "danger" : COLOUR[r.state as LoggedState]}>
          {r.wrong
            ? t("log.wrong")
            : t(`log.one.${r.state as LoggedState}`, {
                named: r.by ? "yes" : "no",
                name: r.by ?? "",
                time: due
                  ? today
                    ? clock(due, r.timezone, locale)
                    : moment(due, locale, r.timezone)
                  : "",
              })}
        </Chip>
      </div>
      {r.said ? (
        <p className="line-clamp-3 whitespace-pre-line" dir="auto">
          {r.said}
        </p>
      ) : null}
      {r.files ? <p className="text-xs text-muted">{t("log.photo")}</p> : null}
      {r.reasons.length > 0 ? (
        <p className="text-muted">{whyWords(tr, r.reasons[0]!, locale, r.unsure)}</p>
      ) : null}
      {r.answer ? (
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-muted pointer-coarse:py-3">
            {t("answer")}
          </summary>
          <div className="mt-2 flex flex-col">
            <GuestReads text={r.answer} />
          </div>
        </details>
      ) : null}
    </li>
  );
}
