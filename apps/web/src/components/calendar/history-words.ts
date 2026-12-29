import type { CellChange } from "@pms/core";
import type { ChangedBy } from "@pms/db";
import { money } from "@/lib/format";

/** What happened to the price of a night, in words (spec 06 CAL-8). */
export type Say = (key: string, values?: Record<string, string | number>) => string;

/** The ways a price comes to change that have words of their own. */
const WAYS = new Set([
  "manual",
  "bulk",
  "undo",
  "put_back",
  "smart_pricing",
  "smart_pricing_undo",
  "smart_pricing_off",
  "today",
  "opportunity",
  "rate_import",
  "airbnb_import",
  "taken_over",
  "derived",
]);

/** "Changed in bulk by Ana Duarte", "Smart pricing", "Follows Standard rate". */
export function whoText(
  write: { source: string; by: ChangedBy | null },
  follows: string | null,
  t: Say,
): string {
  const source = write.source === "taken_over_shut" ? "taken_over" : write.source;
  const way = WAYS.has(source) ? source : "other";
  const plan = follows ?? "";
  if (!write.by) return t(`by.${way}`, { plan });
  const { name, kind } = write.by;
  return t(`by.${way}Person`, { plan, name: kind === "key" ? t("key", { name }) : name });
}

export interface Move {
  /** Which value moved. */
  of: keyof CellChange;
  what: string;
  /** What it was and what it became, where both have a word. */
  from?: string;
  to?: string;
}

/** What moved, in the order a host looks for it: the price, whether it can be sold, the rules. */
export function moves(change: CellChange, t: Say, currency: string, locale: string): Move[] {
  const out: Move[] = [];
  const price = (minor: number | null) =>
    minor === null ? t("noPrice") : money(minor, currency, locale);
  const nights = (n: number | null) => t("nights", { n: n ?? 1 });
  /** A longest stay of nothing is none. */
  const most = (n: number | null) => (n ? nights(n) : t("noMaximum"));
  const add = (of: Move["of"], words: { from: string; to: string }) =>
    out.push({ of, what: t(of === "rate" ? "price" : of), ...words });
  if (change.rate) add("rate", { from: price(change.rate[0]), to: price(change.rate[1]) });
  if (change.rates) out.push({ of: "rates", what: t("perGuests") });
  if (change.stopSell)
    out.push({ of: "stopSell", what: t(change.stopSell[1] ? "closed" : "opened") });
  for (const rule of ["minStay", "minStayArrival", "minStayThrough"] as const) {
    const moved = change[rule];
    if (moved) add(rule, { from: nights(moved[0]), to: nights(moved[1]) });
  }
  if (change.maxStay)
    add("maxStay", { from: most(change.maxStay[0]), to: most(change.maxStay[1]) });
  if (change.closedToArrival)
    out.push({
      of: "closedToArrival",
      what: t(change.closedToArrival[1] ? "noArrivals" : "arrivals"),
    });
  if (change.closedToDeparture)
    out.push({
      of: "closedToDeparture",
      what: t(change.closedToDeparture[1] ? "noDepartures" : "departures"),
    });
  return out;
}

/** The same in one sentence, for a reader that cannot see an arrow. */
export const moveText = (m: Move, t: Say): string =>
  m.from !== undefined && m.to !== undefined
    ? t("fromTo", { what: m.what, from: m.from, to: m.to })
    : m.what;

/** The prices a night had, the oldest first and the one it has last; changes come the other way. */
export function pricesOf(changes: ReadonlyArray<{ change: CellChange }>): number[] {
  const moved = changes.flatMap((c) => (c.change.rate ? [c.change.rate] : [])).reverse();
  return [moved[0]?.[0], ...moved.map((m) => m[1])].filter((p) => typeof p === "number");
}
