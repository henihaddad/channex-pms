import { dayNumber } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import { demandBps, demandReader } from "./demand.js";
import { NEUTRAL_BPS, roundPrice, settingsProblems } from "./settings.js";
import type {
  MinStayReason,
  NightState,
  NightStatus,
  PricedNight,
  PriceFactor,
  PricingContext,
  PricingEvent,
  SmartPricingSettings,
} from "./types.js";

export function nightStatus(n: NightState): NightStatus {
  if (n.sellable <= 0) return "blocked";
  if (n.booked >= n.sellable) return "booked";
  return n.closed ? "closed" : "open";
}

/**
 * Holes in a single listing's calendar: runs of open nights with a booking or a block on
 * both sides. A run that starts tonight counts too, because nobody can arrive before today.
 * Runs that reach the end of the data are not holes; the calendar simply stops there.
 */
export function findGaps(
  nights: readonly NightState[],
  today: string,
  maxNights: number,
): Map<string, { from: string; nights: number }> {
  const out = new Map<string, { from: string; nights: number }>();
  const list = nights.filter((n) => n.date >= today).sort((a, b) => (a.date < b.date ? -1 : 1));
  let run: NightState[] = [];
  for (const [i, n] of list.entries()) {
    const follows = i === 0 || dayNumber(list[i - 1]!.date) + 1 === dayNumber(n.date);
    if (!follows) run = [];
    if (nightStatus(n) === "open") {
      // a run that opens the data later than today has no known night before it
      if (run.length > 0 || i > 0 || n.date === today) run.push(n);
      continue;
    }
    if (run.length > 0 && run.length <= maxNights)
      for (const g of run) out.set(g.date, { from: run[0]!.date, nights: run.length });
    run = [];
  }
  return out;
}

/** The event that moves this night most; two events on one night are not added together. */
export function eventOn(date: string, events: readonly PricingEvent[]): PricingEvent | undefined {
  return events
    .filter((e) => e.from <= date && date <= e.to)
    .reduce<PricingEvent | undefined>(
      (best, e) => (best === undefined || Math.abs(e.bps) > Math.abs(best.bps) ? e : best),
      undefined,
    );
}

/** The gradual last-minute discount: nothing at `days` ahead, the full amount on the day. */
export function lastMinuteBps(lead: number, rule: { offBps: number; days: number }): number {
  if (rule.offBps === 0 || lead < 0 || lead >= rule.days) return 0;
  return Math.round((rule.offBps * (rule.days - lead)) / rule.days / 100) * 100;
}

interface Discount {
  key: "demand" | "last_minute" | "gap";
  bps: number;
  detail: Record<string, string | number>;
}

/**
 * Price every night. Months, weekdays and events always apply, because the manager typed
 * them. Premiums add up. Of the discounts only the largest is taken off: three small reasons
 * to be cheaper must not turn into a giveaway. The price is then rounded and kept inside the
 * minimum and maximum, and both show up as steps of their own when they change it.
 */
