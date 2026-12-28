"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  lookBack,
  parseSmartPricing,
  planSmartPrices,
  priceNights,
  PRICING_MODES,
  settingsProblems,
  type PricingMode,
  type SmartPricingSettings,
} from "@pms/core";
import {
  factorText,
  mainReason,
  roughMoney,
  signedMoney,
  signedPercent,
  type Say,
} from "@/components/smart-pricing-text";
import { parsePrice, priceInput } from "@/components/calendar-price";
import { ReadOnly, useMay } from "@/components/doors";
import {
  Alert,
  announce,
  Button,
  Card,
  Chip,
  cn,
  Table,
  TBody,
  Td,
  Th,
  THead,
  Tr,
} from "@/components/ui";
import { arrow, day, money } from "@/lib/format";
import type { StudioData } from "@/server/smart-pricing";
import {
  applySmartPricingAction,
  copySmartPricingAction,
  saveSmartPricingAction,
  setNightPriceAction,
  undoSmartPricingAction,
} from "../smart-pricing.actions";
import { ChartLegend, PriceChart, type ChartNight } from "./price-chart";
import {
  CopyCard,
  EventsCard,
  FineTuningCard,
  GoalCard,
  PricesCard,
  SeasonsCard,
} from "./settings-cards";
import { LookBackCard } from "./look-back";
import { WhyPrice } from "./why-price";

const RANGES = [30, 90, 180, 365] as const;
const FIRST_ROWS = 12;

type Note = { tone: "success" | "error" | "info"; text: string; undo?: string | null };

const average = (xs: readonly number[]): number | null =>
  xs.length === 0 ? null : Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

/**
 * The pricing studio (spec 06 §6.5). The rules run in the browser, the same functions the
 * nightly run uses, so moving a number redraws every price at once and nothing is saved until
 * the manager says so.
 */
