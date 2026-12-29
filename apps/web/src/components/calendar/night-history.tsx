"use client";

import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Kbd } from "@/components/calendar-shared";
import { Button } from "@/components/ui";
import { dateThere, moment, money, onward, shortStay, written } from "@/lib/format";
import { useRemembered } from "@/lib/use-remembered";
import type { NightView } from "@/server/night";
import type { NightChangeView } from "@/server/price-history";
import { moves, moveText, pricesOf, whoText, type Move, type Say } from "./history-words";

/** What came of putting a change back: words to show and the way to undo it, or why it was not done. */
export type PutBackAnswer =
  | { ok: true; text: string; undo: { id: string; propertyId: string } | null }
  | { ok: false; text: string | null };

/** Whether the history of a night stands open: whoever works with it finds it open the next time. */
export const useHistoryOpen = () => useRemembered("pms.calendar.history", false);

/** Takes the keyboard to the history of the night the panel is about, at the top of the panel. */
export const goToHistory = (): void => {
  requestAnimationFrame(() => {
    const summary = document.getElementById("night-history");
    summary?.focus({ preventScroll: true });
    summary?.parentElement?.scrollIntoView({ block: "start" });
  });
};

/** Written by the calendar itself when it was filled: nobody has changed anything yet. */
const STARTED = new Set(["seed", "horizon", "derived"]);
/** Changes shown at once; older ones are one press away. */
const SHOWN = 6;

/** On the clock of the listing, and with its year when that is another one. */
function when(iso: string, zone: string, locale: string): string {
  const year = (at: string) => dateThere(at, zone).slice(0, 4);
  return year(iso) === year(new Date().toISOString())
    ? moment(iso, locale, zone)
    : written(
        new Date(iso),
        { timeZone: zone, dateStyle: "medium", timeStyle: "short", hourCycle: "h23" },
        locale,
      );
}

/**
 * Who or what changed a night, when, and from what to what (spec 06 CAL-8): a price nobody
 * remembers setting is the usual question, and having the old one back the usual answer.
 */
export function NightHistory({
  night,
  currency,
  hotkey,
  onAgain,
  onPutBack,
}: {
  /** Undefined while it is being read, null when it could not be. */
  night: NightView | null | undefined;
  currency: string;
  /** The strip opens it with a key; the month has no keyboard of its own. */
  hotkey?: boolean;
  onAgain: () => void;
  onPutBack: (answer: PutBackAnswer) => void;
}) {
  const t = useTranslations("priceHistory");
  const say = t as unknown as Say;
  const locale = useLocale();
  const [open, setOpen] = useHistoryOpen();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const box = useRef<HTMLDetailsElement>(null);
  const changes = night?.history ?? [];
  const shown = all ? changes : changes.slice(0, SHOWN);

  const putBack = async (h: NightChangeView, whole: boolean) => {
    if (!night) return;
    const { propertyId, date, version } = night;
    setBusy(h.id);
    const res = await fetch("/api/v1/pricing/put-back", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        propertyId,
        changeId: h.id,
        confirm: true,
        ...(whole ? {} : { night: date, version }),
      }),
    }).catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      onPutBack({ ok: false, text: res?.status === 409 ? t("changedMeanwhile") : null });
      return;
    }
    const r = (await res.json()) as {
      nights: unknown[];
      changedSince: number;
      undoId: string | null;
    };
    const text = [
      r.nights.length > 0 ? t("done", { n: r.nights.length }) : "",
      r.changedSince > 0 ? t("kept", { n: r.changedSince }) : "",
    ].filter(Boolean);
    onPutBack(
      text.length === 0
        ? { ok: false, text: t("changedMeanwhile") }
        : {
            ok: true,
            text: text.join(" "),
            undo: r.undoId ? { id: r.undoId, propertyId } : null,
          },
    );
  };

  return (
    <details
      ref={box}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="rounded-xl border border-border"
      data-testid="night-history"
      data-night={night?.date}
    >
      <summary
        id="night-history"
        className="cursor-pointer px-3 py-2 font-semibold text-muted select-none pointer-coarse:py-3"
        aria-keyshortcuts={hotkey ? "h" : undefined}
        onClick={() =>
          requestAnimationFrame(() => box.current?.scrollIntoView({ block: "nearest" }))
        }
      >
        {t("title")}
        {changes.length > 0 ? ` · ${String(changes.length)}` : ""}
        {hotkey ? (
          <span aria-hidden="true" className="float-end hidden lg:inline-flex">
            <Kbd>H</Kbd>
          </span>
        ) : null}
      </summary>
      <div className="flex flex-col gap-3 border-t border-border p-3">
        {night === undefined ? (
          <p className="text-muted" role="status">
            {t("loading")}
          </p>
        ) : night === null ? (
          <div className="flex flex-wrap items-center gap-2" role="alert">
            <p className="flex-1">{t("failed")}</p>
            <Button size="sm" variant="secondary" onClick={onAgain}>
              {t("again")}
            </Button>
          </div>
        ) : changes.length === 0 ? (
          <p className="text-muted" data-testid="history-empty">
            {night.last && !STARTED.has(night.last.source)
              ? `${whoText(night.last, night.follows, say)} · ${when(night.last.at, night.timezone, locale)}`
              : t("never")}
          </p>
        ) : (
          <>
            <PriceSteps prices={pricesOf(changes)} currency={currency} />
            <ol className="flex flex-col" data-testid="history-changes">
              {shown.map((h) => (
                <Change
                  key={h.id}
                  h={h}
                  who={whoText(h, night.follows, say)}
                  at={when(h.at, night.timezone, locale)}
                  currency={currency}
                  busy={busy}
                  onBack={(whole) => void putBack(h, whole)}
                />
              ))}
            </ol>
            {changes.length > shown.length ? (
              <Button
                size="sm"
                variant="ghost"
                className="self-start"
                onClick={() => setAll(true)}
                data-testid="history-older"
              >
                {t("older", { n: changes.length - shown.length })}
              </Button>
            ) : null}
            <p className="text-[11px] text-muted">
              {night.follows
                ? `${t("putBackThere", { plan: night.follows })} `
                : night.smart && changes.some((h) => h.canPutBack)
                  ? `${t("keepsHand")} `
                  : ""}
              {t("months")}
            </p>
          </>
        )}
      </div>
    </details>
  );
}

