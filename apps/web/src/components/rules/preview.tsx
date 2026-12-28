"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { BookingRules } from "@pms/core";
import { tryRulesAction } from "@/app/(console)/calendar/rules/rules.actions";
import { HATCH, mondayIndex } from "@/components/calendar-shared";
import { cn } from "@/components/ui";
import { colon, day, dayMonthYear, money, monthShort } from "@/lib/format";
import type { RulePlace, RulesEffect } from "./types";

type Night = RulesEffect["soon"][number];
const LOOKS = ["open", "direct", "taken", "notice", "preparation", "window"] as const;
type Look = (typeof LOOKS)[number];
const WEEKS = 6;
/** A pause between two choices, so running through a list asks once. */
const ASK_AFTER_MS = 180;

const lookOf = (n: Night): Look =>
  n.open > 0 ? (n.channels > 0 ? "open" : "direct") : n.free > 0 && n.why ? n.why : "taken";

/**
 * What the rules do, before they are saved: the next six weeks of this very place as guests will
 * find them, with the nights that change marked, and in words what closes, what opens and what
 * the nights kept for preparation are worth.
 */
export function RulesPreview({
  place,
  rules,
  changed,
}: {
  place: RulePlace;
  rules: BookingRules;
  /** The rules are not the saved ones. */
  changed: boolean;
}) {
  const t = useTranslations("rulesPage");
  const tc = useTranslations("calendar");
  const locale = useLocale();
  const key = JSON.stringify(rules);
  const [answer, setAnswer] = useState<{ key: string; effect: RulesEffect | null } | null>(null);
  const { propertyId } = place;
  useEffect(() => {
    let gone = false;
    const timer = setTimeout(() => {
      tryRulesAction({ propertyId, rules: JSON.parse(key) as BookingRules })
        .catch(() => null)
        .then((effect) => {
          if (!gone) setAnswer({ key, effect });
        })
        .catch(() => undefined);
    }, ASK_AFTER_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [propertyId, key]);
  const effect = answer?.effect ?? null;
  const waiting = answer?.key !== key;

  const blanks = mondayIndex(place.today);
  const nights = (effect?.soon ?? []).slice(0, WEEKS * 7 - blanks);
  const looks = new Set(nights.map(lookOf));
  const several = place.rooms > 1;
  return (
    <section
      aria-label={t("preview.title")}
      className="rounded-card border border-border bg-background p-4"
      data-testid="rules-preview"
      data-state={waiting ? "waiting" : effect ? "ready" : "failed"}
    >
      <h3 className="font-display text-base font-bold">{t("preview.title")}</h3>
      <div
        className={cn("mt-3 transition-opacity", waiting && effect ? "opacity-60" : null)}
        aria-busy={waiting}
      >
        <div className="grid grid-cols-7 gap-1 text-center" aria-hidden="true">
          {tc("weekdayShort")
            .split(",")
            .map((d) => (
              <span key={d} className="text-[11px] font-medium text-muted">
                {d}
              </span>
            ))}
        </div>
        <ul className="mt-1 grid grid-cols-7 gap-1">
          {Array.from({ length: blanks }, (_, i) => (
            <li key={`blank-${String(i)}`} aria-hidden="true" />
          ))}
          {effect
            ? nights.map((n, i) => (
                <NightTile key={n.date} night={n} first={i === 0} several={several} />
              ))
            : Array.from({ length: WEEKS * 7 - blanks }, (_, i) => (
                <li
                  key={`empty-${String(i)}`}
                  aria-hidden="true"
                  className={cn("h-11 rounded-lg bg-default", waiting ? "animate-pulse" : null)}
                />
              ))}
        </ul>
      </div>
      {effect ? (
        <>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted">
            {LOOKS.filter((l) => looks.has(l)).map((l) => (
              <li key={l} className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={cn("flex size-4 items-center justify-center rounded", TILE[l])}
                  style={HATCHED.has(l) ? { backgroundImage: HATCH } : undefined}
                >
                  {MARK[l] ? <Mark look={l} className="size-3" /> : null}
                </span>
                {t(`look.${l}`)}
              </li>
            ))}
            {changed && nights.some((n) => n.moved) ? (
              <li className="flex items-center gap-1.5">
                <span aria-hidden="true" className="size-4 rounded ring-2 ring-accent ring-inset" />
                {t("look.moved")}
              </li>
            ) : null}
          </ul>
          <div className="mt-4 space-y-2 border-t border-border pt-3.5 text-sm" aria-live="polite">
            <p className="font-medium" data-testid="rules-range">
              {effect.last !== null && effect.first <= effect.last
                ? t("preview.range", {
                    first: day(effect.first, locale),
                    last: dayMonthYear(effect.last, locale),
                  })
                : t("preview.never")}
            </p>
            {changed ? (
              <Changes effect={effect} currency={place.currency} />
            ) : (
              <p className="text-muted">{t("preview.now")}</p>
            )}
          </div>
        </>
      ) : waiting ? null : (
        <p className="mt-3 text-sm text-muted">{t("preview.failed")}</p>
      )}
    </section>
  );
}

/** What saving would change in the calendar as it is, one line each. */
function Changes({ effect, currency }: { effect: RulesEffect; currency: string }) {
  const t = useTranslations("rulesPage");
  const locale = useLocale();
  const { closes, preparationMinor, opens, direct } = effect;
  const lines = [
    closes.preparation > 0
      ? preparationMinor > 0
        ? t("preview.preparationWorth", {
            count: closes.preparation,
            amount: money(preparationMinor, currency, locale),
          })
        : t("preview.preparation", { count: closes.preparation })
      : null,
    closes.notice > 0 ? t("preview.notice", { count: closes.notice }) : null,
    closes.window > 0 ? t("preview.window", { count: closes.window }) : null,
    direct > 0 ? t("preview.direct", { count: direct }) : null,
    opens > 0 ? t("preview.opens", { count: opens }) : null,
  ].filter((x): x is string => x !== null);
  if (lines.length === 0) return <p className="text-muted">{t("preview.nothing")}</p>;
  return (
    <ul className="list-disc space-y-1 ps-4 text-muted" data-testid="rules-changes">
      {lines.map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
}

const TILE: Record<Look, string> = {
  open: "bg-accent-soft text-accent-soft-foreground",
  direct: "border border-border bg-surface text-accent-soft-foreground",
  taken: "bg-default text-muted",
  notice: "border border-border bg-surface text-muted",
  preparation: "border border-border bg-surface text-muted",
  window: "border border-border bg-surface text-muted",
};
const HATCHED: ReadonlySet<Look> = new Set(["notice", "preparation", "window"]);

function NightTile({
  night: n,
  first,
  several,
}: {
  night: Night;
  first: boolean;
  several: boolean;
}) {
  const t = useTranslations("rulesPage");
  const locale = useLocale();
  const look = lookOf(n);
  const dayOfMonth = Number(n.date.slice(8));
  const words = [
    day(n.date, locale) + colon(locale) + t(`look.${look}`),
    several && n.open > 0 ? t("tile.rooms", { open: n.open, channels: n.channels }) : null,
    n.moved ? t("look.moved") : null,
  ]
    .filter(Boolean)
    .join(". ");
  return (
    <li
      title={words}
      className={cn(
        "flex h-11 flex-col items-center justify-center rounded-lg text-xs leading-tight tabular-nums",
        TILE[look],
        n.moved ? "ring-2 ring-accent ring-inset" : null,
      )}
      style={HATCHED.has(look) ? { backgroundImage: HATCH } : undefined}
      data-night={n.date}
      data-look={look}
      data-moved={n.moved}
    >
      <span className="sr-only">{words}</span>
      {first || dayOfMonth === 1 ? (
        <span aria-hidden="true" className="text-[9px] leading-none">
          {monthShort(n.date, locale)}
        </span>
      ) : null}
      <span aria-hidden="true" className="font-semibold">
        {dayOfMonth}
      </span>
      <span aria-hidden="true" className="flex h-3.5 items-center gap-0.5 text-[10px] empty:hidden">
        {MARK[look] ? <Mark look={look} className="size-3.5" /> : null}
        {several && n.open > 0 ? n.open : null}
      </span>
    </li>
  );
}

/** A drawing beside the shade: the reasons stay apart without colour. */
const MARK: Partial<Record<Look, ReactNode>> = {
  notice: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  preparation: (
    <path d="M20 4l-7.5 7.5M9 9.5l5.5 5.5M14.5 15c-1.5 3.2-5 5.2-10.5 5 0-5.5 1.8-9 5-10.5" />
  ),
  direct: <path d="M4 11.5 12 5l8 6.5M6.5 10v9h11v-9" />,
  window: <path d="M6 5l7 7-7 7M12.5 5l7 7-7 7" />,
};

function Mark({ look, className }: { look: Look; className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn(className, look === "window" ? "rtl:-scale-x-100" : null)}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {MARK[look]}
    </svg>
  );
}
