import {
  discountCells,
  findOpportunities,
  LocalDate,
  opportunityCards,
  type Opportunity,
  type OpportunityCard,
} from "@pms/core";
import {
  DrizzleOpportunityRepository,
  DrizzleRateImportRepository,
  type OpportunityActionRow,
} from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { applyCellEdits, undoOperation } from "./ari";
import { container } from "./container";
import { applySmartPricing, smartPlan, undoSmartPricing } from "./smart-pricing";
import { portfolioToday } from "./today";

/**
 * Opportunities for the console and the API (spec 11 §11.8). The list is worked out from the
 * calendar each time it is read, and again before a fix is made: a page left open since the
 * morning can never write to nights that have been booked in the meantime.
 */

const repo = (ctx: ActorCtx) => new DrizzleOpportunityRepository(ctx.tx, ctx.orgId);

/** "Not now" keeps an opportunity off the list for a week. */
const LATER_DAYS = 7;
/** A price cut gets two weeks to work before the same listing is called slow again. */
const SETTLE_DAYS = 14;

async function clockNow(ctx: ActorCtx): Promise<{ nowIso: string; today: string }> {
  const { clock } = await container();
  return { nowIso: clock.now().toString(), today: (await portfolioToday(ctx)).toString() };
}

export async function openOpportunities(ctx: ActorCtx): Promise<Opportunity[]> {
  const { today } = await clockNow(ctx);
  const hidden = await repo(ctx).hidden(today);
  return findOpportunities(await repo(ctx).facts(today)).filter((o) => !hidden.has(o.key));
}

export interface OpportunitiesView {
  today: string;
  cards: OpportunityCard[];
  done: OpportunityActionRow[];
  aside: Awaited<ReturnType<DrizzleOpportunityRepository["putAside"]>>;
}

export async function opportunitiesView(ctx: ActorCtx): Promise<OpportunitiesView> {
  const { today } = await clockNow(ctx);
  return {
    today,
    cards: opportunityCards(await openOpportunities(ctx), today),
    done: await repo(ctx).done(),
    aside: await repo(ctx).putAside(today),
  };
}

/** The cards worth most today, for the home page. */
export async function topOpportunities(
  ctx: ActorCtx,
  limit: number,
): Promise<{ today: string; cards: OpportunityCard[] }> {
  const { today } = await clockNow(ctx);
  return { today, cards: opportunityCards(await openOpportunities(ctx), today).slice(0, limit) };
}

/** One bulk operation that can be undone, and the property it belongs to. */
export interface FixRef {
  propertyId: string;
  operationId: string;
}
export interface FixResult {
  /** Opportunities put right. */
  fixed: number;
  /** Nights whose price or rules changed. */
  nights: number;
  /** No longer there: booked, or fixed by somebody else since the page was read. */
  gone: number;
  operations: FixRef[];
}

/** Do what the list proposes, for exactly the lines somebody saw; each property is one undo. */
export async function applyOpportunities(
  ctx: ActorCtx,
  keys: readonly string[],
  propertyId?: string,
): Promise<FixResult> {
  const at = await clockNow(ctx);
  const wanted = new Set(keys);
  const list = (await openOpportunities(ctx)).filter(
    (o) =>
      wanted.has(o.key) && o.fix.type !== "link" && (!propertyId || o.propertyId === propertyId),
  );
  const out: FixResult = { fixed: 0, nights: 0, gone: wanted.size - list.length, operations: [] };
  const write = async (own: readonly Opportunity[], until?: string): Promise<void> => {
    const [first] = own;
    if (!first) return;
    const { operationId, nights } = await makeFix(ctx, own);
    if (!operationId) {
      out.gone += own.length;
      return;
    }
    for (const o of own)
      await repo(ctx).record(o, {
        state: "applied",
        operationId,
        until,
        userId: ctx.userId,
        ...at,
      });
    out.fixed += own.length;
    out.nights += nights;
    out.operations.push({ propertyId: first.propertyId, operationId });
  };
  const cells = list.filter((o) => o.fix.type === "cells");
  for (const id of new Set(cells.map((o) => o.propertyId)))
    await write(cells.filter((o) => o.propertyId === id));
  const settled = LocalDate.parse(at.today).plusDays(SETTLE_DAYS).toString();
  for (const o of list.filter((x) => x.fix.type !== "cells"))
    await write([o], o.fix.type === "discount" ? settled : undefined);
  return out;
}

/** The fix of one property's calendar lines together, or of one price line. */
async function makeFix(
  ctx: ActorCtx,
  own: readonly Opportunity[],
): Promise<{ operationId: string | null; nights: number }> {
  const { propertyId, currency, fix } = own[0]!;
  if (fix.type === "smart_prices") {
    const plan = await smartPlan(ctx, propertyId, fix.ratePlanId);
    const { operationId, changed } = await applySmartPricing(ctx, plan);
    return { operationId, nights: changed };
  }
  if (fix.type === "discount") {
    const open = await repo(ctx).openCells(fix.ratePlanIds, fix.from, fix.to);
    const { guardRails } = await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(propertyId);
    const { cells } = discountCells(open, fix.offBps, currency, guardRails.floorMinor ?? null);
    if (cells.length === 0) return { operationId: null, nights: 0 };
    const { undoId } = await applyCellEdits(ctx, propertyId, cells, "opportunity");
    return { operationId: undoId, nights: new Set(cells.map((c) => c.date)).size };
  }
  const cells = own.flatMap((o) => (o.fix.type === "cells" ? o.fix.cells : []));
  const { undoId } = await applyCellEdits(ctx, propertyId, cells, "opportunity");
  return { operationId: undoId, nights: own.reduce((n, o) => n + (o.frees?.dates.length ?? 0), 0) };
}

/** Put the nights of a fix back the way they were; the opportunity is on the list again. */
export async function undoOpportunities(
  ctx: ActorCtx,
  operations: readonly FixRef[],
): Promise<{ nights: number }> {
  let nights = 0;
  for (const { propertyId, operationId } of operations)
    nights +=
      (await repo(ctx).kindOf(operationId)) === "smart_prices"
        ? (await undoSmartPricing(ctx, propertyId, operationId)).nights
        : (await undoOperation(ctx, operationId, propertyId)).cellCount;
  return { nights };
}

/** "Not now" for a week, or "don't show again" for exactly this one. */
export async function putAsideOpportunities(
  ctx: ActorCtx,
  propertyId: string,
  keys: readonly string[],
  how: "later" | "never",
): Promise<{ aside: number }> {
  const at = await clockNow(ctx);
  const wanted = new Set(keys);
  const list = (await openOpportunities(ctx)).filter(
    (o) => wanted.has(o.key) && o.propertyId === propertyId,
  );
  for (const o of list)
    await repo(ctx).record(o, {
      state: how === "later" ? "snoozed" : "dismissed",
      ...(how === "later"
        ? { until: LocalDate.parse(at.today).plusDays(LATER_DAYS).toString() }
        : {}),
      userId: ctx.userId,
      ...at,
    });
  return { aside: list.length };
}

export const restoreOpportunity = (ctx: ActorCtx, propertyId: string, key: string): Promise<void> =>
  repo(ctx).restore(propertyId, key);
