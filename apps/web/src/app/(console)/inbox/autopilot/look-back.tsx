"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { GuideSectionKind } from "@pms/core";
import { DraftBubble, GuestBubble } from "@/components/autopilot-bubbles";
import {
  groupOf,
  LEFT_GROUPS,
  minutesText,
  reasonTexts,
  sourcesText,
  writeHref,
  type LeftGroup,
} from "@/components/autopilot-text";
import Link from "@/components/link";
import { Card, cn } from "@/components/ui";
import { clock, dateThere, day } from "@/lib/format";
import type { LookBack as LookBackData, LookBackExample } from "@/server/autopilot";

/** Without you in the brand's green, left to you in greys and one amber: the part you can change. */
const COLOUR: Record<"answered" | "closed" | LeftGroup, string> = {
  answered: "bg-accent",
  closed: "bg-accent/45",
  missing: "bg-warning",
  person: "bg-foreground/70",
  unsure: "bg-foreground/35",
  rules: "bg-foreground/15",
};

/**
 * Last month's messages, answered again (spec 09 §9.11, AP-3): the host sees what it would have
 * said to people they know, before anything is switched on.
 */
export function LookBack({
  data,
  days,
  guideLocale,
}: {
  data: LookBackData;
  days: number;
  guideLocale: string;
}) {
  const t = useTranslations("autopilot");
  const locale = useLocale();
  const [tab, setTab] = useState<"answered" | "left">(
    data.examples.length > 0 ? "answered" : "left",
  );
  const alone = data.answered + data.closed;
  const left = Object.fromEntries(LEFT_GROUPS.map((g) => [g, 0])) as Record<LeftGroup, number>;
  for (const r of data.reasons) left[groupOf(r.kind)] += r.count;
  const segments = [
    { key: "answered" as const, count: data.answered },
    { key: "closed" as const, count: data.closed },
    ...LEFT_GROUPS.map((key) => ({ key, count: left[key] })),
  ].filter((s) => s.count > 0);
  const waited =
    data.teamMinutes === null
      ? data.neverAnswered > 0
        ? t("back.never", { n: data.neverAnswered })
        : null
      : data.neverAnswered > 0
        ? t("back.waitedNever", {
            time: minutesText(data.teamMinutes, locale),
            n: data.neverAnswered,
          })
        : t("back.waited", { time: minutesText(data.teamMinutes, locale) });

  if (data.messages === 0)
    return (
      <Card title={t("back.title", { days })} data-testid="look-back">
        <p className="text-sm text-muted">{t("back.none", { days })}</p>
      </Card>
    );
  const shown = tab === "answered" ? data.examples : data.leftExamples;
  return (
    <Card
      title={t("back.title", { days })}
      description={t("back.sub")}
      data-testid="look-back"
      data-messages={data.messages}
      data-alone={alone}
    >
      <p className="font-display text-2xl leading-tight font-bold">
        {t("back.headline", { answered: alone, messages: data.messages })}
      </p>
      {waited ? <p className="mt-1 text-sm text-muted">{waited}</p> : null}

      <div className="mt-4 flex h-3 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
        {segments.map((s) => (
          <span key={s.key} className={COLOUR[s.key]} style={{ flexGrow: s.count }} />
        ))}
      </div>
      <ul
        aria-label={t("back.legend")}
        className="mt-3 grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2 xl:grid-cols-3"
      >
        {segments.map((s) => (
          <li key={s.key} className="flex items-baseline gap-2">
            <span
              className={cn("size-2.5 shrink-0 translate-y-px rounded-[3px]", COLOUR[s.key])}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 text-muted">{t(`back.${s.key}`)}</span>
            <span className="font-semibold tabular-nums">{s.count}</span>
          </li>
        ))}
      </ul>

      <div className="mt-5 flex flex-wrap gap-1.5 border-t border-border pt-4">
        {(["answered", "left"] as const).map((k) => {
          const n = k === "answered" ? data.examples.length : data.leftExamples.length;
          if (n === 0) return null;
          return (
            <button
              key={k}
              type="button"
              aria-pressed={tab === k}
              onClick={() => setTab(k)}
              data-testid={`look-back-${k}`}
              className={cn(
                "inline-flex h-8 items-center rounded-full px-3 text-[13px] font-semibold pointer-coarse:min-h-11",
                tab === k
                  ? "bg-foreground text-background"
                  : "border border-border-control text-muted hover:text-foreground",
              )}
            >
              {t(`back.tabs.${k}`)}
            </button>
          );
        })}
      </div>
      <ul className="mt-1 divide-y divide-border">
        {shown.map((e) => (
          <Example key={`${e.threadId}${e.at}`} e={e} guideLocale={guideLocale} />
        ))}
      </ul>
    </Card>
  );
}

function Example({ e, guideLocale }: { e: LookBackExample; guideLocale: string }) {
  const t = useTranslations("autopilot");
  const tg = useTranslations("guides");
  const locale = useLocale();
  const section = (kind: GuideSectionKind): string => tg(`sections.${kind}`);
  const would = e.reasons.length === 0;
  const [gap] = e.missing;
  return (
    <li className="flex flex-col gap-2 py-4 last:pb-0" data-testid="look-back-example">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted">
        <span>
          <Link
            href={`/inbox?view=all&thread=${e.threadId}`}
            className="font-semibold text-foreground hover:underline"
          >
            <bdi>{e.guestName ?? t("back.open")}</bdi>
          </Link>{" "}
          · <bdi>{e.propertyTitle}</bdi> · {day(dateThere(e.at, e.timezone), locale)},{" "}
          {clock(e.at, e.timezone, locale)}
        </span>
        <span className={cn(would && "font-semibold text-foreground")}>
          {e.really
            ? t(e.really.by === "team" ? "back.youAfter" : "back.autoAfter", {
                time: minutesText(e.really.minutes, locale),
              })
            : t(e.waiting ? "back.nobody" : "back.settled")}
        </span>
      </p>
      {e.question.map((q, i) => (
        <GuestBubble key={i}>{q}</GuestBubble>
      ))}
      {would && e.answer ? (
        <>
          <DraftBubble>{e.answer}</DraftBubble>
          <p className="self-end text-end text-xs text-muted">
            {t("thread.from", { sources: sourcesText(e.parts, t, section, locale) })}
          </p>
        </>
      ) : (
        <p className="text-sm">
          {reasonTexts(e.reasons, t, locale).slice(0, 2).join(" ")}
          {gap ? (
            <>
              {" "}
              <Link
                href={writeHref(e.propertyId, gap.topic, guideLocale)}
                className="font-semibold whitespace-nowrap text-accent hover:underline"
              >
                {t("missing.write")}
              </Link>
            </>
          ) : null}
        </p>
      )}
    </li>
  );
}