export function priceNights(
  settings: SmartPricingSettings,
  nights: readonly NightState[],
  ctx: PricingContext,
): PricedNight[] {
  const problems = settingsProblems(settings);
  if (problems.length > 0)
    throw new TypeError(`Smart pricing is not set up: ${problems.join(", ")}`);
  const { baseMinor, minMinor, maxMinor } = settings;
  const today = dayNumber(ctx.today);
  const demandOn = demandReader(nights, ctx);
  // several rooms of one type have no single calendar to find a hole in
  const single = nights.every((n) => n.sellable <= 1);
  const gaps = findGaps(single ? nights : [], ctx.today, settings.gap.maxNights);

  return nights.map((n) => {
    const night = dayNumber(n.date);
    const lead = night - today;
    const month = Number(n.date.slice(5, 7));
    const weekday = ((night + 3) % 7) + 1; // Monday first; day 0 was a Thursday
    const factors: PriceFactor[] = [
      { key: "base", bps: 0, amountMinor: baseMinor!, detail: { minor: baseMinor! } },
    ];
    let price = baseMinor!;
    const apply = (
      key: PriceFactor["key"],
      bps: number,
      detail: Record<string, string | number>,
    ): void => {
      if (bps === 0) return;
      const next = Money.of(price, ctx.currency).multiply(
        NEUTRAL_BPS + bps,
        NEUTRAL_BPS,
        "half-up",
      ).minor;
      factors.push({ key, bps, amountMinor: next - price, detail });
      price = next;
    };

    apply("month", settings.monthBps[month - 1]! - NEUTRAL_BPS, { month });
    apply("weekday", settings.weekdayBps[weekday - 1]! - NEUTRAL_BPS, { weekday });
    const event = eventOn(n.date, settings.events);
    if (event) apply("event", event.bps, { name: event.name });

    const discounts: Discount[] = [];
    const signal = demandOn(n.date);
    if (signal) {
      const bps = demandBps(signal, settings.demand);
      const detail = { ...signal };
      if (bps > 0) apply("demand", bps, detail);
      if (bps < 0) discounts.push({ key: "demand", bps: -bps, detail });
    }
    if (lead > settings.farOut.afterDays)
      apply("far_out", settings.farOut.addBps, { lead, days: settings.farOut.afterDays });

    const soon = lastMinuteBps(lead, settings.lastMinute);
    if (soon > 0)
      discounts.push({
        key: "last_minute",
        bps: soon,
        detail: { lead, days: settings.lastMinute.days },
      });
    const gap = gaps.get(n.date);
    if (gap && settings.gap.offBps > 0)
      discounts.push({ key: "gap", bps: settings.gap.offBps, detail: { nights: gap.nights } });

    discounts.sort((a, b) => b.bps - a.bps);
    for (const [i, d] of discounts.entries())
      if (i === 0) apply(d.key, -d.bps, d.detail);
      else
        factors.push({ key: d.key, bps: -d.bps, amountMinor: 0, detail: d.detail, skipped: true });

    const rounded = roundPrice(price, ctx.currency, settings.rounding);
    const step = (key: PriceFactor["key"], to: number, detail: Record<string, string | number>) => {
      if (to === price) return;
      factors.push({ key, bps: 0, amountMinor: to - price, detail });
      price = to;
    };
    step("rounding", rounded, {});
    if (price < minMinor!) step("floor", minMinor!, { minor: minMinor! });
    if (price > maxMinor!) step("ceiling", maxMinor!, { minor: maxMinor! });

    const stay = minStayFor(settings, n, lead, event, gap?.nights ?? null);
    return {
      date: n.date,
      status: nightStatus(n),
      priceMinor: price,
      minStay: stay.value === (n.minStay ?? 1) ? null : stay.value,
      minStayReason: stay.value === (n.minStay ?? 1) ? null : stay.reason,
      factors,
    };
  });
}

/**
 * The minimum stay a night should ask for. It only ever gets in the way less than usual,
 * except over an event the manager gave its own minimum. When the reason goes away (the
 * booking next door is cancelled) the usual minimum comes back.
 */
function minStayFor(
  settings: SmartPricingSettings,
  n: NightState,
  lead: number,
  event: PricingEvent | undefined,
  gapNights: number | null,
): { value: number; reason: MinStayReason } {
  let value = n.usualMinStay ?? n.minStay ?? 1;
  let reason: MinStayReason = "usual";
  if (event?.minStay != null) {
    value = event.minStay;
    reason = "event";
  }
  if (lead >= 0 && lead < settings.shortStay.withinDays && settings.shortStay.nights < value) {
    value = settings.shortStay.nights;
    reason = "short_stay";
  }
  if (settings.gap.fitMinStay && gapNights !== null && gapNights < value) {
    value = gapNights;
    reason = "gap";
  }
  return { value, reason };
}
