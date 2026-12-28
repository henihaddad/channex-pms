"use client";

import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  PRICING_STRATEGIES,
  PRICING_TOGGLES,
  type PricingMode,
  type SettingsProblem,
  type SmartPricingSettings,
} from "@pms/core";
import {
  applyTipsAction,
  copyPricingAction,
  dismissTipsAction,
  previewPricingAction,
  releaseNightsAction,
  savePricingAction,
  stopPricingAction,
} from "@/app/(console)/calendar/pricing/pricing.actions";
import { parsePrice, priceInput } from "@/components/calendar-price";
import {
  Alert,
  Button,
  Card,
  Chip,
  cn,
  Dialog,
  Input,
  Segmented,
  Select,
  Switch,
  useToast,
} from "@/components/ui";
import { colon, day, dayMonth, money, signed } from "@/lib/format";
import { PriceChart } from "./price-chart";
import type { PreviewNight, PricingDetail } from "./types";
import { undoPrices } from "./undo";
import { WhySteps } from "./why";

const RANGES = [30, 90, 180, 365] as const;
type Amounts = { base: string; min: string; max: string };
type Problem = SettingsProblem | "not_a_price";

const STATE_COLOUR = {
  sold: "default",
  closed: "default",
  hand: "info",
  steady: "success",
  move: "accent",
} as const;

