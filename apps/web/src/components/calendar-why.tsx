import type { ReactNode } from "react";
import { explainMinStay, explainPrice, type NightRules, type RailStop } from "@pms/core";
import Link from "@/components/link";
import type { CalendarLabels } from "@/components/calendar-labels";
import { plural, type Values } from "@/components/calendar-shared";
import { money, signedPercent } from "@/lib/format";

/**
 * "Why this price" on the calendar (spec 06 §6.5): a mark on every night the price rules changed
 * or a person keeps, the reasons on the night card, and their sum for a selection.
 */
export type RuleMove = "raised" | "lowered" | "kept";

/** What to say about a night at a glance; null when no rule and no person has a say in its price. */
export function ruleMove(values: Values, rules: NightRules | undefined): RuleMove | null {
  if (!rules) return null;
  if (rules.pinned) return "kept";
  const own = rules.base.rate;
  if (own === undefined || values.rate === undefined || own === values.rate) return null;
  return values.rate > own ? "raised" : "lowered";
}

/** An arrow up or down, or a lock: shapes, so the marks never depend on colour (WCAG 1.4.1). */
export function RuleMark({ move }: { move: RuleMove }) {
  const paths: Record<RuleMove, string> = {
    raised: "M5 1.5 9 8.5H1Z",
    lowered: "M5 8.5 1 1.5H9Z",
    kept: "M3 4.5V3.2a2 2 0 0 1 4 0v1.3h.6a.9.9 0 0 1 .9.9v3.2a.9.9 0 0 1-.9.9H2.4a.9.9 0 0 1-.9-.9V5.4a.9.9 0 0 1 .9-.9Zm1 0h2V3.2a1 1 0 0 0-2 0Z",
  };
  return (
    <svg
      viewBox="0 0 10 10"
      aria-hidden="true"
      className={`size-2 shrink-0 fill-current ${move === "kept" ? "text-muted" : "text-accent"}`}
    >
      <path d={paths[move]} fillRule="evenodd" />
    </svg>
  );
}

/** The same in words, for a night's accessible name. */
export const ruleMoveWords = (move: RuleMove | null, L: CalendarLabels): string | null =>
  move === null
    ? null
    : { raised: L.whyRaisedCell, lowered: L.whyLoweredCell, kept: L.whyKeptCell }[move];

const stopWords = (stopped: RailStop, L: CalendarLabels): string =>
  ({
    floor: L.whyStop_floor,
    ceiling: L.whyStop_ceiling,
    max_change: L.whyStop_max_change,
  })[stopped];

type Reason = { key: string; label: ReactNode; value?: string };

/** One night, line by line: its own price, each rule, and the limit that stopped them. */
function reasonsOf(
  values: Values,
  rules: NightRules,
  currency: string,
  L: CalendarLabels,
  locale: string,
): Reason[] {
  const price = explainPrice(values, rules);
  if (!price) return [];
  return [
    { key: "own", label: L.whyOwnPrice, value: money(price.base, currency, locale) },
    ...price.steps.map((s, i) => ({
      key: `step-${String(i)}`,
      label: s.name,
      value: signedPercent(s.adjustBps, locale),
    })),
    ...(price.stopped ? [{ key: "stop", label: stopWords(price.stopped, L) }] : []),
  ];
}

/** Rows for the night card, under "Your price". */
export function WhyPriceRows({
  values,
  rules,
  currency,
  L,
  locale,
}: {
  values: Values;
  rules: NightRules;
  currency: string;
  L: CalendarLabels;
  locale: string;
}) {
  return (
    <>
      {reasonsOf(values, rules, currency, L, locale).map((r) => (
        <tr key={r.key} className="text-muted" data-testid="why-price">
          <td className="ps-3" colSpan={r.value === undefined ? 2 : 1}>
            {r.label}
          </td>
          {r.value === undefined ? null : <td>{r.value}</td>}
        </tr>
      ))}
      {rules.pinned ? (
        <tr className="text-muted">
          <td className="ps-3" colSpan={2}>
            {L.whyKept}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** "Gaps · yours is 3 nights", when a rule set the night's minimum stay. */
export function whyMinStay(
  values: Values,
  rules: NightRules | undefined,
  L: CalendarLabels,
  locale: string,
): string | null {
  const why = explainMinStay(values, rules);
  return why && why.by !== null && why.base !== why.final
    ? plural(L.whyMinStay, { n: why.base, rule: why.by }, locale)
    : null;
}

/** How many of the selected nights each rule touches, in the order they were met. */
export function rulesOnNights(
  nights: ReadonlyArray<{ rules: NightRules | undefined }>,
): Array<{ name: string; adjustBps: number; nights: number }> {
  const byRule = new Map<string, { name: string; adjustBps: number; nights: number }>();
  for (const { rules } of nights) {
    // a price typed since is nobody's rule any more
    if (!rules || rules.base.rate === undefined) continue;
    for (const s of rules.steps) {
      if (s.adjustBps === 0) continue;
      const key = `${s.name}|${String(s.adjustBps)}`;
      const seen = byRule.get(key);
      if (seen) seen.nights += 1;
      else byRule.set(key, { name: s.name, adjustBps: s.adjustBps, nights: 1 });
    }
  }
  return [...byRule.values()];
}

/** The reasons behind a selection, in the side panel and the phone's sheet. */
export function WhyPanel({
  nights,
  currency,
  href,
  L,
  locale,
}: {
  nights: ReadonlyArray<{ values: Values; rules: NightRules | undefined }>;
  currency: string;
  /** The listing's price rules, when the selection is one listing. */
  href: string;
  L: CalendarLabels;
  locale: string;
}) {
  const only = nights.length === 1 ? nights[0]! : null;
  const lines: Reason[] = only
    ? only.rules
      ? reasonsOf(only.values, only.rules, currency, L, locale)
      : []
    : rulesOnNights(nights).map((r) => ({
        key: `${r.name}|${String(r.adjustBps)}`,
        label: (
          <>
            {r.name} <span className="text-muted">{signedPercent(r.adjustBps, locale)}</span>
          </>
        ),
        value: plural(L.whyOnNights, { n: r.nights }, locale),
      }));
  if (lines.length === 0) return null;
  return (
    <section className="rounded-xl bg-default px-3 py-2.5 text-xs" data-testid="why-panel">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-sans text-xs font-semibold">{L.whyTitle}</h3>
        <Link href={href} className="font-semibold text-accent hover:underline">
          {L.whyAll}
        </Link>
      </div>
      <ul className="mt-1.5 flex flex-col gap-1">
        {lines.map((l) => (
          <li key={l.key} className="flex justify-between gap-3">
            <span className="min-w-0 break-words">{l.label}</span>
            {l.value === undefined ? null : (
              <span className="shrink-0 text-end tabular-nums">{l.value}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "Keep my price": the selected nights are out of the price rules' reach until it is unticked. */
export function KeepPrice({
  checked,
  onChange,
  holdHours,
  L,
  locale,
}: {
  checked: boolean;
  onChange: (keep: boolean) => void;
  holdHours: number | null;
  L: CalendarLabels;
  locale: string;
}) {
  return (
    <label className="flex items-start gap-2.5 text-xs">
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-accent"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        data-testid="keep-price"
      />
      <span className="min-w-0">
        <span className="block font-semibold">{L.keepPriceField}</span>
        <span className="block text-[11px] text-muted">
          {plural(L.keepPriceHint, { hours: holdHours ?? 0 }, locale)}
        </span>
      </span>
    </label>
  );
}
