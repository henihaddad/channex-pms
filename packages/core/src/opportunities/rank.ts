import { LocalDate } from "../shared/local-date.js";
import { NIGHT_KINDS, type Opportunity, type OpportunityKind } from "./types.js";

/** Of every hundred, how many are worth acting on when nothing in the history says so. */
const DEFAULT_CHANCE = 40;

/**
 * Money that is owed and what stopped working come first, then the prices the host asked to see
 * before they change, then nights that may still sell, then things set up once.
 */
const TIER: Record<OpportunityKind, number> = {
  unpaid: 0,
  channel_off: 0,
  rules: 1,
  gap: 2,
  late_stay: 2,
  closed: 2,
  soon: 2,
  low_price: 2,
  busy: 2,
  extend: 2,
  weekend: 3,
  channel_missing: 3,
};

/** What an opportunity is likely worth: the order of the page, never a number on it. */
const weight = (o: Opportunity): number =>
  TIER[o.kind] === 0
    ? o.amountMinor
    : Math.floor((o.amountMinor * (o.chancePct ?? DEFAULT_CHANCE)) / 100);

/** How long "not now" lasts. Nights pass by themselves; the rest is worth another look later. */
const HIDDEN_DAYS: Partial<Record<OpportunityKind, number>> = {
  rules: 7,
  channel_off: 30,
  weekend: 90,
  channel_missing: 90,
};

/** The day something hidden today may come back, or null when it never does. */
export function hiddenUntil(kind: OpportunityKind, today: string): string | null {
  const days = HIDDEN_DAYS[kind];
  return days === undefined ? null : LocalDate.parse(today).plusDays(days).toString();
}

export interface OpportunityGroup {
  kind: OpportunityKind;
  items: Opportunity[];
  /** Per currency, because amounts of two currencies are never added. */
  totals: Array<{ currency: string; amountMinor: number }>;
}

export function totalsOf(
  items: readonly Opportunity[],
): Array<{ currency: string; amountMinor: number }> {
  const by = new Map<string, number>();
  for (const o of items) by.set(o.currency, (by.get(o.currency) ?? 0) + o.amountMinor);
  return [...by]
    .map(([currency, amountMinor]) => ({ currency, amountMinor }))
    .sort((a, b) => b.amountMinor - a.amountMinor || (a.currency < b.currency ? -1 : 1));
}

/** One group per kind, the surest money first, and the same inside each group. */
export function groupOpportunities(all: readonly Opportunity[]): OpportunityGroup[] {
  const groups = new Map<OpportunityKind, Opportunity[]>();
  for (const o of all) groups.set(o.kind, [...(groups.get(o.kind) ?? []), o]);
  const total = (items: readonly Opportunity[]) => items.reduce((n, o) => n + weight(o), 0);
  return [...groups]
    .map(([kind, items]) => ({
      kind,
      items: [...items].sort((a, b) => weight(b) - weight(a) || (a.key < b.key ? -1 : 1)),
      totals: totalsOf(items),
    }))
    .sort(
      (a, b) =>
        TIER[a.kind] - TIER[b.kind] ||
        total(b.items) - total(a.items) ||
        (a.kind < b.kind ? -1 : 1),
    );
}

/** What the free nights add up to. Each night is in one kind only, so nothing counts twice. */
export const nightTotals = (all: readonly Opportunity[]) =>
  totalsOf(all.filter((o) => (NIGHT_KINDS as readonly string[]).includes(o.kind)));

/**
 * What somebody sees on the button, in one short text: the nights, the amount and the values it
 * writes. When it differs at the press, a price moved in between and nothing is written.
 */
export function opportunityVersion(o: Opportunity): string {
  let [rates, stays] = [0, 0];
  for (const { values: v } of o.changes) {
    rates += v.rate ?? 0;
    stays += (v.minStay ?? 0) + (v.minStayArrival ?? 0) + (v.minStayThrough ?? 0);
  }
  return [o.nights.length, o.amountMinor, o.changes.length, rates, stays].join(".");
}
