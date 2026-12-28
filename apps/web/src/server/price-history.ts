import { alreadyBack, beforeChange } from "@pms/core";
import {
  DrizzlePriceHistoryRepository,
  rawRows,
  sql,
  type NightChangeRow,
  type NightNow,
} from "@pms/db";
import { applyCellEdits } from "./ari";
import { container } from "./container";
import { HttpProblem } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * Who or what changed the price of a night, when, and what it was before (spec 06 CAL-8). A price
 * that several people and the product itself may set is only trusted when it can say why it moved,
 * and put back with one press.
 */
export interface NightHistory {
  propertyId: string;
  ratePlanId: string;
  night: string;
  listing: string;
  plan: string;
  currency: string;
  timezone: string;
  /** The rate plan this one's prices follow: they are changed, and put back, there. */
  follows: string | null;
  /** The night as it stands; null when the calendar does not reach that far. */
  now: NightNow | null;
  /** The last change first. */
  changes: Array<NightChangeRow & { canPutBack: boolean }>;
  /** There are older changes than these. */
  more: boolean;
}

export interface NightRef {
  propertyId: string;
  ratePlanId: string;
  night: string;
}

const SHOWN = 30;

export async function nightHistory(ctx: ActorCtx, i: NightRef): Promise<NightHistory> {
  const [plan] = await rawRows<{
    plan: string;
    listing: string;
    currency: string;
    timezone: string;
    follows: string | null;
  }>(
    ctx.tx,
    sql`select rp.title as plan, p.title as listing, p.currency, p.timezone, parent.title as follows
        from rate_plan rp join property p on p.id = rp.property_id
          left join rate_plan parent on parent.id = rp.parent_rate_plan_id
        where rp.id = ${i.ratePlanId} and rp.property_id = ${i.propertyId}`,
  );
  if (!plan) throw new HttpProblem(404, "not_found", "No such rate plan in this property");
  const repo = new DrizzlePriceHistoryRepository(ctx.tx, ctx.orgId);
  const now = await repo.now(i.ratePlanId, i.night);
  const list = await repo.ofNight(i.ratePlanId, i.night, SHOWN + 1);
  const today = (await container()).clock.today(plan.timezone).toString();
  const open = plan.follows === null && i.night >= today;
  // an owner who may look at their own home sees what changed, not who of the staff did it
  const who = <T extends { by: NightNow["by"] }>(x: T): T =>
    ctx.rowFilter ? { ...x, by: null } : x;
  return {
    propertyId: i.propertyId,
    ratePlanId: i.ratePlanId,
    night: i.night,
    ...plan,
    now: now && who(now),
    changes: list.slice(0, SHOWN).map((c) => ({
      ...who(c),
      canPutBack:
        open && now !== null && c.change.rate?.[0] !== null && !alreadyBack(c.change, now.values),
    })),
    more: list.length > SHOWN,
  };
}

/** The night as it was before one change, through the calendar's ordinary edit: sent and undoable. */
export async function putBack(
  ctx: ActorCtx,
  i: NightRef & { changeId: string; version: number },
): Promise<{ ok: true; undoId: string } | { ok: false }> {
  const { changes } = await nightHistory(ctx, i);
  const change = changes.find((c) => c.id === i.changeId);
  if (!change?.canPutBack) return { ok: false };
  const { undoId } = await applyCellEdits(
    ctx,
    i.propertyId,
    [
      {
        ratePlanId: i.ratePlanId,
        date: i.night,
        values: beforeChange(change.change),
        expectedVersion: i.version,
      },
    ],
    "put_back",
  );
  return undoId ? { ok: true, undoId } : { ok: false };
}
