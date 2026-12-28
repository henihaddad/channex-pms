import type { PriceStep } from "@pms/core";
import {
  DrizzlePropertyRepository,
  DrizzleSmartPricingRepository,
  DrizzleTodayRepository,
  rawRows,
  sql,
  type SmartPlanRow,
} from "@pms/db";
import { computePlan, pricingContext } from "@pms/jobs";
import type { ActorCtx } from "../with-permission";
import { applyPrices, type PriceChange } from "../ari";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { portfolioToday } from "../portfolio-day";
import { applyTips } from "../smart-pricing";
import { DAYS, plus } from "./week";

/** The coming week's empty nights (spec 06 §6.5c), each with a price that has a better chance. */

export interface PricesNeed {
  nights: number;
  places: string[];
}

const emptyThisWeek = async (ctx: ActorCtx, today: string) =>
  new DrizzleTodayRepository(ctx.tx, ctx.orgId).emptyNights(
    today,
    plus(today, DAYS),
    (await container()).clock.now().toString(),
  );

export async function pricesNeed(ctx: ActorCtx, today: string): Promise<PricesNeed> {
  const empty = await emptyThisWeek(ctx, today);
  const ids = [...new Set(empty.map((n) => n.propertyId))];
  if (ids.length === 0) return { nights: 0, places: [] };
  const titles = await rawRows<{ id: string; title: string }>(
    ctx.tx,
    sql`select id, title from property where id in (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )}) order by title`,
  );
  return { nights: empty.length, places: titles.map((t) => t.title) };
}

export interface EmptyNightView {
  date: string;
  free: number;
  units: number;
  nowMinor: number;
  /** What smart pricing would ask, when that is less than now; null when it would not go lower. */
  toMinor: number | null;
  minStay: number;
  /** A shorter minimum stay that lets the gap be booked at all. */
  toMinStay: number | null;
  /** The step that moved the price most, for "why". */
  why: PriceStep | null;
}
export interface EmptyPlace {
  ratePlanId: string;
  propertyId: string;
  place: string;
  currency: string;
  /** Smart pricing suggests prices here already; else this was worked out for this look only. */
  on: boolean;
  /** Never below this: the host's floor, else half of today's price is the limit of the shortcuts. */
  floorMinor: number | null;
  nights: EmptyNightView[];
}

const strongest = (steps: readonly PriceStep[]): PriceStep | null =>
  [...steps]
    .filter((s) => s.toMinor < s.fromMinor)
    .sort((a, b) => a.toMinor - a.fromMinor - (b.toMinor - b.fromMinor))[0] ?? null;

/** Every empty night of the coming week with a better price for it, place by place. Reads only. */
export async function emptyNightPrices(ctx: ActorCtx): Promise<EmptyPlace[]> {
  const c = await container();
  const today = await portfolioToday(ctx);
  const empty = await emptyThisWeek(ctx, today);
  if (empty.length === 0) return [];
  const pricing = await pricingContext(ctx.tx, ctx.orgId, today);
  const plans = new Map(pricing.plans.map((p) => [p.ratePlanId, p]));
  const properties = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const nowIso = c.clock.now().toString();
  const out: EmptyPlace[] = [];
  for (const ratePlanId of [...new Set(empty.map((n) => n.ratePlanId))]) {
    const plan = plans.get(ratePlanId);
    if (!plan) continue;
    const mine = empty.filter((n) => n.ratePlanId === ratePlanId);
    const cells = new Map(
      (await properties.rateCells(ratePlanId, mine[0]!.date, mine.at(-1)!.date)).map((x) => [
        x.date,
        x.values,
      ]),
    );
    const tips = await nightTips(ctx, plan, pricing, {
      today: c.clock.today(plan.timezone).toString(),
      nowIso,
      until: mine.at(-1)!.date,
    });
    out.push({
      ratePlanId,
      propertyId: plan.propertyId,
      place:
        plan.plansOfProperty === 1
          ? plan.propertyTitle
          : `${plan.propertyTitle} · ${plan.roomTypeTitle}`,
      currency: plan.currency,
      on: plan.settings.mode !== "off",
      floorMinor: plan.settings.minMinor,
      nights: mine.map((n) => {
        const found = tips.get(n.date);
        // an empty night this close is never filled by asking more
        const tip = found && found.priceMinor <= n.rateMinor ? found : null;
        const minStay = cells.get(n.date)?.minStay ?? 1;
        return {
          date: n.date,
          free: n.free,
          units: n.units,
          nowMinor: n.rateMinor,
          toMinor: tip && tip.priceMinor < n.rateMinor ? tip.priceMinor : null,
          minStay,
          toMinStay: tip?.minStay && tip.minStay < minStay ? tip.minStay : null,
          why: tip ? strongest(tip.steps) : null,
        };
      }),
    });
  }
  return out.sort((a, b) => a.place.localeCompare(b.place));
}

/** The tips stored for a place that has smart pricing on; for one that has not, the same sum done now. */
async function nightTips(
  ctx: ActorCtx,
  plan: SmartPlanRow,
  pricing: Awaited<ReturnType<typeof pricingContext>>,
  at: { today: string; nowIso: string; until: string },
): Promise<Map<string, { priceMinor: number; minStay: number | null; steps: PriceStep[] }>> {
  if (plan.settings.mode !== "off") {
    const stored = await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).suggestions({
      ratePlanIds: [plan.ratePlanId],
      from: at.today,
      to: at.until,
      states: ["open"],
    });
    return new Map(stored.map((s) => [s.date, s]));
  }
  const done = await computePlan(
    ctx.tx,
    ctx.orgId,
    pricing,
    plan,
    { ...plan.settings, mode: "suggest", windowDays: DAYS },
    at,
  );
  return new Map(
    (done?.plan.nights ?? []).filter((n) => n.state === "move").map((n) => [n.date, n]),
  );
}

/**
 * The prices a person saw and said yes to. A tip of smart pricing is accepted as one, so it stays
 * smart pricing's to look after; anything else is a price set by hand.
 */
export async function setEmptyNightPrices(
  ctx: ActorCtx,
  i: { how: "tips" | "mine"; nights: PriceChange[] },
): Promise<{ nights: number; changed: number; undo: Array<{ id: string; propertyId: string }> }> {
  const plans = new Map(
    (await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).plans()).map((p) => [
      p.ratePlanId,
      p,
    ]),
  );
  const out = {
    nights: 0,
    changed: 0,
    undo: [] as Array<{ id: string; propertyId: string }>,
  };
  for (const ratePlanId of [...new Set(i.nights.map((n) => n.ratePlanId))]) {
    const plan = plans.get(ratePlanId);
    if (!plan) throw new HttpProblem(404, "not_found", "Rate plan not found");
    const mine = i.nights.filter((n) => n.ratePlanId === ratePlanId);
    if (i.how === "tips" && plan.settings.mode !== "off") {
      const done = await applyTips(ctx, {
        ratePlanIds: [ratePlanId],
        dates: mine.map((n) => n.date),
      });
      out.nights += done.nights;
      out.changed += mine.length - done.nights;
      out.undo.push(...done.undo);
      continue;
    }
    const done = await applyPrices(ctx, plan.propertyId, mine, "today");
    out.nights += done.nights;
    out.changed += done.changed;
    if (done.undoId) out.undo.push({ id: done.undoId, propertyId: plan.propertyId });
  }
  return out;
}
