"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  GOAL_LEVERS,
  goalOf,
  MAX_EVENTS,
  NEUTRAL_BPS,
  PRICING_GOALS,
  settingsProblems,
  SMART_ROUNDINGS,
  validateEvent,
  YEAR_SHAPES,
  yearShape,
  type EventProblem,
  type LearnedSettings,
  type PricingEvent,
  type SmartPricingSettings,
  type YearShape,
} from "@pms/core";
import { parsePrice, priceInput } from "@/components/calendar-price";
import { useMay } from "@/components/doors";
import { monthName, signedPercent, weekdayName } from "@/components/smart-pricing-text";
import { Button, Card, Checkbox, cn, Field, FormRow, Select } from "@/components/ui";
import { money, stay } from "@/lib/format";

type Change = (patch: Partial<SmartPricingSettings>) => void;
interface Part {
  settings: SmartPricingSettings;
  change: Change;
}

const box =
  "rounded-control border border-border-control bg-surface text-sm tabular-nums aria-invalid:border-danger";

/** A price as the manager types it; it only reaches the rules once it reads as a price. */
function PriceField({
  label,
  hint,
  minor,
  currency,
  error,
  onPrice,
  testId,
}: {
  label: string;
  hint: string;
  minor: number | null;
  currency: string;
  error?: string | undefined;
  onPrice: (minor: number | null) => void;
  testId: string;
}) {
  const locale = useLocale();
  const shown = priceInput(minor ?? undefined, currency, locale);
  // what is being typed; null while the field simply shows the rules
  const [draft, setDraft] = useState<string | null>(null);
  const symbol = money(0, currency, locale).replace(/[\d.,\s−-]/g, "") || currency;
  const id = `sp-${testId}`;
  return (
    <div className="flex min-w-0 flex-1 basis-32 flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      <span className="relative block">
        <span
          className="pointer-events-none absolute inset-y-0 start-3.5 flex items-center text-muted"
          aria-hidden="true"
        >
          {symbol}
        </span>
        <input
          id={id}
          inputMode="decimal"
          value={draft ?? shown}
          onBlur={() => setDraft(null)}
          onChange={(e) => {
            setDraft(e.target.value);
            const v = e.target.value.trim() === "" ? null : parsePrice(e.target.value, currency);
            onPrice(v === 0 ? null : v);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint`}
          data-testid={testId}
          className={cn(box, "h-10.5 w-full pe-3 text-base font-semibold")}
          style={{ paddingInlineStart: `${String(1.4 + symbol.length * 0.62)}rem` }}
        />
      </span>
      <span id={`${id}-hint`} className={cn("text-xs", error ? "text-danger" : "text-muted")}>
        {error ?? hint}
      </span>
    </div>
  );
}

/** A small whole number inside a sentence ("the last [14] days"). */
function Num({
  label,
  value,
  min = 0,
  max,
  onValue,
}: {
  label: string;
  value: number;
  min?: number;
  max: number;
  onValue: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(value);
  const n = Number(text);
  const bad = text.trim() === "" || !Number.isInteger(n) || n < min || n > max;
  return (
    <input
      inputMode="numeric"
      aria-label={label}
      aria-invalid={bad || undefined}
      value={text}
      onBlur={() => setDraft(null)}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isInteger(v) && v >= min && v <= max) onValue(v);
      }}
      className={cn(box, "mx-1 h-8 w-13 text-center font-semibold pointer-coarse:h-11")}
    />
  );
}

/** Base, minimum and maximum: the three numbers everything else moves between. */
export function PricesCard({
  settings,
  change,
  currency,
  learned,
}: Part & { currency: string; learned: LearnedSettings | null }) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const problems = new Set(settingsProblems(settings));
  const same =
    learned !== null &&
    learned.baseMinor === settings.baseMinor &&
    learned.minMinor === settings.minMinor &&
    learned.maxMinor === settings.maxMinor;
  return (
    <Card title={t("prices.title")} description={t("prices.lead")} id="prices">
      <div className="flex flex-wrap gap-4">
        <PriceField
          label={t("prices.min")}
          hint={t("prices.minHint")}
          minor={settings.minMinor}
          currency={currency}
          error={problems.has("min_above_base") ? t("problem.min_above_base") : undefined}
          onPrice={(minMinor) => change({ minMinor })}
          testId="price-min"
        />
        <PriceField
          label={t("prices.base")}
          hint={t("prices.baseHint")}
          minor={settings.baseMinor}
          currency={currency}
          onPrice={(baseMinor) => change({ baseMinor })}
          testId="price-base"
        />
        <PriceField
          label={t("prices.max")}
          hint={t("prices.maxHint")}
          minor={settings.maxMinor}
          currency={currency}
          error={problems.has("max_below_base") ? t("problem.max_below_base") : undefined}
          onPrice={(maxMinor) => change({ maxMinor })}
          testId="price-max"
        />
      </div>
      {learned ? (
        <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted">
          <span className="min-w-0 flex-1 basis-72">
            {t(`prices.learned.${learned.source}`, {
              n: learned.nights,
              min: money(learned.minMinor, currency, locale),
              base: money(learned.baseMinor, currency, locale),
              max: money(learned.maxMinor, currency, locale),
            })}
          </span>
          {same ? null : (
            <Button
              variant="soft"
              size="sm"
              onClick={() =>
                change({
                  baseMinor: learned.baseMinor,
                  minMinor: learned.minMinor,
                  maxMinor: learned.maxMinor,
                  monthBps: learned.monthBps,
                  weekdayBps: learned.weekdayBps,
                })
              }
            >
              {t("prices.useLearned")}
            </Button>
          )}
        </p>
      ) : null}
    </Card>
  );
}

const pct = (bps: number): number => Math.round(bps / 100);

/** What matters most: each goal says in numbers what it fills in, so nothing is a black box. */
export function GoalCard({ settings, change }: Part) {
  const t = useTranslations("smartPricing");
  const goal = goalOf(settings);
  return (
    <Card title={t("goal.title")} description={t("goal.lead")} id="goal">
      <div role="radiogroup" aria-label={t("goal.title")} className="grid gap-3 sm:grid-cols-3">
        {PRICING_GOALS.map((g) => {
          const l = GOAL_LEVERS[g];
          return (
            <label
              key={g}
              className="flex cursor-pointer flex-col gap-1 rounded-control border border-border-control p-3.5 text-sm hover:bg-surface-secondary has-checked:border-accent has-checked:bg-selected has-checked:ring-1 has-checked:ring-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
            >
              <span className="flex items-center gap-2 font-semibold">
                <input
                  type="radio"
                  name="goal"
                  value={g}
                  checked={goal === g}
                  onChange={() => change(structuredClone(l))}
                  className="size-4 accent-accent outline-none"
                />
                {t(`goal.${g}`)}
              </span>
              <span className="text-xs leading-relaxed text-muted">
                {t("goal.numbers", {
                  off: pct(l.lastMinute.offBps),
                  days: l.lastMinute.days,
                  gap: pct(l.gap.offBps),
                  up: pct(l.demand.upBps),
                  down: pct(l.demand.downBps),
                })}
              </span>
            </label>
          );
        })}
      </div>
      {goal === null ? <p className="mt-3 text-xs text-muted">{t("goal.own")}</p> : null}
    </Card>
  );
}

const LOW = 3_000;
const HIGH = 25_000;

/** Bars you drag, tap or move with the arrow keys; each is a native slider underneath. */
function Bars({
  names,
  values,
  onValue,
}: {
  names: Array<{ long: string; short: string }>;
  values: readonly number[];
  onValue: (index: number, bps: number) => void;
}) {
  const locale = useLocale();
  const at = (bps: number): number =>
    ((Math.min(HIGH, Math.max(LOW, bps)) - LOW) / (HIGH - LOW)) * 100;
  return (
    <div
      dir="ltr"
      className={cn(
        "grid gap-x-1.5 gap-y-4",
        names.length > 7 ? "grid-cols-6 sm:grid-cols-12" : "grid-cols-7",
      )}
    >
      {names.map(({ long, short }, i) => {
        const bps = values[i] ?? NEUTRAL_BPS;
        return (
          <label key={long} className="flex min-w-0 flex-col items-center gap-1 text-[11px]">
            <span className={cn("tabular-nums", bps === NEUTRAL_BPS ? "text-muted" : "font-bold")}>
              {bps === NEUTRAL_BPS ? "0%" : signedPercent(bps - NEUTRAL_BPS, locale)}
            </span>
            <span className="relative block h-24 w-full max-w-9 overflow-hidden rounded-lg bg-default has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent">
              <span
                className="absolute inset-x-0 bottom-0 rounded-t-[4px] bg-accent"
                style={{ height: `${String(at(bps))}%` }}
              />
              {/* the base price: bars above it are dearer, below it cheaper */}
              <span
                className="absolute inset-x-0 h-px bg-foreground/50"
                style={{ bottom: `${String(at(NEUTRAL_BPS))}%` }}
              />
              <input
                type="range"
                min={LOW}
                max={HIGH}
                step={500}
                value={Math.min(HIGH, Math.max(LOW, bps))}
                aria-label={long}
                aria-valuetext={signedPercent(bps - NEUTRAL_BPS, locale)}
                onChange={(e) => onValue(i, Number(e.target.value))}
                className="absolute inset-0 h-full w-full cursor-ns-resize touch-none opacity-0 [direction:rtl] [writing-mode:vertical-lr]"
              />
            </span>
            <span className="text-muted">{short}</span>
          </label>
        );
      })}
    </div>
  );
}

const same = (a: readonly number[], b: readonly number[]): boolean => a.every((v, i) => v === b[i]);
const put = (list: readonly number[], index: number, value: number): number[] =>
  list.map((v, i) => (i === index ? value : v));

/** Months and weekdays against the base price. */
export function SeasonsCard({
  settings,
  change,
  learned,
}: Part & { learned: LearnedSettings | null }) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const edits = useMay()("yield_rule:update");
  const months = Array.from({ length: 12 }, (_, i) => ({
    long: monthName(i + 1, locale),
    short: monthName(i + 1, locale, "short"),
  }));
  const days = Array.from({ length: 7 }, (_, i) => ({
    long: weekdayName(i + 1, locale),
    short: weekdayName(i + 1, locale, "short"),
  }));
  const presets: Array<{ key: string; label: string; months: number[] }> = [
    ...(learned && learned.months > 0
      ? [{ key: "learned", label: t("shape.learned"), months: learned.monthBps }]
      : []),
    ...(Object.keys(YEAR_SHAPES) as YearShape[]).map((s) => ({
      key: s,
      label: t(`shape.${s}`),
      months: yearShape(s),
    })),
  ];
  return (
    <Card
      title={t("shape.title")}
      description={edits ? `${t("shape.lead")} ${t("shape.how")}` : t("shape.lead")}
      id="seasons"
    >
      {edits ? (
        <div className="mb-4 flex flex-wrap items-center gap-1.5" role="group">
          <span className="me-1 text-xs text-muted">{t("shape.startFrom")}</span>
          {presets.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={same(p.months, settings.monthBps)}
              onClick={() => change({ monthBps: p.months })}
              className="h-7 rounded-full border border-border-control px-2.5 text-xs font-semibold hover:bg-default aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:text-accent-foreground pointer-coarse:h-11"
            >
              {p.label}
            </button>
          ))}
        </div>
      ) : null}
      <Bars
        names={months}
        values={settings.monthBps}
        onValue={(i, bps) => change({ monthBps: put(settings.monthBps, i, bps) })}
      />
      <h3 className="mt-6 mb-3 text-sm font-semibold">{t("shape.week")}</h3>
      <div className="max-w-md">
        <Bars
          names={days}
          values={settings.weekdayBps}
          onValue={(i, bps) => change({ weekdayBps: put(settings.weekdayBps, i, bps) })}
        />
      </div>
    </Card>
  );
}

/** Festivals and long weekends: named nights with their own change and minimum stay. */
export function EventsCard({ settings, change, today }: Part & { today: string }) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [problems, setProblems] = useState<EventProblem[]>([]);
  const edits = useMay()("yield_rule:update");
  const events = [...settings.events].sort((a, b) => (a.from < b.from ? -1 : 1));
  const add = (fd: FormData, form: HTMLFormElement): void => {
    const minStay = Number(fd.get("minStay") || 0);
    const event: PricingEvent = {
      name: String(fd.get("eventName") ?? "").trim(),
      from: String(fd.get("eventFrom") ?? ""),
      to: String(fd.get("eventTo") ?? ""),
      bps: Math.round(Number(fd.get("change") || 0)) * 100,
      minStay: Number.isInteger(minStay) && minStay > 0 ? minStay : null,
    };
    const wrong = validateEvent(event);
    setProblems(wrong);
    if (wrong.length > 0) return;
    change({ events: [...settings.events, event] });
    form.reset();
    setOpen(false);
  };
  return (
    <Card
      title={t("events.title")}
      description={t("events.lead")}
      id="events"
      actions={
        open || events.length >= MAX_EVENTS ? null : (
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
            {t("events.add")}
          </Button>
        )
      }
    >
      {events.length > 0 ? (
        <ul className="divide-y divide-default text-sm">
          {events.map((e) => (
            <li
              key={`${e.name}|${e.from}|${e.to}`}
              className={cn(
                "flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5",
                e.to < today && "text-muted",
              )}
            >
              <span className="min-w-0 flex-1 basis-40">
                <span className="font-semibold">{e.name}</span>
                <span className="block text-xs text-muted">{stay(e.from, e.to, locale)}</span>
              </span>
              <span className="tabular-nums">{e.bps ? signedPercent(e.bps, locale) : null}</span>
              {e.minStay === null ? null : (
                <span className="text-xs text-muted">
                  {t("events.minStayShort", { n: e.minStay })}
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                aria-label={t("events.removeNamed", { name: e.name })}
                onClick={() => change({ events: settings.events.filter((x) => x !== e) })}
              >
                {t("events.remove")}
              </Button>
            </li>
          ))}
        </ul>
      ) : open ? null : (
        <p className="text-sm text-muted">
          {edits ? `${t("events.none")} ${t("events.how")}` : t("events.none")}
        </p>
      )}
      {open ? (
        <form
          className="mt-3 rounded-control bg-surface-secondary p-4"
          onSubmit={(e) => {
            e.preventDefault();
            add(new FormData(e.currentTarget), e.currentTarget);
          }}
        >
          <FormRow>
            <Field
              name="eventName"
              label={t("events.name")}
              placeholder={t("events.namePlaceholder")}
              className="w-full sm:w-56"
              maxLength={80}
            />
            <Field
              name="eventFrom"
              type="date"
              label={t("events.from")}
              defaultValue={today}
              className="w-[calc(50%-0.375rem)] sm:w-40"
            />
            <Field
              name="eventTo"
              type="date"
              label={t("events.to")}
              defaultValue={today}
              className="w-[calc(50%-0.375rem)] sm:w-40"
            />
            <Field
              name="change"
              type="number"
              label={t("events.change")}
              defaultValue={30}
              min={-90}
              max={400}
              className="w-28"
            />
            <Field
              name="minStay"
              type="number"
              label={t("events.minStay")}
              required={false}
              placeholder="—"
              min={1}
              max={60}
              className="w-28"
            />
          </FormRow>
          {problems.length > 0 ? (
            <p role="alert" className="mt-3 text-xs font-medium text-danger">
              {problems.map((p) => t(`events.problem.${p}`)).join(" ")}
            </p>
          ) : null}
          <div className="mt-4 flex gap-2">
            <Button type="submit" size="sm">
              {t("events.add")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(false);
                setProblems([]);
              }}
            >
              {t("cancel")}
            </Button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}

/** Every number behind the goal, as sentences: the reader never has to guess what a field does. */
export function FineTuningCard({ settings: s, change }: Part) {
  const t = useTranslations("smartPricing");
  const row = "py-2.5 leading-10 pointer-coarse:leading-12";
  return (
    <Card title={t("fine.title")} description={t("fine.lead")} id="fine-tuning">
      <div className="-my-2.5 divide-y divide-default text-sm">
        <p className={row}>
          {t.rich("fine.lastMinute", {
            off: () => (
              <Num
                label={t("fine.percentOff")}
                value={pct(s.lastMinute.offBps)}
                max={90}
                onValue={(n) => change({ lastMinute: { ...s.lastMinute, offBps: n * 100 } })}
              />
            ),
            days: () => (
              <Num
                label={t("fine.days")}
                value={s.lastMinute.days}
                min={1}
                max={180}
                onValue={(days) => change({ lastMinute: { ...s.lastMinute, days } })}
              />
            ),
          })}
        </p>
        <div className={row}>
          {t.rich("fine.gap", {
            off: () => (
              <Num
                label={t("fine.percentOff")}
                value={pct(s.gap.offBps)}
                max={90}
                onValue={(n) => change({ gap: { ...s.gap, offBps: n * 100 } })}
              />
            ),
            nights: () => (
              <Num
                label={t("fine.nights")}
                value={s.gap.maxNights}
                max={14}
                onValue={(maxNights) => change({ gap: { ...s.gap, maxNights } })}
              />
            ),
          })}
          <label className="flex items-center gap-2.5 pb-1 leading-normal">
            <input
              type="checkbox"
              checked={s.gap.fitMinStay}
              onChange={(e) => change({ gap: { ...s.gap, fitMinStay: e.target.checked } })}
              className="size-4.5 accent-accent"
            />
            {t("fine.gapStay")}
          </label>
        </div>
        <p className={row}>
          {t.rich("fine.demand", {
            up: () => (
              <Num
                label={t("fine.percentUp")}
                value={pct(s.demand.upBps)}
                max={200}
                onValue={(n) => change({ demand: { ...s.demand, upBps: n * 100 } })}
              />
            ),
            down: () => (
              <Num
                label={t("fine.percentOff")}
                value={pct(s.demand.downBps)}
                max={90}
                onValue={(n) => change({ demand: { ...s.demand, downBps: n * 100 } })}
              />
            ),
          })}
        </p>
        <p className={row}>
          {t.rich("fine.farOut", {
            up: () => (
              <Num
                label={t("fine.percentUp")}
                value={pct(s.farOut.addBps)}
                max={200}
                onValue={(n) => change({ farOut: { ...s.farOut, addBps: n * 100 } })}
              />
            ),
            days: () => (
              <Num
                label={t("fine.days")}
                value={s.farOut.afterDays}
                min={1}
                max={730}
                onValue={(afterDays) => change({ farOut: { ...s.farOut, afterDays } })}
              />
            ),
          })}
        </p>
        <p className={row}>
          {t.rich("fine.shortStay", {
            days: () => (
              <Num
                label={t("fine.days")}
                value={s.shortStay.withinDays}
                max={90}
                onValue={(withinDays) => change({ shortStay: { ...s.shortStay, withinDays } })}
              />
            ),
            nights: () => (
              <Num
                label={t("fine.nights")}
                value={s.shortStay.nights}
                min={1}
                max={30}
                onValue={(nights) => change({ shortStay: { ...s.shortStay, nights } })}
              />
            ),
          })}
        </p>
        <div className="flex flex-wrap items-center gap-3 py-3">
          <span className="font-semibold">{t("fine.rounding")}</span>
          <Select
            aria-label={t("fine.rounding")}
            value={s.rounding}
            onChange={(v) =>
              change({ rounding: SMART_ROUNDINGS.find((r) => r === v) ?? s.rounding })
            }
            options={SMART_ROUNDINGS.map((r) => ({ value: r, label: t(`fine.round.${r}`) }))}
            className="w-56"
          />
        </div>
      </div>
    </Card>
  );
}

/** Take these rules to other listings. */
export function CopyCard({
  others,
  busy,
  onCopy,
}: {
  others: Array<{ ratePlanId: string; name: string }>;
  busy: boolean;
  onCopy: (ids: string[]) => void;
}) {
  const t = useTranslations("smartPricing");
  if (others.length === 0) return null;
  return (
    <Card title={t("copy.title")} description={t("copy.lead")} id="copy">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const ids = new FormData(e.currentTarget).getAll("to").map(String);
          if (ids.length > 0) onCopy(ids);
        }}
      >
        <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
          {others.map((o) => (
            <Checkbox key={o.ratePlanId} name="to" value={o.ratePlanId}>
              {o.name}
            </Checkbox>
          ))}
        </div>
        <Button type="submit" variant="secondary" size="sm" disabled={busy} className="mt-4">
          {t("copy.do")}
        </Button>
      </form>
    </Card>
  );
}
