import { cache } from "react";
import {
  asSystem,
  listingToday as dayAt,
  listingZones,
  portfolioToday as dayOfMost,
  portfolioZone as zoneOfMost,
} from "@pms/db";
import { container } from "./container";
import { currentOrgId } from "./session";
import type { ActorCtx } from "./with-permission";

type Reading = Pick<ActorCtx, "tx" | "orgId">;

/** The clock that most of the account's listings live by (spec 11 §11.5). */
export const portfolioZone = (ctx: Reading): Promise<string> => zoneOfMost(ctx.tx, ctx.orgId);

/**
 * Today where most of the account's listings are: the day of every page and every file about all
 * of them. In New York it is still Monday when a server has long turned to Tuesday.
 */
export const portfolioToday = async (ctx: Reading): Promise<string> =>
  (await dayOfMost(ctx.tx, ctx.orgId, (await container()).clock)).toString();

/**
 * Today at one listing: the day of whatever is about that listing alone. One that is not here yet
 * has no clock either, and most likely stands where the others do.
 */
export const listingToday = async (ctx: Reading, propertyId: string | null): Promise<string> =>
  propertyId === null
    ? portfolioToday(ctx)
    : (await dayAt(ctx.tx, propertyId, (await container()).clock)).toString();

/** A day together with the clock it was read from: a page that stays open can tell when it is over. */
export interface DayHere {
  today: string;
  zone: string;
}

/** The day a page goes by, and the listings where it is another one right now. */
export interface DayOfPage extends DayHere {
  elsewhere: Array<{ today: string; listings: number }>;
}

/** The day of a page about some listings, or about all of them: most of them decide. */
export async function dayOfPage(
  ctx: Reading,
  propertyIds: readonly string[] | null,
): Promise<DayOfPage> {
  const { clock } = await container();
  const [here, ...others] = await listingZones(ctx.tx, ctx.orgId, propertyIds);
  const zone = here?.zone ?? "UTC";
  const today = clock.today(zone).toString();
  const elsewhere = new Map<string, number>();
  for (const o of others) {
    const there = clock.today(o.zone).toString();
    if (there !== today) elsewhere.set(there, (elsewhere.get(there) ?? 0) + o.listings);
  }
  return {
    today,
    zone,
    elsewhere: [...elsewhere].map(([day, listings]) => ({ today: day, listings })),
  };
}

/** Today on one clock. */
export const dayOnClock = async (zone: string): Promise<DayHere> => ({
  today: (await container()).clock.today(zone).toString(),
  zone,
});

/** Today at the listings for a page that has read nothing yet. Once per request. */
export const dayHere = cache(async (): Promise<DayHere> => {
  const [c, orgId] = await Promise.all([container(), currentOrgId()]);
  return dayOnClock(orgId ? await asSystem(c.db.db, orgId, (tx) => zoneOfMost(tx, orgId)) : "UTC");
});
