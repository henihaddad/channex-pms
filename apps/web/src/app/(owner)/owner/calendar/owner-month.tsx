"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import { addDays, HATCH, mondayIndex } from "@/components/calendar-shared";
import { monthBars } from "@/components/month-bars";
import { Card, cn } from "@/components/ui";
import { channelColour, channelInk } from "@/lib/channels";
import { capital, day, nightsBetween, stay as stayDates } from "@/lib/format";
import { OwnerStayForm, useOwnerStay, type HomeChoice } from "../owner-stay-form";

/** A guest, a stay of the owner's own, or nights that are closed for another reason. */
export interface MonthEntry {
  from: string;
  to: string;
  kind: "guest" | "mine" | "closed";
  label: string;
  /** For the colour and the name of a guest's bar. */
  channel: string | null;
  channelName: string | null;
}

const lastOf = (first: string): string => {
  const d = new Date(`${first}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.toISOString().slice(0, 10);
};
const monthOf = (first: string, n: number): string => {
  const d = new Date(`${first}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const nightsOf = (from: string, last: string): string[] => {
  const out: string[] = [];
  for (let d = from; d <= last; d = addDays(d, 1)) out.push(d);
  return out;
};

/**
 * One home, one month (spec 17 §17.5; persona: the owner): who stays as bars in the colour of their
 * channel, and the nights that are free. A tap on the first and one on the last night fills the form;
 * on a phone the button to keep them comes up from below.
 */
export function OwnerMonth({
  homes,
  home,
  mayStay,
  first,
  today,
  entries,
  hint,
  children,
}: {
  homes: HomeChoice[];
  home: HomeChoice & { until: string | null };
  /** Whether nights can still be kept here: not once the home is somebody else's. */
  mayStay: boolean;
  first: string;
  today: string;
  entries: MonthEntry[];
  /** What their own nights cost, as agreed. */
  hint: string | null;
  children: ReactNode;
}) {
  const t = useTranslations("owner");
  const locale = useLocale();
  const router = useRouter();
  const answer = useOwnerStay();
  const [state] = answer;
  const [seen, setSeen] = useState(state);
  const [sel, setSel] = useState<{ a: string; b: string; open: boolean } | null>(null);
  const last = lastOf(first);
  const days = nightsOf(first, last);
  const on = (d: string) => entries.find((e) => e.from <= d && d < e.to);
  const free = (d: string) =>
    mayStay && d >= today && (home.until === null || d < home.until) && !on(d);
  // nights that were taken since, by their own stay too, are no longer picked
  const picked = sel && nightsOf(sel.a, sel.b).every(free) ? { from: sel.a, to: sel.b } : null;
  const pick = (d: string) => {
    if (picked && sel?.open) {
      const [a, b] = d < sel.a ? [d, sel.a] : [sel.a, d];
      if (nightsOf(a, b).every(free)) {
        setSel({ a, b, open: false });
        return;
      }
    }
    // one more tap on nights that were picked lets go of them
    if (picked && !sel?.open && d >= picked.from && d <= picked.to) setSel(null);
    else setSel({ a: d, b: d, open: true });
  };
  const words = picked
    ? `${stayDates(picked.from, addDays(picked.to, 1), locale)} · ${t("nightsCount", { count: nightsBetween(picked.from, addDays(picked.to, 1)) })}`
    : "";
  const format = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, { ...o, timeZone: "UTC" });
  const title = capital(
    format({ month: "long", year: "numeric" }).format(new Date(`${first}T00:00:00Z`)),
    locale,
  );
  const lead = mondayIndex(first);
  const link = (n: number) =>
    `/owner/calendar?${new URLSearchParams({ ...(homes.length > 1 ? { home: home.id } : {}), month: monthOf(first, n) }).toString()}`;
  const step =
    "inline-flex h-10 items-center rounded-full border border-border bg-surface px-4 text-sm font-semibold hover:border-accent pointer-coarse:h-11";
  const arrow = (sign: string) => (
    <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
      {sign}
    </span>
  );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(280px,1fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {homes.length > 1 ? (
            <select
              aria-label={t("whichHome")}
              className="h-10 min-w-0 rounded-full border border-border bg-surface px-3.5 text-sm font-semibold max-sm:w-full sm:max-w-80 pointer-coarse:h-11"
              value={home.id}
              onChange={(e) =>
                router.push(
                  `/owner/calendar?${new URLSearchParams({ home: e.target.value, month: first.slice(0, 7) }).toString()}`,
                )
              }
              data-testid="owner-home"
            >
              {homes.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.title}
                </option>
              ))}
            </select>
          ) : null}
          <span className="flex-1 max-sm:hidden" />
          <Link href={link(-1)} scroll={false} aria-label={t("monthBefore")} className={step}>
            {arrow("‹")}
          </Link>
          <h2 className="min-w-36 text-center font-semibold max-sm:flex-1" aria-live="polite">
            {title}
          </h2>
          <Link href={link(1)} scroll={false} aria-label={t("monthAfter")} className={step}>
            {arrow("›")}
          </Link>
        </div>
        <div aria-hidden="true" className="grid grid-cols-7 gap-1 text-center text-xs text-muted">
          {/* 1 January 2024 was a Monday */}
          {nightsOf("2024-01-01", "2024-01-07").map((d) => (
            <span key={d}>{format({ weekday: "short" }).format(new Date(`${d}T00:00:00Z`))}</span>
          ))}
        </div>
        <div
          role="group"
          aria-label={title}
          className="grid grid-cols-7 gap-1 select-none lg:gap-1.5"
          data-testid="owner-month"
        >
          {days.map((d, i) => {
            const e = on(d);
            const chosen = picked !== null && d >= picked.from && d <= picked.to;
            const at = {
              gridRow: Math.floor((lead + i) / 7) + 1,
              gridColumn: ((lead + i) % 7) + 1,
            };
            const tile = cn(
              "flex h-[58px] min-w-0 flex-col items-start rounded-[10px] border p-1.5 text-start text-sm font-semibold lg:h-[78px] lg:p-2.5",
              chosen
                ? "border-accent bg-accent text-accent-foreground"
                : free(d)
                  ? "border-border bg-surface hover:border-accent"
                  : "border-default bg-surface-secondary",
              d < today && "text-muted",
              !chosen && d === today && "text-accent underline",
            );
            const number = Number(d.slice(8));
            return free(d) ? (
              <button
                key={d}
                type="button"
                style={at}
                className={cn(
                  tile,
                  "focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:outline-none",
                )}
                aria-pressed={chosen}
                aria-label={`${day(d, locale)} · ${t("free")}`}
                onClick={() => pick(d)}
                data-night={d}
              >
                {number}
              </button>
            ) : (
              <div key={d} style={at} className={tile} data-night={d}>
                <span aria-hidden="true">{number}</span>
                <span className="sr-only">
                  {[day(d, locale), e?.label, e?.channelName].filter(Boolean).join(" · ")}
                </span>
              </div>
            );
          })}
          {monthBars(entries, first, last).map(({ item, ...bar }) => (
            <span
              key={`${item.from}-${item.kind}-${String(bar.week)}-${String(bar.lane)}`}
              aria-hidden="true"
              className={cn(
                "pointer-events-none z-[1] h-5 min-w-0 self-end px-2 text-[11px] leading-5 font-semibold whitespace-nowrap lg:h-[26px] lg:px-2.5 lg:text-xs lg:leading-[26px]",
                bar.lane === 0 ? "mb-[5px] lg:mb-2" : "mb-6 lg:mb-9",
                bar.starts ? "ms-1 rounded-s-full" : "-ms-0.5 lg:-ms-1",
                bar.ends ? "me-1 rounded-e-full" : "-me-0.5 lg:-me-1",
                item.kind === "mine" && "bg-foreground text-background",
                item.kind === "closed" && "border border-border bg-default text-muted",
              )}
              style={{
                gridRow: bar.week + 1,
                gridColumn: `${String(bar.column + 1)} / span ${String(bar.nights)}`,
                ...(item.kind === "guest"
                  ? { background: channelColour(item.channel), color: channelInk(item.channel) }
                  : item.kind === "closed"
                    ? { backgroundImage: HATCH }
                    : {}),
              }}
              data-testid="owner-bar"
            >
              <bdi className="block overflow-hidden text-ellipsis rtl:text-right">{item.label}</bdi>
            </span>
          ))}
        </div>
        {mayStay ? <p className="text-xs text-muted">{t("pickHint")}</p> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-5 lg:col-start-1 lg:row-start-2">{children}</div>
      {mayStay ? (
        <Card
          title={t("blockTitle")}
          className="lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start"
        >
          <OwnerStayForm
            homes={homes}
            home={home}
            min={today}
            picked={picked}
            stay={answer}
            hint={[t("blockHint"), hint].filter(Boolean).join(" ")}
            withNote
          />
        </Card>
      ) : null}
      {/* the phone's own way to the button: the form may be a screen away */}
      <div
        role="status"
        className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-30 lg:hidden"
      >
        {picked ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-foreground py-2.5 ps-4 pe-2.5 text-sm text-background shadow-float">
            <span className="min-w-0">{words}</span>
            <button
              type="submit"
              form="owner-stay"
              className="min-h-11 shrink-0 rounded-full bg-accent px-4 font-bold text-accent-foreground"
              data-testid="keep-nights"
            >
              {t("keep")}
            </button>
          </div>
        ) : state !== seen && (state.error || state.done) ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-foreground py-2.5 ps-4 pe-2.5 text-sm text-background shadow-float">
            <span className="min-w-0">{state.error ?? state.done}</span>
            <button
              type="button"
              aria-label={t("close")}
              className="size-11 shrink-0 rounded-full"
              onClick={() => setSeen(state)}
            >
              <span aria-hidden="true">✕</span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
