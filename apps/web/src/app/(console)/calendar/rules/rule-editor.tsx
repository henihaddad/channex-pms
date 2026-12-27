"use client";

import {
  startTransition,
  useActionState,
  useDeferredValue,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type FocusEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { useLocale, useTranslations } from "next-intl";
import { OCCUPANCY_MEASURES, RULE_KINDS, WEEKDAYS, type PricingRule } from "@pms/core";
import { Button, Card, Input, LinkButton, Segments, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { controlClasses } from "@/components/ui/controls";
import { money, signedPercent } from "@/lib/format";
import { previewRule, type PreviewPlan, type Spread } from "@/lib/smart-pricing";
import { PriceChart } from "./price-chart";
import { draftOf, readDraft, type RangeDraft, type RuleDraft, type RuleFields } from "./rule-draft";
import { createRuleAction, previewListingAction, updateRuleAction } from "./rules.actions";
import { nightsWords } from "@/lib/nights";
import { actionWords, conditionWords, estimate, weekdayName, type Say } from "./words";

/** Which part of the form a problem belongs to, so it shows next to its field. */
const PART = {
  days: "when",
  lead_time: "when",
  occupancy: "when",
  gap: "when",
  dates: "when",
  adjust: "price",
  nothing: "price",
  min_stay: "stay",
  listings: "who",
  name: "name",
} as const;
type Problem = keyof typeof PART;
type Part = (typeof PART)[Problem];
const PARTS: readonly Part[] = ["when", "price", "stay", "who", "name"];

const MAX_NAME = 80;

/**
 * One rule, written as a sentence: when, then, for. Everything typed is tried at once on a real
 * listing, in the browser, by the same code that prices the night on the server (YR-4), so what
 * the preview shows is what saving does.
 */
export function RuleEditor({
  rule,
  start,
  others,
  listings,
  preview: first,
  today,
}: {
  /** The rule being changed; null for a new one. */
  rule: PricingRule | null;
  /** What a new rule starts from: a ready-made one, or nothing. */
  start: RuleFields | null;
  others: readonly PricingRule[];
  listings: ReadonlyArray<{ id: string; title: string }>;
  preview: PreviewPlan | null;
  today: string;
}) {
  const t = useTranslations("priceRules");
  const say = t as unknown as Say;
  const locale = useLocale();
  const [draft, setDraft] = useState(() => draftOf(rule ?? start, today));
  const set = (change: Partial<RuleDraft>) => setDraft((d) => ({ ...d, ...change }));
  const [state, save, saving] = useActionState(rule ? updateRuleAction : createRuleAction, {
    problems: [],
  });
  const [tried, setTried] = useState(false);
  // a field somebody is still typing in is not wrong yet
  const [active, setActive] = useState<Part | null>(null);
  const form = useRef<HTMLFormElement>(null);

  const read = readDraft(draft);
  const whenBroken = read.problems.some((p) => PART[p] === "when");
  const words = whenBroken ? null : conditionWords(read.rule.condition, say, locale);
  const name = draft.named
    ? draft.name
    : (words ?? "").length > MAX_NAME
      ? `${words!.slice(0, MAX_NAME - 1)}…`
      : (words ?? "");
  const fields: RuleFields = { ...read.rule, name: name.trim() };
  const problems = [
    ...read.problems.filter((p) => p !== "name"),
    ...(draft.named && read.problems.includes("name") ? (["name"] as const) : []),
    ...(state.problems.filter((p) => p in PART && !tried) as Problem[]),
  ];
  const wrong = (part: Part): string | null => {
    const p = problems.find((x) => PART[x] === part);
    return p && (tried || part !== active) ? t(`editor.problems.${p}`) : null;
  };
  const partProps = (part: Part) => ({
    part,
    problem: wrong(part),
    onActive: setActive,
  });

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    if (problems.length > 0) {
      const at = PARTS.find((part) => problems.some((p) => PART[p] === part));
      form.current
        ?.querySelector<HTMLElement>(`[data-part="${at}"] :is(input, select):not([type="hidden"])`)
        ?.focus();
      return;
    }
    const data = new FormData();
    if (rule) data.set("id", rule.id);
    data.set("rule", JSON.stringify(fields));
    // not the form's own `action`: that one clears what was typed when the server says no
    startTransition(() => save(data));
  };

  return (
    <form
      ref={form}
      onSubmit={submit}
      noValidate
      className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]"
    >
      <div className="flex min-w-0 flex-col gap-4">
        <Card title={t("editor.when")}>
          <PartBox {...partProps("when")}>
            <Segments
              wrap
              name="kind"
              label={t("editor.kindLabel")}
              value={draft.kind}
              onChange={(kind) => set({ kind })}
              options={RULE_KINDS.map((k) => ({ value: k, label: t(`editor.kind.${k}`) }))}
              testId="rule-kind"
            />
            <p className="text-sm text-muted">{t(`editor.kindHint.${draft.kind}`)}</p>
            <When draft={draft} set={set} say={say} locale={locale} />
          </PartBox>
        </Card>

        <Card title={t("editor.then")}>
          <div className="flex flex-col gap-5">
            <PartBox {...partProps("price")}>
              <div className="flex flex-wrap items-center gap-3">
                <Segments
                  name="way"
                  label={t("editor.signLabel")}
                  value={draft.price.way}
                  onChange={(way) => set({ price: { ...draft.price, way } })}
                  options={[
                    { value: "up", label: t("editor.raise") },
                    { value: "down", label: t("editor.lower") },
                    { value: "same", label: t("editor.leave") },
                  ]}
                />
                {draft.price.way === "same" ? null : (
                  <Amount
                    before={t("editor.by")}
                    after="%"
                    label={t("editor.percent")}
                    value={draft.price.percent}
                    onChange={(percent) => set({ price: { ...draft.price, percent } })}
                    decimal
                    testId="rule-percent"
                  />
                )}
              </div>
            </PartBox>
            <PartBox {...partProps("stay")}>
              <div className="flex flex-wrap items-end gap-3">
                <Select
                  label={t("editor.minStay")}
                  className="w-auto min-w-52"
                  value={draft.stay.op}
                  onChange={(op) =>
                    set({ stay: { ...draft.stay, op: op as RuleDraft["stay"]["op"] } })
                  }
                  options={[
                    { value: "leave", label: t("editor.stayLeave") },
                    { value: "atLeast", label: t("editor.stayAtLeast") },
                    { value: "downTo", label: t("editor.stayDownTo") },
                  ]}
                  testId="rule-stay"
                />
                {draft.stay.op === "leave" ? null : (
                  <Amount
                    after={t("editor.nightsUnit")}
                    label={t("editor.minStay")}
                    value={draft.stay.nights}
                    onChange={(nights) => set({ stay: { ...draft.stay, nights } })}
                    testId="rule-stay-nights"
                  />
                )}
              </div>
            </PartBox>
          </div>
        </Card>

        {listings.length > 1 ? (
          <Card title={t("editor.who")}>
            <PartBox {...partProps("who")}>
              <Segments
                name="who"
                label={t("editor.whoLabel")}
                value={draft.everywhere ? "all" : "some"}
                onChange={(v) => set({ everywhere: v === "all" })}
                options={[
                  { value: "all", label: t("editor.everyListing") },
                  { value: "some", label: t("editor.chosen") },
                ]}
              />
              {draft.everywhere ? null : (
                <Chosen
                  listings={listings}
                  chosen={draft.chosen}
                  onChange={(chosen) => set({ chosen })}
                />
              )}
            </PartBox>
          </Card>
        ) : null}

        <Card>
          <PartBox {...partProps("name")}>
            <label className="flex flex-col gap-1.5 text-sm font-semibold">
              {t("editor.name")}
              <Input
                value={name}
                maxLength={MAX_NAME}
                onChange={(e) => set({ name: e.target.value, named: e.target.value !== "" })}
                className="font-normal"
                data-testid="rule-name"
              />
            </label>
            <p className="text-xs text-muted">{t("editor.nameHint")}</p>
          </PartBox>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button type="submit" disabled={saving} aria-busy={saving} data-testid="save-rule">
              {t(saving ? "editor.saving" : "editor.save")}
            </Button>
            <LinkButton href="/calendar/rules">{t("editor.cancel")}</LinkButton>
          </div>
        </Card>
      </div>

      <Preview
        fields={problems.some((p) => p !== "name") ? null : fields}
        id={rule?.id ?? "draft"}
        others={others}
        listings={listings}
        first={first}
        title={words}
      />
    </form>
  );
}

