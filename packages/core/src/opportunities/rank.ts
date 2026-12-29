import type { RoomTypePart } from "../inventory/shared.js";
import { LocalDate } from "../shared/local-date.js";
import { byText } from "../shared/order.js";
import { isNightKind, type Opportunity, type OpportunityKind } from "./types.js";

/** Of every hundred, how many are worth acting on when nothing in the history says so. */
const DEFAULT_CHANCE = 40;

/** Nights first, because they pass. A channel is set up once, and it is as good an idea next week. */
const LATER: ReadonlySet<OpportunityKind> = new Set(["channel_missing"]);

/** What an opportunity is likely worth: the order of the page, never a number on it. */
const weight = (o: Opportunity): number =>
  Math.floor((o.amountMinor * (o.chancePct ?? DEFAULT_CHANCE)) / 100);

/** How long "not now" lasts, in days. Nights pass by themselves; a channel may come up again. */
const HIDDEN_DAYS: Partial<Record<OpportunityKind, number>> = { channel_missing: 90 };

/** The day something hidden today may come back, or null when it never does. */
export function hiddenUntil(kind: OpportunityKind, today: string): string | null {
  const days = HIDDEN_DAYS[kind];
  return days === undefined ? null : LocalDate.parse(today).plusDays(days).toString();
}

/** Per currency, because amounts of two currencies are never added. */
export interface CurrencyTotal {
  currency: string;
  amountMinor: number;
}

export interface OpportunityGroup {
  kind: OpportunityKind;
  items: Opportunity[];
  totals: CurrencyTotal[];
}

/**
 * Without the ones that would count a night twice. A place that is sold as a whole and in parts
 * (spec 06 §6.2a) can have the same free night in both: then the parts count and the whole does not.
 */
function countedOnce(
  items: readonly Opportunity[],
  parts: readonly RoomTypePart[],
): readonly Opportunity[] {
  if (parts.length === 0) return items;
  const found = new Set(items.flatMap((o) => o.nights.map((d) => `${o.roomTypeId ?? ""}|${d}`)));
  return items.filter(
    (o) =>
      !parts.some(
        (p) => p.wholeId === o.roomTypeId && o.nights.some((d) => found.has(`${p.partId}|${d}`)),
      ),
  );
}

/** What they add up to, no night counted twice. */
export function totalsOf(
  items: readonly Opportunity[],
  parts: readonly RoomTypePart[] = [],
): CurrencyTotal[] {
  const by = new Map<string, number>();
  for (const o of countedOnce(items, parts))
    by.set(o.currency, (by.get(o.currency) ?? 0) + o.amountMinor);
  return [...by]
    .map(([currency, amountMinor]) => ({ currency, amountMinor }))
    .sort((a, b) => b.amountMinor - a.amountMinor || byText(a.currency, b.currency));
}

/** One group per kind, the surest money first, and the same inside each group. */
export function groupOpportunities(
  all: readonly Opportunity[],
  parts: readonly RoomTypePart[] = [],
): OpportunityGroup[] {
  const groups = new Map<OpportunityKind, Opportunity[]>();
  for (const o of all) groups.set(o.kind, [...(groups.get(o.kind) ?? []), o]);
  const total = (g: OpportunityGroup) => g.items.reduce((sum, o) => sum + weight(o), 0);
  return [...groups]
    .map(([kind, items]) => ({
      kind,
      items: [...items].sort((a, b) => weight(b) - weight(a) || byText(a.key, b.key)),
      totals: totalsOf(items, parts),
    }))
    .sort(
      (a, b) =>
        Number(LATER.has(a.kind)) - Number(LATER.has(b.kind)) ||
        total(b) - total(a) ||
        byText(a.kind, b.kind),
    );
}

/** How many free nights there are and what they add up to. Each is in one kind only. */
export function withinReach(
  all: readonly Opportunity[],
  parts: readonly RoomTypePart[] = [],
): { nights: number; totals: CurrencyTotal[] } {
  const free = countedOnce(
    all.filter((o) => isNightKind(o.kind)),
    parts,
  );
  return { nights: free.reduce((n, o) => n + o.nights.length, 0), totals: totalsOf(free) };
}

/**
 * What somebody sees on the button, in one short text: the nights, the amount and the values it
 * writes. When it differs at the press, the calendar moved in between and nothing is written.
 */
export function opportunityVersion(o: Opportunity): string {
  const stays = o.changes.reduce(
    (sum, { values: v }) =>
      sum + (v.minStay ?? 0) + (v.minStayArrival ?? 0) + (v.minStayThrough ?? 0),
    0,
  );
  return [o.nights.length, o.amountMinor, o.changes.length, stays].join(".");
}
