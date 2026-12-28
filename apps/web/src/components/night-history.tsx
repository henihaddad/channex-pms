"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { nightHistoryAction, putBackAction } from "@/app/(console)/calendar/calendar.actions";
import { money, written } from "@/lib/format";
import type { NightHistory as History } from "@/server/price-history";
import { addDays, SyncMark } from "./calendar-shared";
import Link from "./link";
import { nightRange } from "./opportunity-text";
import { changeLines, lineText, whoText, type Say } from "./price-history-text";
import { announce, buttonClasses } from "./ui";
import { useMay } from "@/components/doors";

/** The night somebody asked about, with the names that are known before the history is. */
export interface HistoryOf {
  propertyId: string;
  ratePlanId: string;
  night: string;
  listing: string;
  plan: string;
  /** Some channel shows this listing, so whether it has the price is worth telling. */
  onChannels: boolean;
}

/** "Friday 1 January 2027" */
const longNight = (iso: string, locale: string) =>
  written(new Date(`${iso}T00:00:00Z`), { dateStyle: "full" }, locale);
/** "26 Dec, 02:04", at the listing's clock; with its year when that is another one. */
const when = (iso: string, timeZone: string, locale: string) =>
  written(
    new Date(iso),
    {
      day: "numeric",
      month: "short",
      ...(iso.startsWith(new Date().toISOString().slice(0, 4)) ? {} : { year: "numeric" }),
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    },
    locale,
  );

/** Written by the calendar itself when it was filled: not a change anybody made. */
const STARTED = ["seed", "horizon", "derived"];

/**
 * The price history of one night (spec 06 CAL-8), beside the calendar: who or what changed it,
 * what it was, whether the channels have it, and one press to put it back.
 */
