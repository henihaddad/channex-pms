import { hourAt, openNights } from "@pms/core";
import { DrizzleBookingRulesRepository } from "@pms/db";
import { rulesEffect, saveBookingRules, type RulesEffect } from "@pms/jobs";
import type { RulePlace, RulesAnswer, RulesChange, RulesOverview } from "@/components/rules/types";
import { container } from "./container";
import { notFound } from "./errors";
import { rightsOf } from "./rights";
import type { ActorCtx } from "./with-permission";

/**
 * How late and how far ahead guests may book, the nights that stay free between stays and the
 * rooms kept for the host's own site (spec 06 §6.4), for the owner-operator and the
 * property_manager (spec 02): every place on one page, one save for one or many of them.
 */
export async function rulePlaces(
  ctx: Pick<ActorCtx, "tx" | "orgId">,
  propertyIds?: readonly string[],
): Promise<RulePlace[]> {
  const nowMs = (await container()).clock.now().epochMilliseconds;
  const places = await new DrizzleBookingRulesRepository(ctx.tx, ctx.orgId).places(propertyIds);
  return places.map(({ title, timezone, ...p }) => {
    const { today, first, last } = openNights(p.rules, hourAt(nowMs, timezone));
    const end = p.horizonEnd;
    return {
      ...p,
      name: title,
      today,
      first,
      last: last !== null && end !== null && last > end ? end : (last ?? end),
    };
  });
}

export async function rulesOverview(ctx: ActorCtx): Promise<RulesOverview> {
  const may = await rightsOf(ctx);
  return { places: await rulePlaces(ctx), can: { change: may("yield_rule:update") } };
}

/** What the rules would do to the calendar as it is, before anything is saved. */
export async function tryRules(ctx: ActorCtx, change: RulesChange): Promise<RulesEffect> {
  const nowMs = (await container()).clock.now().epochMilliseconds;
  const effect = await rulesEffect(ctx.tx, ctx.orgId, change.propertyId, change.rules, nowMs);
  if (!effect) throw notFound();
  return effect;
}

export async function saveRules(
  ctx: ActorCtx,
  changes: readonly RulesChange[],
): Promise<Extract<RulesAnswer, { ok: true }>> {
  const nowMs = (await container()).clock.now().epochMilliseconds;
  const before = await saveBookingRules(ctx.tx, ctx.orgId, changes, nowMs, ctx.userId);
  if (before.length !== new Set(changes.map((c) => c.propertyId)).size) throw notFound();
  return { ok: true, places: before.length, before };
}