/** A group of fields with the one problem it can have, said once nobody is typing in it. */
function PartBox({
  part,
  problem,
  onActive,
  children,
}: {
  part: Part;
  problem: string | null;
  onActive: (part: Part | null) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div
      data-part={part}
      role="group"
      aria-describedby={problem ? id : undefined}
      onFocus={() => onActive(part)}
      onBlur={(e: FocusEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onActive(null);
      }}
      className="flex flex-col gap-3.5"
    >
      {children}
      <p
        id={id}
        aria-live="polite"
        className={cn("text-xs font-medium text-danger", !problem && "hidden")}
      >
        {problem}
      </p>
    </div>
  );
}

/** A short number in a sentence: "by [12] %", "[2] nights". */
function Amount({
  before,
  after,
  label,
  value,
  onChange,
  decimal,
  testId,
}: {
  before?: string;
  after?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  decimal?: boolean;
  testId?: string;
}) {
  return (
    <span className="inline-flex h-10.5 items-center gap-2 text-sm">
      {before}
      <Input
        aria-label={[label, before, after].filter(Boolean).join(" ")}
        inputMode={decimal ? "decimal" : "numeric"}
        autoComplete="off"
        maxLength={5}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-18 px-2 text-center tabular-nums"
        data-testid={testId}
      />
      {after}
    </span>
  );
}

