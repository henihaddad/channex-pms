"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { LookBack, PlayedQuestion } from "@pms/jobs";
import { GuestReads, GuestSaid } from "@/components/automatic/bubbles";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Card, Segmented } from "@/components/ui";
import { whyWords } from "@/lib/auto-answers";
import { duration, moment } from "@/lib/format";
import { ReasonCounts } from "./reason-counts";
import { useFirst } from "./use-first";

/**
 * What would have gone out last month, and what would not (ANS-10): the host sees the answers to
 * people they know before letting any of them leave.
 */
export function LookBackCard({ back }: { back: LookBack }) {
  const t = useTranslations("answersPage.back");
  const locale = useLocale();
  const { byItself, left } = back;
  const [which, setWhich] = useState<"sent" | "left">(byItself.n > 0 ? "sent" : "left");
  const [places, morePlaces] = useFirst(back.places, 8);
  if (back.waited === 0)
    return (
      <Card title={t("title")} data-testid="look-back" data-waited={0}>
        <p className="text-sm text-muted">{t("none")}</p>
      </Card>
    );
  const about = [
    byItself.took === null ? null : t("took", { time: duration(byItself.took, locale) }),
    byItself.atNight > 0 ? t("night", { n: byItself.atNight }) : null,
    byItself.never > 0 ? t("never", { n: byItself.never }) : null,
    back.quicker > 0 ? t("quicker", { n: back.quicker }) : null,
  ].filter((x) => x !== null);
  const some = which === "sent" ? byItself.some : left.some;
  return (
    <Card
      title={t("title")}
      description={t("lead")}
      className="flex flex-col gap-4"
      data-testid="look-back"
      data-waited={back.waited}
      data-alone={byItself.n}
    >
      <div>
        <p className="font-display text-xl leading-snug font-bold">
          {t("headline", { n: byItself.n, all: back.waited })}
        </p>
        {about.length > 0 ? <p className="mt-1 text-sm text-muted">{about.join(" ")}</p> : null}
        {back.more ? (
          <p className="mt-1 text-xs text-muted">{t("more", { n: back.talks })}</p>
        ) : null}
      </div>
      {byItself.n > 0 && left.n > 0 ? (
        <div>
          <Segmented
            size="sm"
            label={t("show")}
            value={which}
            onChange={setWhich}
            options={[
              { value: "sent", label: t("sent", { n: byItself.n }) },
              { value: "left", label: t("left", { n: left.n }) },
            ]}
            testId="look-back-show"
          />
        </div>
      ) : null}
      <ul className="-my-1 divide-y divide-border">
        {some.map((q) => (
          <Example key={`${q.threadId}${q.at}`} q={q} />
        ))}
      </ul>
      {left.n > 0 ? (
        <div>
          <h3 className="mb-1.5 font-sans text-xs font-semibold text-muted">{t("why")}</h3>
          <ReasonCounts why={left.why} />
        </div>
      ) : null}
      {back.places.length > 1 ? (
        <div>
          <h3 className="mb-1.5 font-sans text-xs font-semibold text-muted">{t("places")}</h3>
          <ul className="flex flex-col gap-1.5 text-sm" data-testid="look-back-places">
            {places.map((p) => (
              <li key={p.id} className="flex justify-between gap-4">
                <bdi className="truncate">{p.title}</bdi>
                <span className="shrink-0 text-muted tabular-nums">
                  {t("of", { n: p.byItself, all: p.waited })}
                </span>
              </li>
            ))}
          </ul>
          {morePlaces}
        </div>
      ) : null}
    </Card>
  );
}

function Example({ q }: { q: PlayedQuestion }) {
  const t = useTranslations("answersPage.back");
  const tr = useTranslations("replies");
  const locale = useLocale();
  const noName = useTranslations("answersPage")("guest");
  return (
    <li
      className="flex flex-col gap-2 py-4"
      data-testid="look-back-example"
      data-alone={q.reasons.length === 0 ? "1" : "0"}
    >
      <p className="flex flex-wrap justify-between gap-x-4 text-xs text-muted">
        <span>
          <Dotted
            parts={[
              <Link
                key="guest"
                href={`/inbox?view=all&thread=${q.threadId}`}
                className="font-semibold text-foreground hover:underline"
              >
                {q.guestName || noName}
              </Link>,
              q.propertyTitle,
              moment(q.at, locale, q.timezone),
            ]}
          />
        </span>
        <span>
          {q.took === null ? t("nobody") : t("after", { time: duration(q.took, locale) })}
        </span>
      </p>
      <GuestSaid text={q.said} />
      {q.reasons.length === 0 ? (
        <GuestReads text={q.answer} meaning={q.meaning} />
      ) : (
        <p className="text-sm">
          {q.reasons
            .slice(0, 2)
            .map((r) => whyWords(tr, r, locale, q.unsure))
            .join(" ")}
        </p>
      )}
    </li>
  );
}