/** Everything about one place's smart prices: the months ahead, why each night, and the controls. */
export function PricingStudio({ detail }: { detail: PricingDetail }) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const router = useRouter();
  const { place, today } = detail;
  const cur = place.currency;
  const amount = (v: number | null) => money(v, cur, locale);
  const [toast, show] = useToast();
  const [pending, start] = useTransition();

  const text = useCallback(
    (s: SmartPricingSettings): Amounts => ({
      base: priceInput(s.baseMinor ?? undefined, cur, locale),
      min: priceInput(s.minMinor ?? undefined, cur, locale),
      max: priceInput(s.maxMinor ?? undefined, cur, locale),
    }),
    [cur, locale],
  );
  const [saved, setSaved] = useState(place.settings);
  const [draft, setDraft] = useState(place.settings);
  const [amounts, setAmounts] = useState<Amounts>(() => text(place.settings));
  const [preview, setPreview] = useState(detail.preview);
  const [replay, setReplay] = useState(detail.replay);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [range, setRange] = useState<(typeof RANGES)[number]>(90);
  const [picked, setPicked] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [stopping, setStopping] = useState(false);
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);

  // fresh numbers from the server (after a save, an apply or an undo) replace what is on screen
  const [shownDetail, setShownDetail] = useState(detail);
  if (shownDetail !== detail) {
    setShownDetail(detail);
    // what the host is still choosing outlives them; only settings saved meanwhile replace it
    if (!dirty || JSON.stringify(place.settings) !== JSON.stringify(saved)) {
      setSaved(place.settings);
      setDraft(place.settings);
      setAmounts(text(place.settings));
      setPreview(detail.preview);
      setReplay(detail.replay);
    }
  }

  // a change shows its effect on the months ahead before anything is saved
  const request = useRef(0);
  const change = (next: SmartPricingSettings) => {
    setDraft(next);
    setProblems([]);
    const mine = ++request.current;
    setBusy(true);
    window.setTimeout(() => {
      if (mine !== request.current) return;
      previewPricingAction({ ratePlanId: place.ratePlanId, settings: { ...next } })
        .then((r) => {
          if (mine !== request.current) return;
          setPreview(r.preview);
          setReplay(r.replay);
        })
        .catch(() => show({ text: t("failed"), error: true }))
        .finally(() => {
          if (mine === request.current) setBusy(false);
        });
    }, 250);
  };
  const changeAmount = (key: keyof Amounts, value: string) => {
    setAmounts((a) => ({ ...a, [key]: value }));
    const minor = value.trim() === "" ? null : parsePrice(value, cur);
    if (value.trim() !== "" && !minor) {
      setProblems(["not_a_price"]);
      return;
    }
    const field = { base: "baseMinor", min: "minMinor", max: "maxMinor" }[key] as
      "baseMinor" | "minMinor" | "maxMinor";
    change({ ...draft, [field]: minor });
  };

  const save = (next: SmartPricingSettings) =>
    start(async () => {
      try {
        const r = await savePricingAction({
          ratePlanId: place.ratePlanId,
          settings: { ...next },
        });
        if (r.problems.length > 0) {
          setProblems(r.problems);
          return;
        }
        setProblems([]);
        show({
          text:
            next.mode === "suggest"
              ? t("savedSuggest", { n: r.suggested })
              : next.mode === "autopilot"
                ? t("savedAutopilot", { n: r.applied })
                : t("saved"),
        });
        router.refresh();
      } catch {
        show({ text: t("failed"), error: true });
      }
    });
  const pickMode = (mode: PricingMode) => {
    if (mode === "off" && saved.mode !== "off") {
      setStopping(true);
      return;
    }
    const next = { ...draft, mode };
    if (mode === "autopilot" && next.minMinor === null) {
      // the one thing autopilot cannot do without: say so and offer a figure
      setDraft(next);
      setProblems(["autopilot_needs_min"]);
      document.getElementById("pricing-min")?.focus();
      return;
    }
    setDraft(next);
    save(next);
  };
  const stop = (restore: boolean) => {
    setStopping(false);
    start(async () => {
      try {
        const r = await stopPricingAction({ ratePlanId: place.ratePlanId, restore });
        show({ text: t("stopped", { n: r.restored }) });
        router.refresh();
      } catch {
        show({ text: t("failed"), error: true });
      }
    });
  };
  const apply = (dates?: string[]) =>
    start(async () => {
      try {
        const r = await applyTipsAction({
          ratePlanIds: [place.ratePlanId],
          ...(dates ? { dates } : {}),
        });
        show(
          r.nights === 0
            ? { text: t("appliedNone"), error: true }
            : {
                text: t("applied", { n: r.nights }),
                action: {
                  label: t("undo"),
                  run: async () => {
                    const ok = await undoPrices(r.undo);
                    show({ text: ok ? t("undone") : t("failed"), error: !ok });
                    router.refresh();
                  },
                },
              },
        );
        router.refresh();
      } catch {
        show({ text: t("failed"), error: true });
      }
    });
  const night = (action: "dismiss" | "release", date: string) =>
    start(async () => {
      const i = { ratePlanId: place.ratePlanId, dates: [date] };
      try {
        if (action === "dismiss") await dismissTipsAction(i);
        else await releaseNightsAction(i);
        show({ text: t(action === "dismiss" ? "dismissed" : "released") });
        router.refresh();
      } catch {
        show({ text: t("failed"), error: true });
      }
    });

  const nights = useMemo(() => preview?.nights ?? [], [preview]);
  const shown = useMemo(() => nights.slice(0, range), [nights, range]);
  const holidays = useMemo(
    () => new Map(detail.holidays.map((h) => [h.d, h.code])),
    [detail.holidays],
  );
  const chosen = nights.find((n) => n.d === picked);
  const floor = preview ? tidy((preview.baseMinor * 65) / 100) : null;
  const live = saved.mode !== "off" && !dirty;

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_21rem]">
      {toast}
      <div className="flex min-w-0 flex-col gap-5">
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Segmented<PricingMode>
              label={t("modeLabel")}
              value={draft.mode}
              onChange={pickMode}
              options={(["off", "suggest", "autopilot"] as const).map((m) => ({
                value: m,
                label: t(`mode.${m}`),
              }))}
              testId="pricing-mode"
            />
            {live && saved.mode === "suggest" && (preview?.summary.move ?? 0) > 0 ? (
              <Button onClick={() => apply()} disabled={pending} data-testid="apply-all">
                {t("applyAll", { n: preview!.summary.move })}
              </Button>
            ) : null}
          </div>
          <p className="max-w-2xl text-sm text-muted">{t(`modeHint.${draft.mode}`)}</p>
          {place.lastError === "failed" ? <Alert tone="warning">{t("runFailed")}</Alert> : null}
        </Card>

        <Card
          title={t("chartTitle")}
          description={t("chartHint")}
          className="space-y-4"
          actions={
            <Segmented
              size="sm"
              label={t("range")}
              value={String(range)}
              onChange={(v) => setRange(Number(v) as (typeof RANGES)[number])}
              options={RANGES.filter((r, i) => i === 0 || nights.length > RANGES[i - 1]!).map(
                (r) => ({ value: String(r), label: String(r) }),
              )}
            />
          }
        >
          {preview && shown.length > 0 ? (
            <>
              <div className={cn("transition-opacity", busy && "opacity-60")} aria-busy={busy}>
                <PriceChart
                  nights={shown}
                  currency={cur}
                  min={draft.minMinor}
                  max={draft.maxMinor}
                  holidays={holidays}
                  picked={picked}
                  onPick={setPicked}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted">
                <span>
                  {preview.basis === "own"
                    ? t("basis.own", { n: preview.ownNights })
                    : t(`basis.${preview.basis}`)}
                </span>
                <NightTable nights={shown} amount={amount} />
              </div>
            </>
          ) : (
            <p className="text-sm text-muted">{t("noPrices")}</p>
          )}
        </Card>

        <Card
          title={
            chosen
              ? day(chosen.d, locale) + colon(locale) + t("why", { price: amount(chosen.p) })
              : t("whyPick")
          }
          data-testid="why-card"
          className="space-y-3"
        >
          {chosen && preview ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Chip size="sm" color={STATE_COLOUR[chosen.s]}>
                  {t(`state.${chosen.s}`)}
                </Chip>
                <span className="text-sm text-muted">
                  {t("whyNow", { price: amount(chosen.c) })}
                </span>
              </div>
              <WhySteps
                baseMinor={preview.baseMinor}
                priceMinor={chosen.p}
                steps={chosen.w}
                currency={cur}
              />
              {chosen.m !== null ? (
                <p className="text-sm text-muted">{t("minStayTo", { n: chosen.m })}</p>
              ) : null}
              {chosen.s === "hand" ? <p className="text-sm text-muted">{t("handNote")}</p> : null}
              {live ? (
                <div className="flex flex-wrap gap-2">
                  {chosen.s === "move" && saved.mode === "suggest" ? (
                    <>
                      <Button
                        onClick={() => apply([chosen.d])}
                        disabled={pending}
                        data-testid="apply-night"
                      >
                        {t("applyNight", { price: amount(chosen.p) })}
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => night("dismiss", chosen.d)}
                        disabled={pending}
                      >
                        {t("dismiss")}
                      </Button>
                    </>
                  ) : null}
                  {chosen.s === "hand" ? (
                    <Button
                      variant="secondary"
                      onClick={() => night("release", chosen.d)}
                      disabled={pending}
                    >
                      {t("release")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </Card>

        <Card
          title={t("replay")}
          description={t("replayLead")}
          data-testid="replay-card"
          className="space-y-3"
        >
          {replay && replay.soldNights > 0 ? (
            <>
              <p className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-display text-3xl font-bold tracking-tight tabular-nums">
                  {t("replayRange", {
                    low: about(replay.carefulMinor, amount, locale),
                    high: about(replay.hopefulMinor, amount, locale),
                  })}
                </span>
                <span className="text-sm text-muted">
                  {t("replayOn", { paid: amount(replay.paidMinor) })}
                </span>
              </p>
              <p className="text-sm text-muted">
                {t("replayCounts", {
                  higher: replay.higher,
                  lower: replay.lower,
                  same: replay.same,
                  empty: replay.emptyNights,
                })}
              </p>
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {replay.examples.map((e, i) => (
                  <li
                    key={`${e.d}-${String(i)}`}
                    className="flex items-baseline justify-between gap-2 rounded-xl bg-surface-secondary px-3 py-2.5 text-sm"
                  >
                    <span className="font-semibold">{day(e.d, locale)}</span>
                    <span className="text-muted tabular-nums">
                      {amount(e.paid)}{" "}
                      <span aria-hidden="true" className="rtl:inline-block rtl:-scale-x-100">
                        →
                      </span>{" "}
                      <span className="font-semibold text-foreground">{amount(e.p)}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="space-y-0.5 text-xs text-muted">
                <p>{t("replayCareful")}</p>
                <p>{t("replayHopeful")}</p>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted">{t("replayNone")}</p>
          )}
        </Card>
      </div>

      <aside className="flex min-w-0 flex-col gap-5 xl:sticky xl:top-4">
        <Card data-testid="pricing-controls" className="space-y-5">
          <fieldset>
            <legend className="text-sm font-bold">{t("strategy")}</legend>
            <div className="mt-2.5 grid gap-1.5">
              {PRICING_STRATEGIES.map((s) => (
                <label
                  key={s}
                  className={cn(
                    "flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 has-focus-visible:outline-2 has-focus-visible:outline-accent",
                    draft.strategy === s
                      ? "border-accent bg-selected"
                      : "border-border hover:border-border-control",
                  )}
                >
                  <input
                    type="radio"
                    name="strategy"
                    checked={draft.strategy === s}
                    onChange={() => change({ ...draft, strategy: s })}
                    className="size-4 shrink-0 accent-accent"
                  />
                  <span className="min-w-0 text-sm">
                    <span className="font-semibold">{t(`strategies.${s}`)}</span>
                    <span className="block text-xs text-muted">{t(`strategyHint.${s}`)}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="border-t border-border pt-4">
            <legend className="float-start mb-2.5 text-sm font-bold">{t("prices")}</legend>
            <div className="clear-both grid grid-cols-2 gap-3">
              <PriceField
                id="pricing-base"
                className="col-span-2"
                label={t("base")}
                value={amounts.base}
                placeholder={preview ? priceInput(preview.baseMinor, cur, locale) : ""}
                hint={
                  preview && draft.baseMinor === null
                    ? t(`baseHint.${preview.baseFrom}`, { amount: amount(preview.baseMinor) })
                    : t("baseHint.host")
                }
                onChange={(v) => changeAmount("base", v)}
              />
              <PriceField
                id="pricing-min"
                label={t("min")}
                value={amounts.min}
                onChange={(v) => changeAmount("min", v)}
              />
              <PriceField
                id="pricing-max"
                label={t("max")}
                value={amounts.max}
                onChange={(v) => changeAmount("max", v)}
              />
            </div>
            {draft.minMinor === null && floor !== null ? (
              <button
                type="button"
                className="mt-2 rounded-full bg-accent-soft px-3 py-1 text-xs font-semibold text-accent-soft-foreground hover:bg-accent-soft/70 pointer-coarse:min-h-11"
                onClick={() => changeAmount("min", priceInput(floor, cur, locale))}
                data-testid="use-floor"
              >
                {t("min")} {amount(floor)}
              </button>
            ) : null}
            {preview && preview.summary.atFloor > 0 ? (
              <p className="mt-2 text-xs text-warning-soft-foreground">
                {t("atFloor", { n: preview.summary.atFloor })}
              </p>
            ) : null}
            {preview && preview.summary.atCeiling > 0 ? (
              <p className="mt-2 text-xs text-warning-soft-foreground">
                {t("atCeiling", { n: preview.summary.atCeiling })}
              </p>
            ) : null}
          </fieldset>

          <fieldset className="border-t border-border pt-3">
            <legend className="float-start mb-1 text-sm font-bold">{t("reasons")}</legend>
            <div className="clear-both">
              {PRICING_TOGGLES.filter((k) => k !== "rooms" || place.units > 1)
                .filter((k) => k !== "gaps" || place.units === 1)
                .map((k) => (
                  <Switch
                    key={k}
                    checked={draft.factors[k]}
                    onChange={(on) => change({ ...draft, factors: { ...draft.factors, [k]: on } })}
                  >
                    {t(`toggle.${k}`)}
                  </Switch>
                ))}
            </div>
          </fieldset>

          <div className="grid gap-3 border-t border-border pt-4">
            {draft.mode === "autopilot" ? (
              <Select
                label={t("stepLabel")}
                value={draft.maxStepBps === null ? "any" : String(draft.maxStepBps)}
                onChange={(v) => change({ ...draft, maxStepBps: v === "any" ? null : Number(v) })}
                options={[
                  ...withCurrent([1000, 2000, 3000, 5000], draft.maxStepBps).map((b) => ({
                    value: String(b),
                    label: `${String(b / 100)}%`,
                  })),
                  { value: "any", label: t("stepAny") },
                ]}
              />
            ) : null}
            <Select
              label={t("hold")}
              value={draft.holdHours === null ? "forever" : String(draft.holdHours)}
              onChange={(v) => change({ ...draft, holdHours: v === "forever" ? null : Number(v) })}
              options={[
                { value: "forever", label: t("holdForever") },
                ...withCurrent([48, 168, 720], draft.holdHours).map((h) => ({
                  value: String(h),
                  label: t("holdDays", { n: Math.max(1, Math.round(h / 24)) }),
                })),
              ]}
            />
          </div>

          {problems.length > 0 ? (
            <Alert data-testid="pricing-problems">
              {problems.map((p) => (
                <p key={p}>{t(`problem.${p}`)}</p>
              ))}
            </Alert>
          ) : null}
          {dirty ? (
            <div className="sticky bottom-0 -mx-5 -mb-5 flex flex-wrap items-center gap-2 rounded-b-card border-t border-border bg-surface px-5 py-3.5">
              <span className="w-full text-xs font-semibold text-warning-soft-foreground">
                {t("unsaved")}
              </span>
              <Button
                onClick={() => save(draft)}
                disabled={pending || problems.includes("not_a_price")}
                data-testid="save-pricing"
              >
                {pending ? t("saving") : t("save")}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setAmounts(text(saved));
                  change(saved);
                }}
                disabled={pending}
              >
                {t("discard")}
              </Button>
            </div>
          ) : null}
        </Card>
        {detail.others.length > 0 && saved.mode !== "off" ? (
          <Button variant="secondary" onClick={() => setCopying(true)} data-testid="copy-pricing">
            {t("copy")}
          </Button>
        ) : null}
      </aside>

      <CopyDialog
        open={copying}
        onClose={() => setCopying(false)}
        others={detail.others}
        onCopy={(to) => {
          setCopying(false);
          start(async () => {
            try {
              const n = await copyPricingAction({ from: place.ratePlanId, to });
              show({ text: t("copied", { n }) });
            } catch {
              show({ text: t("failed"), error: true });
            }
          });
        }}
      />
      <Dialog
        open={stopping}
        onClose={() => setStopping(false)}
        title={t("stopTitle", { place: place.name })}
        description={t("stopBody")}
        testId="stop-dialog"
        footer={
          <>
            <Button variant="ghost" onClick={() => setStopping(false)}>
              {t("cancel")}
            </Button>
            <Button variant="secondary" onClick={() => stop(true)} data-testid="stop-restore">
              {t("stopRestore")}
            </Button>
            <Button onClick={() => stop(false)} data-testid="stop-keep">
              {t("stopKeep")}
            </Button>
          </>
        }
      />
      <span className="sr-only" aria-live="polite">
        {busy
          ? ""
          : preview
            ? dayMonth(today, locale) + colon(locale) + amount(preview.baseMinor)
            : ""}
      </span>
    </div>
  );

  /** A round figure in this currency, for the floor we propose. */
  function tidy(minor: number): number {
    const unit = Math.max(100, 10 ** Math.max(2, Math.floor(Math.log10(Math.max(1, minor))) - 1));
    return Math.max(unit, Math.round(minor / unit) * unit);
  }
}

/** The usual choices plus a stored value that is none of them, so opening the page never changes it. */
const withCurrent = (usual: number[], current: number | null): number[] =>
  current === null || usual.includes(current) ? usual : [...usual, current].sort((a, b) => a - b);

/** An estimate, so in whole units: "+€1,240", "−€635". */
const about = (minor: number, amount: (v: number) => string, locale: string): string => {
  const whole = Math.round(minor / 100) * 100;
  return signed(whole, amount(Math.abs(whole)), locale);
};

function PriceField({
  id,
  label,
  value,
  placeholder,
  hint,
  onChange,
  className,
}: {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  hint?: string;
  onChange: (v: string) => void;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className="text-xs font-semibold">
        {label}
      </label>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        placeholder={placeholder ?? "—"}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="mt-1 tabular-nums"
      />
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function CopyDialog({
  open,
  onClose,
  others,
  onCopy,
}: {
  open: boolean;
  onClose: () => void;
  others: PricingDetail["others"];
  onCopy: (ids: string[]) => void;
}) {
  const t = useTranslations("smartPricing");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const all = chosen.size === others.length;
  const toggle = (id: string) =>
    setChosen((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("copy")}
      description={t("copyLead")}
      testId="copy-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button disabled={chosen.size === 0} onClick={() => onCopy([...chosen])}>
            {t("copyDo", { n: chosen.size })}
          </Button>
        </>
      }
    >
      <div className="max-h-80 overflow-y-auto rounded-xl border border-border">
        <Pick
          checked={all}
          onChange={() => setChosen(all ? new Set() : new Set(others.map((o) => o.ratePlanId)))}
          strong
        >
          {t("copyAll")}
        </Pick>
        {others.map((o) => (
          <Pick
            key={o.ratePlanId}
            checked={chosen.has(o.ratePlanId)}
            onChange={() => toggle(o.ratePlanId)}
          >
            {o.name}
          </Pick>
        ))}
      </div>
    </Dialog>
  );
}
const Pick = ({
  checked,
  onChange,
  children,
  strong,
}: {
  checked: boolean;
  onChange: () => void;
  children: React.ReactNode;
  strong?: boolean;
}) => (
  <label
    className={cn(
      "flex cursor-pointer items-center gap-3 border-b border-border px-3.5 py-2.5 text-sm last:border-b-0 hover:bg-surface-secondary",
      strong && "font-semibold",
    )}
  >
    <input
      type="checkbox"
      checked={checked}
      onChange={onChange}
      className="size-4.5 accent-accent"
    />
    {children}
  </label>
);

/** The chart as rows, for a screen reader, a printout or anyone who prefers figures. */
function NightTable({
  nights,
  amount,
}: {
  nights: PreviewNight[];
  amount: (v: number | null) => string;
}) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="font-semibold text-accent underline-offset-2 hover:underline pointer-coarse:min-h-11"
      >
        {t("table")}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t("chartTitle")} placement="side">
        <table className="w-full text-sm">
          <thead className="text-start text-xs text-muted">
            <tr>
              <th className="py-1.5 text-start font-semibold">{t("night")}</th>
              <th className="py-1.5 text-end font-semibold">{t("yourPrice")}</th>
              <th className="py-1.5 text-end font-semibold">{t("smartPrice")}</th>
              <th className="py-1.5 ps-3 text-start font-semibold">{t("status")}</th>
            </tr>
          </thead>
          <tbody>
            {nights.map((n) => (
              <tr key={n.d} className="border-t border-border">
                <td className="py-1.5">{day(n.d, locale)}</td>
                <td className="py-1.5 text-end tabular-nums">{amount(n.c)}</td>
                <td className="py-1.5 text-end font-semibold tabular-nums">
                  {n.s === "sold" || n.s === "closed" ? "—" : amount(n.p)}
                </td>
                <td className="py-1.5 ps-3 text-xs text-muted">{t(`state.${n.s}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Dialog>
    </>
  );
}