/** One change of the night: what moved, who did it, and one press to have it back. */
function Change({
  h,
  who,
  at,
  currency,
  busy,
  onBack,
}: {
  h: NightChangeView;
  who: string;
  at: string;
  currency: string;
  /** The change that is being put back right now. */
  busy: string | null;
  onBack: (whole: boolean) => void;
}) {
  const t = useTranslations("priceHistory");
  const say = t as unknown as Say;
  const locale = useLocale();
  const was = h.change.rate?.[0];
  const many = h.others + 1;
  return (
    <li
      className="relative flex flex-col gap-1 border-s border-border ps-4 pb-4 last:border-transparent last:pb-0"
      data-testid="history-change"
      data-source={h.source}
    >
      <span
        aria-hidden="true"
        className={`absolute -start-[4.5px] top-1 size-2 rounded-full ring-4 ring-surface ${h.by ? "bg-foreground" : "bg-accent"}`}
      />
      <ul className="flex flex-col gap-0.5">
        {moves(h.change, say, currency, locale).map((m) => (
          <li key={m.of}>
            <span className="sr-only">{moveText(m, say)}</span>
            <Moved m={m} arrow={onward(locale)} />
          </li>
        ))}
      </ul>
      <p className="text-muted">
        {who} ·{" "}
        <time dateTime={h.at} className="whitespace-nowrap">
          {at}
        </time>
      </p>
      {h.nightCount > 1 ? (
        <p className="text-muted">
          {t("wider", { n: h.nightCount, range: shortStay(h.firstNight, h.lastNight, locale) })}
        </p>
      ) : null}
      {h.canPutBack ? (
        <div className="mt-1 flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="tertiary"
            disabled={busy !== null}
            onClick={() => onBack(false)}
            data-testid="put-back"
          >
            {busy === h.id
              ? t("puttingBack")
              : was === undefined || was === null
                ? t("putBackRules")
                : t("putBack", { price: money(was, currency, locale) })}
          </Button>
          {h.others > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => onBack(true)}
              data-testid="put-back-all"
            >
              {t("putBackAll", { all: many === h.nightCount ? "yes" : "no", n: many })}
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** "€120 → €148": a price needs no word in front of it, a rule does. */
function Moved({ m, arrow }: { m: Move; arrow: string }) {
  if (m.to === undefined)
    return (
      <span aria-hidden="true" className="font-semibold">
        {m.what}
      </span>
    );
  return (
    <span aria-hidden="true" className={m.of === "rate" ? "text-[13px]" : ""}>
      {m.of === "rate" ? "" : `${m.what} `}
      <bdi className="text-muted">{m.from}</bdi> <span className="text-muted">{arrow}</span>{" "}
      <bdi className="font-bold">{m.to}</bdi>
    </span>
  );
}

const W = 132;
const H = 34;
const PAD = 5;

/** The last prices as steps, one for each change: the list under it says the same in words. */
function PriceSteps({ prices, currency }: { prices: number[]; currency: string }) {
  const t = useTranslations("priceHistory");
  const locale = useLocale();
  if (prices.length < 3) return null;
  const cur = (minor: number) => money(minor, currency, locale);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const step = (W - 2 * PAD) / prices.length;
  const x = (i: number) => PAD + i * step;
  const y = (p: number) => H - PAD - ((p - low) / (high - low || 1)) * (H - 2 * PAD);
  const path = prices
    .map(
      (p, i) =>
        `${i === 0 ? `M${String(x(0))} ${String(y(p))}` : `V${String(y(p))}`}H${String(x(i + 1))}`,
    )
    .join("");
  return (
    <div className="flex items-center justify-between gap-3">
      <p className="text-muted">{t("between", { low: cur(low), high: cur(high) })}</p>
      <svg
        viewBox={`0 0 ${String(W)} ${String(H)}`}
        width={W}
        height={H}
        role="img"
        aria-label={`${t("chart")}: ${prices.map(cur).join(", ")}`}
        className="shrink-0 rtl:-scale-x-100"
        data-testid="history-steps"
      >
        <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
        <circle
          cx={x(prices.length)}
          cy={y(prices.at(-1)!)}
          r="4"
          fill="var(--accent)"
          stroke="var(--surface)"
          strokeWidth="2"
        />
        {prices.map((p, i) => (
          <rect key={i} x={x(i)} y="0" width={step} height={H} fill="transparent">
            <title>{cur(p)}</title>
          </rect>
        ))}
      </svg>
    </div>
  );
}