function Range({
  range,
  onChange,
  unit,
  label,
  testId,
}: {
  range: RangeDraft;
  onChange: (range: RangeDraft) => void;
  unit: string;
  label: string;
  testId: string;
}) {
  const t = useTranslations("priceRules.editor");
  const amount = (key: "min" | "max", after?: string) => (
    <Amount
      label={`${label}, ${t(key === "min" ? "atLeast" : "atMost")}`}
      value={range[key]}
      onChange={(v) => onChange({ ...range, [key]: v })}
      {...(after ? { after } : {})}
      testId={`${testId}-${key}`}
    />
  );
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Select
        aria-label={t("rangeLabel")}
        className="w-auto"
        value={range.bound}
        onChange={(bound) => onChange({ ...range, bound: bound as RangeDraft["bound"] })}
        options={[
          { value: "max", label: t("atMost") },
          { value: "min", label: t("atLeast") },
          { value: "between", label: t("between") },
        ]}
        testId={`${testId}-bound`}
      />
      {range.bound === "max" ? null : amount("min", range.bound === "min" ? unit : t("and"))}
      {range.bound === "min" ? null : amount("max", unit)}
    </div>
  );
}

function DateRange({
  from,
  to,
  onChange,
  testId,
}: {
  from: string;
  to: string;
  onChange: (span: { from: string; to: string }) => void;
  testId: string;
}) {
  const t = useTranslations("priceRules.editor");
  return (
    <div className="flex flex-wrap gap-3">
      {(
        [
          ["from", t("from"), from],
          ["to", t("to"), to],
        ] as const
      ).map(([key, label, value]) => (
        <label key={key} className="flex flex-col gap-1.5 text-sm font-semibold">
          {label}
          <input
            type="date"
            value={value}
            onChange={(e) => onChange({ from, to, [key]: e.target.value })}
            className={cn(controlClasses, "h-10.5 w-44 font-normal tabular-nums")}
            data-testid={`${testId}-${key}`}
          />
        </label>
      ))}
    </div>
  );
}

const Tick = ({
  checked,
  onChange,
  children,
  testId,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
  testId?: string;
}) => (
  <label className="inline-flex w-fit items-center gap-2.5 text-sm">
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="size-4.5 shrink-0 accent-accent"
      data-testid={testId}
    />
    {children}
  </label>
);

