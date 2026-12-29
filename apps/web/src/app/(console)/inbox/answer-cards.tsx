"use client";

import { useLocale, useTranslations } from "next-intl";
import { doorCodesText } from "@pms/core";
import type { ThreadAnswers } from "@pms/jobs";
import Link from "@/components/link";
import { Chip, cn } from "@/components/ui";
import { dayMonth, languageName, listed, money } from "@/lib/format";
import type { Choices } from "./reply-text";

type Card = ThreadAnswers["cards"][number];

/**
 * What the guest asked, one line each, with the fact that decides it and the answers as buttons
 * (spec 09 §9.2a). The recommended answers are already in the reply below; pressing another one
 * changes that paragraph and nothing else.
 */
export function AnswerCards({
  answers,
  choices,
  onChoose,
  onReport,
  reported,
  propertyId,
  bookingId,
}: {
  answers: ThreadAnswers;
  choices: Choices;
  onChoose: (card: number, key: string | null) => void;
  /** Opens the repair form for a problem; without it there is no button for one. */
  onReport?: (card: Card) => void;
  /** A repair job from this conversation is already open. */
  reported?: boolean;
  propertyId: string;
  bookingId: string | null;
}) {
  const t = useTranslations("replies");
  const locale = useLocale();
  const say = (p: Card["params"]) => ({
    time: p.time ?? "",
    date: p.date ? dayMonth(p.date, locale) : "",
    until: p.until ? dayMonth(p.until, locale) : "",
    price: p.priceMinor !== undefined ? money(p.priceMinor, answers.currency, locale) : "",
    priced: p.priceMinor !== undefined ? "yes" : "no",
    n: p.n ?? 0,
    channel: p.channel ?? "",
    codes: p.codes ? doorCodesText(p.codes, locale) : "",
    named: p.things?.length ? "yes" : "no",
    what: listed(
      [
        ...(p.things ?? []).map((k) => t(`things.${k}`)),
        ...(p.wants ?? []).map((k) => t(`wants.${k}`)),
      ],
      locale,
    ),
  });
  const { read } = answers;
  return (
    <section
      aria-label={t("asksTitle")}
      className="shrink-0 overflow-hidden rounded-2xl border border-border bg-surface-secondary"
      data-testid="answer-cards"
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3.5 pt-2.5 text-xs text-muted">
        <h3 className="font-semibold text-foreground">{t("asksTitle")}</h3>
        {read.urgency === "now" ? (
          <Chip size="sm" color="danger">
            {t("urgency.now")}
          </Chip>
        ) : null}
        {read.mood === "upset" ? (
          <Chip size="sm" color="warning">
            {t("mood.upset")}
          </Chip>
        ) : null}
        <span className="ms-auto">
          {answers.unwritten
            ? t("languageOther", {
                theirs: languageName(answers.unwritten, locale),
                ours: languageName(answers.language, locale),
              })
            : t("languageSame", { language: languageName(answers.language, locale) })}
        </span>
      </header>
      <ul className="divide-y divide-border">
        {answers.cards.map((c, i) => (
          <li
            key={`${c.ask.kind}:${c.ask.problem ?? ""}`}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-2.5"
            data-testid="answer-card"
            data-ask={c.ask.problem ?? c.ask.kind}
            data-fact={c.fact}
          >
            <div className="min-w-44 flex-1">
              <p className="text-[13px] font-semibold">
                {c.ask.problem ? t(`problems.${c.ask.problem}`) : t(`asks.${c.ask.kind}`)}
                {c.ask.time ? <span className="font-normal"> · {c.ask.time}</span> : null}
              </p>
              <p className="text-[12.5px] leading-snug text-muted">
                {t(`facts.${c.fact}`, say(c.params))}{" "}
                {c.params.section ? (
                  <Link
                    href={`/properties/${propertyId}/guide?section=${c.params.section}`}
                    className="underline"
                  >
                    {t("writeGuide")}
                  </Link>
                ) : c.fact === "in_guide" || c.fact === "problem_guide" ? (
                  <Link href={`/properties/${propertyId}/guide`} className="underline">
                    {t("openGuide")}
                  </Link>
                ) : null}
                {c.fact === "no_address" ? (
                  <Link href={`/properties/${propertyId}`} className="underline">
                    {t("writeAddress")}
                  </Link>
                ) : null}
                {c.ask.kind === "availability" ? (
                  <Link href={`/calendar?propertyId=${propertyId}`} className="underline">
                    {t("openCalendar")}
                  </Link>
                ) : null}
                {bookingId &&
                (c.fact === "changed_here" ||
                  c.fact === "night_preparation" ||
                  c.fact === "code_not_set" ||
                  c.fact === "stay_no_show" ||
                  c.fact === "stay_cancelled" ||
                  (c.fact === "night_free" && !c.params.channel)) ? (
                  <Link href={`/reservations/${bookingId}`} className="underline">
                    {t("openStay")}
                  </Link>
                ) : null}
              </p>
            </div>
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label={t("answersFor", {
                ask: c.ask.problem ? t(`problems.${c.ask.problem}`) : t(`asks.${c.ask.kind}`),
              })}
            >
              {c.options.map((o) => {
                const on = choices[i] === o.key;
                return (
                  <button
                    key={o.key}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onChoose(i, on ? null : o.key)}
                    data-testid={`answer-${o.key}`}
                    className={cn(
                      "inline-flex h-7.5 items-center gap-1 rounded-full px-3 text-xs font-semibold transition-colors pointer-coarse:min-h-11",
                      on
                        ? "bg-accent text-accent-foreground"
                        : "border border-border-control bg-surface text-foreground hover:bg-default",
                    )}
                  >
                    {on ? <span aria-hidden="true">✓</span> : null}
                    {o.phrase ? t(`say.${o.phrase}`, say(o.params ?? {})) : t("say.guide")}
                  </button>
                );
              })}
              {c.ask.kind === "problem" && onReport && !reported ? (
                <button
                  type="button"
                  onClick={() => onReport(c)}
                  data-testid="report-problem"
                  className="inline-flex h-7.5 items-center rounded-full border border-border-control bg-surface px-3 text-xs font-semibold hover:bg-default pointer-coarse:min-h-11"
                >
                  {t("report.open")}
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
