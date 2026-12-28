import type { NightChange } from "@pms/core";
import { money } from "../lib/format";

/** The words of a price's history, shared by the calendar and the host's assistant (CAL-8). */
export type Say = (key: string, values?: Record<string, string | number>) => string;

export interface ChangeLine {
  what: string;
  /** What it was and what it became, when both can be named. */
  from?: string;
  to?: string;
}

const KNOWN = new Set([
  "manual",
  "bulk",
  "undo",
  "put_back",
  "smart_pricing",
  "rate_import",
  "opportunity",
  "airbnb_import",
  "derived",
]);

/** "Bulk change by Ana Duarte", "Smart pricing", "Follows Standard rate" */
export function whoText(
  c: { source: string; by: { name: string } | null },
  follows: string | null,
  t: Say,
): string {
  const source = KNOWN.has(c.source) ? c.source : "other";
  if (source === "derived")
    return c.by
      ? t("by.derivedPerson", { plan: follows ?? "", name: c.by.name })
      : t("by.derived", { plan: follows ?? "" });
  return c.by ? t(`by.${source}Person`, { name: c.by.name }) : t(`by.${source}`);
}

/** What moved, in the order a host looks for it: the price, whether it can be sold, the rules. */
export function changeLines(
  change: NightChange,
  t: Say,
  currency: string,
  locale: string,
): ChangeLine[] {
  const out: ChangeLine[] = [];
  const price = (minor: number | null) =>
    minor === null ? t("noPrice") : money(minor, currency, locale);
  const nights = (n: number | null) => t("nights", { n: n ?? 1 });
  if (change.rate)
    out.push({ what: t("price"), from: price(change.rate[0]), to: price(change.rate[1]) });
  if (change.rates) out.push({ what: t("perGuests") });
  if (change.stopSell) out.push({ what: t(change.stopSell[1] ? "closed" : "opened") });
  if (change.minStay)
    out.push({
      what: t("minStay"),
      from: nights(change.minStay[0]),
      to: nights(change.minStay[1]),
    });
  for (const rule of ["minStayArrival", "minStayThrough"] as const) {
    const moved = change[rule];
    const word = (n: number | null) => (n === null ? t("asMinStay") : nights(n));
    if (moved) out.push({ what: t(rule), from: word(moved[0]), to: word(moved[1]) });
  }
  if (change.maxStay) {
    const most = (n: number | null) => (n ? nights(n) : t("noMaximum"));
    out.push({
      what: t("maxStay"),
      from: most(change.maxStay[0]),
      to: most(change.maxStay[1]),
    });
  }
  if (change.closedToArrival)
    out.push({ what: t(change.closedToArrival[1] ? "noArrivals" : "arrivals") });
  if (change.closedToDeparture)
    out.push({ what: t(change.closedToDeparture[1] ? "noDepartures" : "departures") });
  return out;
}

/** The same in one sentence, for a reader that cannot see an arrow. */
export const lineText = (l: ChangeLine, t: Say): string =>
  l.from !== undefined && l.to !== undefined
    ? t("fromTo", { what: l.what, from: l.from, to: l.to })
    : l.what;