/** The fields of the chosen kind, and the part of the year it is for. */
function When({
  draft: d,
  set,
  say,
  locale,
}: {
  draft: RuleDraft;
  set: (change: Partial<RuleDraft>) => void;
  say: Say;
  locale: string;
}) {
  const t = useTranslations("priceRules.editor");
  const fields = (() => {
    switch (d.kind) {
      case "dates":
        return (
          <>
            <DateRange
              from={d.dates.from}
              to={d.dates.to}
              onChange={(span) => set({ dates: { ...d.dates, ...span } })}
              testId="rule-dates"
            />
            <Tick
              checked={d.dates.yearly}
              onChange={(yearly) => set({ dates: { ...d.dates, yearly } })}
            >
              {t("yearly")}
            </Tick>
          </>
        );
      case "weekday":
        return (
          <fieldset className="flex flex-wrap gap-2">
            <legend className="sr-only">{t("nights")}</legend>
            {WEEKDAYS.map((w) => (
              <label
                key={w}
                className="flex h-10 min-w-12 cursor-pointer items-center justify-center rounded-full border border-border-control bg-surface px-3 text-[13px] font-semibold text-muted transition-colors hover:text-foreground has-checked:border-accent has-checked:bg-accent has-checked:text-accent-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  aria-label={weekdayName(w, locale, "long")}
                  checked={d.days.includes(w)}
                  onChange={(e) =>
                    set({
                      days: e.target.checked ? [...d.days, w] : d.days.filter((x) => x !== w),
                    })
                  }
                  data-testid={`rule-day-${w}`}
                />
                {weekdayName(w, locale, "short")}
              </label>
            ))}
          </fieldset>
        );
      case "lead_time":
        return (
          <Range
            range={d.lead}
            onChange={(lead) => set({ lead })}
            unit={t("daysAway")}
            label={t("kind.lead_time")}
            testId="rule-lead"
          />
        );
      case "occupancy":
        return (
          <>
            <Select
              label={t("measure")}
              value={d.booked.measure}
              onChange={(measure) =>
                set({
                  booked: { ...d.booked, measure: measure as RuleDraft["booked"]["measure"] },
                })
              }
              options={OCCUPANCY_MEASURES.map((m) => ({ value: m, label: t(`measures.${m}`) }))}
              testId="rule-measure"
            />
            <Range
              range={d.booked}
              onChange={(r) => set({ booked: { ...d.booked, ...r } })}
              unit={t("percentBooked")}
              label={t("kind.occupancy")}
              testId="rule-booked"
            />
            <Amount
              before={t("within")}
              after={t("withinDays")}
              label=""
              value={d.booked.within}
              onChange={(within) => set({ booked: { ...d.booked, within } })}
              testId="rule-within"
            />
          </>
        );
      case "gap":
        return (
          <Amount
            before={t("maxNights")}
            label=""
            value={d.gap}
            onChange={(gap) => set({ gap })}
            testId="rule-gap"
          />
        );
    }
  })();
  return (
    <>
      {fields}
      {d.kind === "dates" ? null : (
        <>
          <Tick
            checked={d.during.on}
            onChange={(on) => set({ during: { ...d.during, on } })}
            testId="rule-during"
          >
            {t("during")}
          </Tick>
          {d.during.on ? (
            <>
              <DateRange
                from={d.during.from}
                to={d.during.to}
                onChange={(span) => set({ during: { ...d.during, ...span } })}
                testId="rule-during"
              />
              <p className="text-xs text-muted">{say("editor.yearly")}</p>
            </>
          ) : null}
        </>
      )}
    </>
  );
}