export function SmartPricingStudio({
  data,
  lastRunText,
  start,
}: {
  data: StudioData;
  /** "2 hours ago", worked out on the server so both renders agree. */
  lastRunText: string | null;
  /** The night to open with, from a link in the calendar. */
  start: string | null;
}) {
  const t = useTranslations("smartPricing");
  const say = t as unknown as Say;
  const locale = useLocale();
  const { plan, today } = data;
  const cur = plan.currency;
  /** A viewer sees every price and its reasons; what would change something is not there. */
  const edits = useMay()("yield_rule:update");
  const m = (minor: number | null): string => money(minor, cur, locale);

  const first = (): SmartPricingSettings =>
    data.plan.configured || !data.learned
      ? data.settings
      : {
          ...data.settings,
          mode: "suggest",
          baseMinor: data.learned.baseMinor,
          minMinor: data.learned.minMinor,
          maxMinor: data.learned.maxMinor,
          monthBps: data.learned.monthBps,
          weekdayBps: data.learned.weekdayBps,
        };
  const [settings, setSettings] = useState(first);
  const [range, setRange] = useState<(typeof RANGES)[number]>(90);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, act] = useTransition();
  const change = (patch: Partial<SmartPricingSettings>) => {
    setSettings((s) => ({ ...s, ...patch }));
    setPicked(new Set());
  };
  // a save bumps the version: the form then shows what was stored, not what was typed
  const version = useRef(plan.version);
  useEffect(() => {
    if (version.current === plan.version) return;
    version.current = plan.version;
    setSettings(data.settings);
  }, [plan.version, data.settings]);

  const problems = settingsProblems(settings);
  const ready = problems.length === 0;
  const dirty =
    JSON.stringify(parseSmartPricing(settings)) !== JSON.stringify(data.settings) ||
    !plan.configured;

  const ctx = useMemo(
    () => ({ today, currency: cur, pace: data.pace, nearby: new Map(data.nearby) }),
    [today, cur, data.pace, data.nearby],
  );
  const priced = useMemo(
    () => (settingsProblems(settings).length > 0 ? [] : priceNights(settings, data.nights, ctx)),
    [settings, data.nights, ctx],
  );
  const result = useMemo(
    () =>
      priced.length === 0
        ? null
        : planSmartPrices({
            ratePlanId: plan.ratePlanId,
            nights: priced,
            current: new Map(
              data.nights.map((n) => [
                n.date,
                {
                  ...(n.rateMinor === undefined ? {} : { rate: n.rateMinor }),
                  ...(n.minStay === undefined ? {} : { minStay: n.minStay }),
                },
              ]),
            ),
            handEditedAt: new Map(
              data.nights.flatMap((n) => (n.handEditedAt ? [[n.date, n.handEditedAt]] : [])),
            ),
            keepSince: plan.startedAt,
            usualMinStay: new Map(
              data.nights.flatMap((n) => (n.usualMinStay ? [[n.date, n.usualMinStay]] : [])),
            ),
            guardRails: data.guardRails,
            nowIso: `${today}T12:00:00Z`,
            today,
          }),
    [priced, data, plan.ratePlanId, plan.startedAt, today],
  );
  const past = useMemo(
    () =>
      settingsProblems(settings).length > 0 || data.past.length === 0
        ? null
        : lookBack(settings, data.past, cur),
    [settings, data.past, cur],
  );

  const chart: ChartNight[] = data.nights.slice(0, range).map((n, i) => {
    const p = priced[i];
    return {
      date: n.date,
      status:
        p?.status ?? (n.sellable <= 0 ? "blocked" : n.booked >= n.sellable ? "booked" : "open"),
      now: n.rateMinor ?? null,
      smart: p?.status === "open" ? p.priceMinor : null,
    };
  });
  const [selected, setSelected] = useState(
    () => data.nights.find((n) => n.date === start)?.date ?? "",
  );
  const chosen =
    selected && data.nights.some((n) => n.date === selected)
      ? selected
      : (result?.changes[0]?.date ?? chart.find((n) => n.status === "open")?.date ?? today);
  const at = data.nights.findIndex((n) => n.date === chosen);
  const night = priced[at];
  const state = data.nights[at];
  const kept = new Set(result?.kept);
  const refused = new Map(result?.refused.map((r) => [r.date, r.reason]));

  const open = priced
    .map((p, i) => ({ p, now: data.nights[i]!.rateMinor }))
    .filter((x) => x.p.status === "open")
    .slice(0, 30);
  const nowAvg = average(open.flatMap((x) => (x.now === undefined ? [] : [x.now])));
  const smartAvg = average(open.map((x) => x.p.priceMinor));
  const changes = result?.changes ?? [];

  const say_ = (n: Note) => {
    setNote(n);
    announce(n.text);
  };
  const failed = (code: string) =>
    say_({
      tone: "error",
      text: t.has(`failed.${code.split(".").at(-1)!}`)
        ? t(`failed.${code.split(".").at(-1)!}` as never)
        : t("failed.other"),
    });
  const run = (fn: () => Promise<void>) =>
    act(async () => {
      setNote(null);
      try {
        await fn();
      } catch {
        failed("other");
      }
    });
  const ref = { propertyId: plan.propertyId, ratePlanId: plan.ratePlanId };

  const save = async (next: SmartPricingSettings): Promise<boolean> => {
    const r = await saveSmartPricingAction({ ...ref, settings: { ...next } });
    if (!r.ok) {
      failed(r.code);
      return false;
    }
    say_(
      next.mode === "automatic" && r.changed > 0
        ? { tone: "success", text: t("done.automatic", { n: r.changed }), undo: r.operationId }
        : { tone: "success", text: t(`done.saved.${next.mode}`) },
    );
    return true;
  };
  const apply = (dates?: string[], handBack = false) =>
    run(async () => {
      if (dirty && !(await save(settings))) return;
      const r = await applySmartPricingAction({
        ...ref,
        ...(dates ? { dates } : {}),
        ...(handBack ? { handBack } : {}),
      });
      if (!r.ok) return failed(r.code);
      setPicked(new Set());
      say_({ tone: "success", text: t("done.applied", { n: r.changed }), undo: r.operationId });
    });
  const undo = (operationId: string) =>
    run(async () => {
      const r = await undoSmartPricingAction({ propertyId: plan.propertyId, operationId });
      if (!r.ok) return failed(r.code);
      say_({ tone: "info", text: t("done.undone", { n: r.nights }) });
    });
  const setMode = (mode: PricingMode) => change({ mode });
  /** Nights are picked and applied by hand until the rules do it themselves. */
  const picks = edits && settings.mode !== "automatic";
  const rows = all ? changes : changes.slice(0, FIRST_ROWS);
  const byDate = new Map(priced.map((p) => [p.date, p]));
  const nowOf = new Map(data.nights.map((n) => [n.date, n]));

  return (
    <div className="flex flex-col gap-5 pb-20" data-testid="smart-pricing-studio">
      {note ? (
        <Alert
          tone={note.tone}
          data-testid="smart-pricing-note"
          className="flex flex-wrap items-center gap-x-3"
        >
          {note.text}{" "}
          {note.undo ? (
            <button
              type="button"
              className="font-semibold underline"
              disabled={busy}
              onClick={() => undo(note.undo!)}
              data-testid="undo-run"
            >
              {t("undo")}
            </button>
          ) : null}
        </Alert>
      ) : null}
      {!plan.configured && data.learned ? (
        <Alert tone="info" live={false} title={t("firstNumbers.title")}>
          {t(`firstNumbers.${data.learned.source}`, { n: data.learned.nights })}
        </Alert>
      ) : null}
      {data.paused ? (
        <Alert tone="warning" live={false}>
          {t("paused")}
        </Alert>
      ) : null}
      {data.importRuns ? (
        <Alert tone="warning" live={false}>
          {t("importRuns")}
        </Alert>
      ) : null}

      <Card id="mode">
        <fieldset
          role="radiogroup"
          aria-label={t("mode.title")}
          disabled={!edits}
          className="grid grid-cols-3 gap-1.5 sm:gap-3"
        >
          {PRICING_MODES.map((mode) => (
            <label
              key={mode}
              className="flex min-h-11 cursor-pointer items-center justify-center gap-2.5 rounded-control border border-border-control p-2 text-[13px] hover:bg-surface-secondary has-checked:border-accent has-checked:bg-selected has-checked:ring-1 has-checked:ring-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent sm:items-start sm:justify-start sm:p-3.5 sm:text-sm"
            >
              <input
                type="radio"
                name="mode"
                value={mode}
                checked={settings.mode === mode}
                disabled={mode === "automatic" && data.importRuns}
                onChange={() => setMode(mode)}
                data-testid={`mode-${mode}`}
                className="sr-only sm:not-sr-only sm:mt-0.5 sm:size-4 sm:shrink-0 sm:accent-accent sm:outline-none"
              />
              <span>
                <span className="font-semibold">{t(`mode.${mode}`)}</span>
                <span className="hidden text-xs leading-relaxed text-muted sm:block">
                  {t(`mode.${mode}Hint`)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="mt-2.5 text-xs text-muted sm:hidden">{t(`mode.${settings.mode}Hint`)}</p>
        {lastRunText && data.settings.mode !== "off" ? (
          <p className="mt-3 text-xs text-muted">
            {data.settings.mode === "automatic"
              ? t("lastRun.automatic", { when: lastRunText, n: data.lastRun?.changed ?? 0 })
              : t("lastRun.suggest", { when: lastRunText })}{" "}
            {edits && data.canUndo && data.lastRun?.operationId ? (
              <button
                type="button"
                className="font-semibold text-accent underline"
                disabled={busy}
                onClick={() => undo(data.lastRun!.operationId!)}
              >
                {t("lastRun.undo")}
              </button>
            ) : null}
          </p>
        ) : null}
      </Card>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card
          title={t("chart.title")}
          description={
            ready && nowAvg !== null && smartAvg !== null
              ? t("chart.summary", {
                  n: open.length,
                  now: roughMoney(nowAvg, cur, locale),
                  smart: roughMoney(smartAvg, cur, locale),
                  change: signedPercent(
                    Math.round(((smartAvg - nowAvg) * 10_000) / Math.max(1, nowAvg) / 100) * 100,
                    locale,
                  ),
                })
              : ready
                ? t("chart.noPrices")
                : t(`problem.${problems[0]!}`)
          }
        >
          <div className="mb-2 flex">
            <div role="group" aria-label={t("chart.range")} className="-ms-2 flex gap-1">
              {RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={range === r}
                  onClick={() => setRange(r)}
                  className="h-7 rounded-full px-2.5 text-xs font-semibold text-muted hover:bg-default aria-pressed:bg-foreground aria-pressed:text-background pointer-coarse:h-11"
                >
                  {t("chart.nights", { n: r })}
                </button>
              ))}
            </div>
          </div>
          <PriceChart
            nights={chart}
            events={settings.events}
            min={ready ? settings.minMinor : null}
            max={ready ? settings.maxMinor : null}
            currency={cur}
            selected={chosen}
            onSelect={setSelected}
          />
          <ChartLegend />
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-xs font-semibold text-muted select-none">
              {t("chart.table")}
            </summary>
            <div className="scrollbar mt-2 max-h-80 overflow-y-auto">
              <Table dense>
                <THead className="sticky top-0">
                  <Tr>
                    <Th>{t("table.night")}</Th>
                    <Th>{t("table.status")}</Th>
                    <Th className="text-end">{t("series.now")}</Th>
                    <Th className="text-end">{t("series.smart")}</Th>
                  </Tr>
                </THead>
                <TBody>
                  {chart.map((n) => (
                    <Tr key={n.date}>
                      <Td>{day(n.date, locale)}</Td>
                      <Td className="text-muted">{t(`status.${n.status}`)}</Td>
                      <Td className="text-end tabular-nums">{m(n.now)}</Td>
                      <Td className="text-end tabular-nums">{m(n.smart)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </div>
          </details>
        </Card>

        <Card
          title={day(chosen, locale)}
          actions={
            <Chip size="sm" color={night?.status === "open" ? "success" : "default"}>
              {t(`status.${night?.status ?? "open"}`)}
            </Chip>
          }
          data-testid="why-card"
          className="xl:sticky xl:top-20"
        >
          {night && state ? (
            <div aria-live="polite">
              <p className="mb-2 text-sm text-muted">
                {night.status !== "open"
                  ? t(`why.${night.status}`)
                  : state.rateMinor === undefined
                    ? t("why.unpriced")
                    : state.rateMinor === night.priceMinor
                      ? t("why.same", { price: m(night.priceMinor) })
                      : t("why.change", { now: m(state.rateMinor), smart: m(night.priceMinor) })}
              </p>
              <WhyPrice night={night} currency={cur} minStayNow={state.minStay ?? 1} />
              {refused.has(chosen) ? (
                <p className="mt-3 rounded-control bg-warning-soft px-3 py-2 text-xs text-warning-soft-foreground">
                  {t("why.refused", { reason: refused.get(chosen)! })}
                </p>
              ) : null}
              {kept.has(chosen) ? (
                <div className="mt-3 rounded-control bg-default px-3 py-2.5 text-xs">
                  <p>{t("why.kept", { price: m(state.rateMinor ?? null) })}</p>
                  {edits ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="mt-2"
                      disabled={busy}
                      onClick={() => apply([chosen], true)}
                    >
                      {t("why.handBack")}
                    </Button>
                  ) : null}
                </div>
              ) : night.status === "open" && edits ? (
                <OwnPrice
                  key={chosen}
                  minor={state.rateMinor ?? night.priceMinor}
                  currency={cur}
                  busy={busy}
                  automatic={data.settings.mode === "automatic"}
                  onPrice={(priceMinor) =>
                    run(async () => {
                      const r = await setNightPriceAction({ ...ref, date: chosen, priceMinor });
                      if (!r.ok) return failed(r.code);
                      say_({
                        tone: "success",
                        text: t("done.own", { night: day(chosen, locale), price: m(priceMinor) }),
                        undo: r.operationId,
                      });
                    })
                  }
                />
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted">
              {problems[0] ? t(`problem.${problems[0]}`) : t("why.none")}
            </p>
          )}
        </Card>
      </div>

      {ready ? (
        <Card
          title={t("changes.title", { n: changes.length })}
          description={
            changes.length === 0
              ? t("changes.none")
              : settings.mode === "automatic"
                ? t("changes.automatic")
                : picks
                  ? t("changes.lead")
                  : undefined
          }
          actions={
            changes.length > 0 && picks ? (
              <Button
                disabled={busy}
                onClick={() => apply(picked.size > 0 ? [...picked] : undefined)}
                data-testid="apply-prices"
              >
                {picked.size > 0
                  ? t("changes.applySome", { n: picked.size })
                  : t("changes.applyAll", { n: changes.length })}
              </Button>
            ) : null
          }
          id="changes"
        >
          {changes.length > 0 ? (
            <>
              <Table dense variant="secondary">
                <THead>
                  <Tr>
                    {picks ? (
                      <Th className="w-10">
                        <span className="sr-only">{t("changes.pick")}</span>
                      </Th>
                    ) : null}
                    <Th>{t("table.night")}</Th>
                    <Th className="hidden text-end sm:table-cell">{t("series.now")}</Th>
                    <Th className="text-end">{t("series.smart")}</Th>
                    <Th className="hidden sm:table-cell">{t("table.reason")}</Th>
                  </Tr>
                </THead>
                <TBody>
                  {rows.map((c) => {
                    const p = byDate.get(c.date)!;
                    const now = nowOf.get(c.date)?.rateMinor;
                    const why = mainReason(p.factors);
                    const reason =
                      [
                        why ? factorText(why, say, cur, locale).label : null,
                        p.minStay === null ? null : t("changes.stay", { n: p.minStay }),
                      ]
                        .filter(Boolean)
                        .join(" · ") || t("changes.base");
                    return (
                      <Tr key={c.date} data-testid="price-change">
                        {picks ? (
                          <Td>
                            <input
                              type="checkbox"
                              checked={picked.has(c.date)}
                              aria-label={day(c.date, locale)}
                              onChange={(e) => {
                                const next = new Set(picked);
                                if (e.target.checked) next.add(c.date);
                                else next.delete(c.date);
                                setPicked(next);
                              }}
                              className="size-4.5 accent-accent"
                            />
                          </Td>
                        ) : null}
                        <Td>
                          <button
                            type="button"
                            className="font-semibold whitespace-nowrap underline-offset-2 hover:underline"
                            onClick={() => {
                              setSelected(c.date);
                              document
                                .querySelector('[data-testid="why-card"]')
                                ?.scrollIntoView({ block: "center" });
                            }}
                          >
                            {day(c.date, locale)}
                          </button>
                          <span className="block text-xs text-muted sm:hidden">{reason}</span>
                        </Td>
                        <Td className="hidden text-end text-muted tabular-nums sm:table-cell">
                          {m(now ?? null)}
                        </Td>
                        <Td className="text-end tabular-nums">
                          {now !== undefined && now !== p.priceMinor ? (
                            <span className="text-muted sm:hidden">
                              {m(now)} {arrow(locale)}{" "}
                            </span>
                          ) : null}
                          <span className="font-semibold">{m(p.priceMinor)}</span>
                          {now !== undefined && now !== p.priceMinor ? (
                            <span className="block text-xs text-muted">
                              {signedMoney(p.priceMinor - now, cur, locale)}
                            </span>
                          ) : null}
                        </Td>
                        <Td className="hidden text-muted sm:table-cell">{reason}</Td>
                      </Tr>
                    );
                  })}
                </TBody>
              </Table>
              {changes.length > FIRST_ROWS ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-2"
                  aria-expanded={all}
                  onClick={() => setAll(!all)}
                >
                  {all ? t("changes.fewer") : t("changes.more", { n: changes.length })}
                </Button>
              ) : null}
            </>
          ) : null}
          {kept.size + refused.size > 0 ? (
            <p className="mt-3 text-xs text-muted">
              {[
                kept.size > 0 ? t("changes.kept", { n: kept.size }) : null,
                refused.size > 0 ? t("changes.refused", { n: refused.size }) : null,
              ]
                .filter(Boolean)
                .join(" ")}
            </p>
          ) : null}
        </Card>
      ) : null}

      {past ? <LookBackCard past={past} currency={cur} /> : null}

      <h2 className="mt-2 font-display text-xl font-bold">{t("rules")}</h2>
      <ReadOnly unless="yield_rule:update">
        <PricesCard settings={settings} change={change} currency={cur} learned={data.learned} />
        <GoalCard settings={settings} change={change} />
        <SeasonsCard settings={settings} change={change} learned={data.learned} />
        <EventsCard settings={settings} change={change} today={today} />
        <FineTuningCard settings={settings} change={change} />
      </ReadOnly>
      {edits && plan.configured && !dirty ? (
        <CopyCard
          others={data.others}
          busy={busy}
          onCopy={(to) =>
            run(async () => {
              const r = await copySmartPricingAction({ ratePlanId: plan.ratePlanId, to });
              if (!r.ok) return failed(r.code);
              say_({ tone: "success", text: t("done.copied", { n: r.copied }) });
            })
          }
        />
      ) : null}
      <p className="max-w-prose text-xs text-muted">
        {data.paceFrom === null ? t("basis.none") : t(`basis.${data.paceFrom}`)} {t("basis.market")}
      </p>

      {edits && dirty ? (
        <div
          className={cn(
            "sticky bottom-20 z-20 flex flex-wrap items-center gap-3 rounded-card border border-border bg-surface px-4 py-3 shadow-float lg:bottom-4",
          )}
          role="region"
          aria-label={t("save.title")}
          data-testid="save-bar"
        >
          <p className="min-w-0 flex-1 basis-52 text-sm">
            {ready || settings.mode === "off"
              ? settings.mode === "automatic"
                ? t("save.automatic", { n: changes.length })
                : t("save.waiting")
              : t(`problem.${problems[0]!}`)}
          </p>
          {plan.configured ? (
            <Button variant="ghost" disabled={busy} onClick={() => setSettings(data.settings)}>
              {t("save.discard")}
            </Button>
          ) : null}
          <Button
            disabled={busy || (!ready && settings.mode !== "off")}
            onClick={() => run(async () => void (await save(settings)))}
            data-testid="save-smart-pricing"
          >
            {busy ? t("save.saving") : t("save.do")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** "Set my own price": the escape hatch beside every explanation. */
function OwnPrice({
  minor,
  currency,
  busy,
  automatic,
  onPrice,
}: {
  minor: number;
  currency: string;
  busy: boolean;
  automatic: boolean;
  onPrice: (minor: number) => void;
}) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(priceInput(minor, currency, locale));
  const value = parsePrice(text, currency);
  if (!open)
    return (
      <Button variant="ghost" size="sm" className="-ms-3 mt-2" onClick={() => setOpen(true)}>
        {t("own.open")}
      </Button>
    );
  return (
    <form
      className="mt-3 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) onPrice(value);
      }}
    >
      <input
        autoFocus
        inputMode="decimal"
        aria-label={t("own.label")}
        data-testid="own-price"
        aria-invalid={value ? undefined : true}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="h-9.5 w-28 rounded-control border border-border-control bg-surface px-3 text-sm font-semibold tabular-nums aria-invalid:border-danger"
      />
      <Button type="submit" size="sm" disabled={busy || !value} data-testid="save-own-price">
        {t("own.save")}
      </Button>
      {automatic ? <p className="basis-full text-xs text-muted">{t("own.keeps")}</p> : null}
    </form>
  );
}