export function NightHistory({
  of,
  versionOf,
  onClose,
  onPutBack,
}: {
  of: HistoryOf;
  /** What the calendar behind it knows of a night: a new version is a new line in the history. */
  versionOf: (night: string) => number | undefined;
  onClose: () => void;
  onPutBack: (undo: { id: string; propertyId: string }) => void;
}) {
  const t = useTranslations("priceHistory");
  const say = t as unknown as Say;
  const locale = useLocale();
  const edits = useMay()("ari:update_rate");
  const dialog = useRef<HTMLDialogElement>(null);
  const asked = useRef(0);
  const [night, setNight] = useState(of.night);
  const [data, setData] = useState<History | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const { propertyId, ratePlanId } = of;
  const load = useCallback(
    async (of: string) => {
      const mine = ++asked.current;
      const h = await nightHistoryAction({ propertyId, ratePlanId, night: of }).catch(() => null);
      if (asked.current !== mine) return;
      setData(h);
      setFailed(h === null);
    },
    [propertyId, ratePlanId],
  );
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const version = versionOf(night);
  useEffect(() => {
    void load(night);
  }, [load, night, version]);

  const go = (days: 1 | -1) => {
    setNotice("");
    setNight((n) => addDays(n, days));
  };
  const putBack = async (changeId: string) => {
    if (!data?.now) return;
    setBusy(changeId);
    const r = await putBackAction({
      propertyId,
      ratePlanId,
      night,
      changeId,
      version: data.now.version,
    }).catch(() => ({ ok: false as const }));
    await load(night);
    setBusy(null);
    if (r.ok) {
      setNotice("");
      announce(t("by.put_back"));
      onPutBack({ id: r.undoId, propertyId });
    } else setNotice(t("changedMeanwhile"));
  };

  const shown = data?.night === night ? data : null;
  const now = shown?.now ?? null;
  const at = (iso: string) => when(iso, shown?.timezone ?? "UTC", locale);
  const smart = shown?.changes.some((c) => c.source === "smart_pricing") ?? false;

  return (
    <dialog
      ref={dialog}
      aria-labelledby="night-history-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) dialog.current?.close();
      }}
      className="ms-auto me-0 h-dvh max-h-dvh w-full max-w-[420px] overscroll-contain border-s border-border bg-surface p-0 text-start text-foreground shadow-float backdrop:bg-foreground/30 max-lg:mt-auto max-lg:h-[88dvh] max-lg:max-w-none max-lg:rounded-t-[20px] max-lg:border-s-0"
      data-testid="night-history"
      data-night={night}
    >
      <div className="flex min-h-full flex-col">
        <header className="sticky top-0 z-10 border-b border-border bg-surface px-5 pt-4 pb-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-bold tracking-wider text-muted uppercase">{t("title")}</p>
            <div className="flex items-center gap-1">
              {(
                [
                  [-1, "before", "‹"],
                  [1, "after", "›"],
                ] as const
              ).map(([days, name, glyph]) => (
                <button
                  key={name}
                  type="button"
                  aria-label={t(name)}
                  title={t(name)}
                  onClick={() => go(days)}
                  className="grid size-8 place-items-center rounded-full text-xl leading-none text-muted hover:bg-default hover:text-foreground pointer-coarse:size-11"
                  data-testid={`history-${name}`}
                >
                  <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
                    {glyph}
                  </span>
                </button>
              ))}
              <button
                type="button"
                autoFocus
                onClick={() => dialog.current?.close()}
                className={buttonClasses("ghost", "sm")}
                data-testid="history-close"
              >
                {t("close")}
              </button>
            </div>
          </div>
          <h2
            id="night-history-title"
            className="mt-1 font-display text-xl font-bold first-letter:uppercase"
          >
            {longNight(night, locale)}
          </h2>
          <p className="truncate text-[13px] text-muted">
            <bdi>{of.listing}</bdi> · <bdi>{of.plan}</bdi>
          </p>
        </header>

        {failed ? (
          <div className="flex flex-col items-start gap-3 p-5 text-sm" role="alert">
            <p>{t("failed")}</p>
            <button
              type="button"
              className={buttonClasses("secondary", "md")}
              onClick={() => void load(night)}
            >
              {t("again")}
            </button>
          </div>
        ) : !shown ? (
          <p className="p-5 text-sm text-muted" role="status">
            {t("loading")}
          </p>
        ) : !now ? (
          <p className="p-5 text-sm text-muted">{t("outside")}</p>
        ) : (
          <div className="flex flex-1 flex-col gap-5 p-5 text-sm">
            <section className="rounded-card bg-default p-4">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <p className="text-xs text-muted">{t("now")}</p>
                  <p
                    className="font-display text-3xl leading-tight font-bold"
                    data-testid="history-now"
                  >
                    {now.values.rate == null
                      ? t("noPrice")
                      : money(now.values.rate, shown.currency, locale)}
                  </p>
                </div>
                <PriceSteps history={shown} label={t("chart")} locale={locale} />
              </div>
              {of.onChannels ? (
                <p
                  className="mt-2 flex items-start gap-1.5 text-xs text-muted"
                  data-testid="history-sync"
                  data-state={now.sync}
                >
                  {now.sync === "past" ? null : <SyncMark state={now.sync} className="mt-[3px]" />}
                  <span>
                    {now.sync === "synced"
                      ? t("sent", { when: now.syncedAt ? at(now.syncedAt) : "" })
                      : now.sync === "failed"
                        ? t("refused", { why: now.problem ?? "" })
                        : now.sync === "conflicted"
                          ? t("retrying")
                          : now.sync === "past"
                            ? t("past")
                            : t("waiting")}
                  </span>
                </p>
              ) : null}
            </section>

            {notice ? (
              <p
                className="rounded-xl bg-warning-soft p-3 text-warning-soft-foreground"
                role="alert"
              >
                {notice}
              </p>
            ) : null}
            {shown.follows ? (
              <p className="text-muted">{t("followsHint", { plan: shown.follows })}</p>
            ) : null}

            {shown.changes.length === 0 ? (
              STARTED.includes(now.source) ? (
                <div data-testid="history-empty">
                  <p className="font-semibold">{t("never")}</p>
                  <p className="mt-1 text-muted">{t("neverHint")}</p>
                </div>
              ) : (
                <div data-testid="history-last">
                  <p className="font-semibold">{whoText(now, shown.follows, say)}</p>
                  <p className="mt-0.5 text-muted">{t("lastSet", { when: at(now.at) })}</p>
                  <p className="mt-2 text-muted">{t("lastSetHint")}</p>
                </div>
              )
            ) : (
              <ol className="flex flex-col" data-testid="history-changes">
                {shown.changes.map((c) => {
                  const lines = changeLines(c.change, say, shown.currency, locale);
                  const was = c.change.rate?.[0];
                  return (
                    <li
                      key={c.id}
                      data-testid="history-change"
                      data-source={c.source}
                      className="relative flex flex-col gap-1 border-s border-border ps-5 pb-6 last:border-transparent last:pb-1"
                    >
                      <span
                        aria-hidden="true"
                        className={`absolute -start-[5px] top-1.5 size-[9px] rounded-full ring-4 ring-surface ${c.by ? "bg-foreground" : "bg-accent"}`}
                      />
                      <p className="font-semibold">{whoText(c, shown.follows, say)}</p>
                      <time dateTime={c.at} className="text-xs text-muted">
                        {at(c.at)}
                      </time>
                      <ul className="mt-1 flex flex-col gap-0.5">
                        {lines.map((l) => (
                          <li key={l.what}>
                            <span className="sr-only">{lineText(l, say)}</span>
                            <span aria-hidden="true">
                              {l.what}
                              {l.to === undefined ? null : (
                                <>
                                  {" "}
                                  <bdi className="text-muted line-through decoration-border-control">
                                    {l.from}
                                  </bdi>{" "}
                                  <span className="inline-block text-muted rtl:-scale-x-100">
                                    →
                                  </span>{" "}
                                  <bdi className="font-bold">{l.to}</bdi>
                                </>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                      {c.nightCount > 1 ? (
                        <p className="text-xs text-muted">
                          {t("wider", {
                            n: c.nightCount,
                            from: nightRange(c.firstNight, c.firstNight, locale),
                            to: nightRange(c.lastNight, c.lastNight, locale),
                          })}
                        </p>
                      ) : null}
                      {c.canPutBack && edits ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void putBack(c.id)}
                          className={buttonClasses("secondary", "sm", "mt-1.5 self-start")}
                          data-testid="put-back"
                        >
                          {busy === c.id
                            ? t("puttingBack")
                            : was === undefined || was === null
                              ? t("putBackRules")
                              : t("putBack", { price: money(was, shown.currency, locale) })}
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}

            <footer className="mt-auto flex flex-col gap-2 border-t border-border pt-4 text-xs text-muted">
              {smart && !shown.follows ? (
                <>
                  <p>{t("keepsHand")}</p>
                  <p>
                    <Link
                      href={`/calendar/smart-pricing/${ratePlanId}?night=${night}`}
                      className="font-semibold text-accent underline underline-offset-2"
                    >
                      {t("why")}
                    </Link>
                  </p>
                </>
              ) : null}
              <p>
                {shown.more ? `${t("older")} ` : ""}
                {t("kept")}
              </p>
            </footer>
          </div>
        )}
      </div>
    </dialog>
  );
}

const W = 140;
const H = 44;
const PAD = 5;

/** The last prices as steps, one for each change: the list under it is the same in words. */
function PriceSteps({
  history,
  label,
  locale,
}: {
  history: History;
  label: string;
  locale: string;
}) {
  const moves = history.changes.flatMap((c) => (c.change.rate ? [c.change.rate] : [])).reverse();
  const prices = [moves[0]?.[0], ...moves.map((m) => m[1])].filter(
    (p): p is number => typeof p === "number",
  );
  if (prices.length < 3) return null;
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
    <svg
      viewBox={`0 0 ${String(W)} ${String(H)}`}
      width={W}
      height={H}
      role="img"
      aria-label={`${label}: ${prices.map((p) => money(p, history.currency, locale)).join(", ")}`}
      className="shrink-0 rtl:-scale-x-100"
      data-testid="history-steps"
    >
      <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
      <circle
        cx={x(prices.length)}
        cy={y(prices.at(-1)!)}
        r="4"
        fill="var(--accent)"
        stroke="var(--default)"
        strokeWidth="2"
      />
      {prices.map((p, i) => (
        <rect key={i} x={x(i)} y="0" width={step} height={H} fill="transparent">
          <title>{money(p, history.currency, locale)}</title>
        </rect>
      ))}
    </svg>
  );
}