/** Listings with a box each; a search once there are too many to see at a glance. */
function Chosen({
  listings,
  chosen,
  onChange,
}: {
  listings: ReadonlyArray<{ id: string; title: string }>;
  chosen: readonly string[];
  onChange: (ids: string[]) => void;
}) {
  const t = useTranslations("priceRules.editor");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLocaleLowerCase(locale);
  const shown = listings.filter((l) => l.title.toLocaleLowerCase(locale).includes(wanted));
  const ids = new Set(chosen);
  const every = shown.length > 0 && shown.every((l) => ids.has(l.id));
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-3">
        {listings.length > 8 ? (
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t("searchListings")}
            placeholder={t("searchListings")}
            className="w-56"
          />
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const next = new Set(ids);
            for (const l of shown)
              if (every) next.delete(l.id);
              else next.add(l.id);
            onChange([...next]);
          }}
        >
          {t(every ? "noDays" : "allDays")}
        </Button>
        <span className="text-xs text-muted" aria-live="polite">
          {t("chosenCount", { n: chosen.length })}
        </span>
      </div>
      <ul className="grid max-h-64 gap-x-4 gap-y-1 overflow-y-auto rounded-control border border-border p-3 sm:grid-cols-2">
        {shown.map((l) => (
          <li key={l.id} className="min-w-0">
            <Tick
              checked={ids.has(l.id)}
              onChange={(on) => onChange(on ? [...chosen, l.id] : chosen.filter((x) => x !== l.id))}
            >
              <span className="truncate py-1">{l.title}</span>
            </Tick>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the rule does to one listing's next 90 nights, on top of the rules that are already on. */
function Preview({
  fields,
  id,
  others,
  listings,
  first,
  title,
}: {
  /** Null while a field does not read. */
  fields: RuleFields | null;
  id: string;
  others: readonly PricingRule[];
  listings: ReadonlyArray<{ id: string; title: string }>;
  first: PreviewPlan | null;
  title: string | null;
}) {
  const t = useTranslations("priceRules");
  const say = t as unknown as Say;
  const locale = useLocale();
  const [plan, setPlan] = useState(first);
  const [loading, load] = useTransition();
  // typing stays quick: the chart follows a moment later
  const text = useDeferredValue(fields ? JSON.stringify(fields) : null);
  const result = useMemo(
    () =>
      plan && text
        ? previewRule(plan, others, {
            ...(JSON.parse(text) as RuleFields),
            id,
            version: 1,
            enabled: true,
          })
        : null,
    [plan, others, id, text],
  );
  if (!plan) return null;
  const price = (s: Spread) =>
    s.low === s.high
      ? money(s.low, plan.currency, locale)
      : `${money(s.low, plan.currency, locale)} – ${money(s.high, plan.currency, locale)}`;
  const action =
    fields && title ? actionWords(fields.action, fields.condition.kind, say, locale) : null;
  return (
    <section
      aria-labelledby="preview-title"
      data-testid="rule-preview"
      className="flex min-w-0 flex-col gap-4 rounded-card border border-border bg-surface p-5 lg:sticky lg:top-6"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="preview-title" className="font-sans text-base font-bold">
          {t("preview.title")}
        </h2>
        {listings.length > 1 ? (
          <Select
            aria-label={t("preview.listing")}
            size="sm"
            className="w-auto max-w-64"
            value={plan.propertyId}
            disabled={loading}
            onChange={(propertyId) =>
              load(async () => {
                const next = await previewListingAction({ propertyId });
                if (next) setPlan(next);
              })
            }
            options={listings.map((l) => ({ value: l.id, label: l.title }))}
            testId="preview-listing"
          />
        ) : null}
      </header>
      {action ? (
        <p className="text-sm">
          <span className="font-semibold">{title}</span>
          <span className="text-muted">
            {" · "}
            {[action.price, action.stay].filter(Boolean).join(" · ")}
          </span>
        </p>
      ) : null}
      {!result ? (
        <p className="py-8 text-sm text-muted">{t("preview.fix")}</p>
      ) : (
        <div
          aria-busy={loading}
          className={cn("flex flex-col gap-4 transition-opacity", loading && "opacity-50")}
        >
          <dl className="grid grid-cols-3 gap-3">
            {(
              [
                [t("preview.nights"), String(result.effect.nights), t("preview.nightsHint")],
                [
                  t("preview.average"),
                  signedPercent(result.effect.averageBps, locale),
                  t("preview.averageHint"),
                ],
                [
                  t("preview.uplift"),
                  estimate(result.effect.upliftMinor, plan.currency, locale),
                  t("preview.upliftHint"),
                ],
              ] as const
            ).map(([label, value, hint]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="m-0 font-display text-xl font-bold tabular-nums">{value}</dd>
                <dd className="m-0 text-xs text-muted">{hint}</dd>
              </div>
            ))}
          </dl>
          <PriceChart
            nights={result.curve}
            currency={plan.currency}
            highlight={(n) => n.steps.some((s) => s.ruleId === id)}
            highlightLabel={t("preview.touched")}
            height={180}
          />
          <Notes result={result} />
          {result.groups.length > 0 ? (
            <div>
              <h3 className="font-sans text-xs font-semibold text-muted">{t("preview.first")}</h3>
              <ul className="mt-1.5 flex flex-col divide-y divide-border text-sm tabular-nums">
                {result.groups.slice(0, 5).map((g) => (
                  <li key={g.from} className="flex items-baseline justify-between gap-3 py-1.5">
                    <span>{nightsWords(g, locale)}</span>
                    <span className="text-end">
                      <span className="text-muted">{price(g.before)}</span>
                      {" → "}
                      <span className="font-semibold">{price(g.after)}</span>
                      {g.minStay.was === g.minStay.now ? null : (
                        <span className="block text-xs text-muted">
                          {t("chart.minStay", g.minStay)}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
      <p className="border-t border-border pt-3 text-xs text-muted">{t("preview.note")}</p>
    </section>
  );
}

/** Why a preview is empty or smaller than expected. */
function Notes({ result: r }: { result: ReturnType<typeof previewRule> }) {
  const t = useTranslations("priceRules.preview");
  const notes = [
    ...(!r.forListing ? [t("notHere")] : r.effect.nights === 0 && !r.beaten ? [t("none")] : []),
    ...(r.beaten ? [t("beaten", { n: r.beaten.nights, name: r.beaten.name })] : []),
    ...(r.effect.stopped > 0 ? [t("stopped", { n: r.effect.stopped })] : []),
  ];
  return notes.length === 0 ? null : (
    <ul className="flex flex-col gap-1 rounded-control bg-default px-3.5 py-2.5 text-sm">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}
