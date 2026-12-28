import { cache } from "react";
import type { LocalDate } from "@pms/core";
import {
  asSystem,
  listingToday as dayAt,
  listingZones,
  portfolioToday as dayOfMost,
  portfolioZone,
} from "@pms/db";
import { container } from "./container";
import { currentOrgId } from "./session";
import type { ActorCtx } from "./with-permission";

type Reading = Pick<ActorCtx, "tx" | "orgId">;

/**
 * Today where most of the account's listings are (spec 11 §11.5): the day of every page and every
 * file about all of them. In New York it is still Monday when a server has long turned to Tuesday.
 */
export const portfolioToday = async (ctx: Reading): Promise<LocalDate> =>
  dayOfMost(ctx.tx, ctx.orgId, (await container()).clock);

/**
 * Today at one listing: the day of whatever is about that listing alone. One that is not here yet
 * has no clock either, and most likely stands where the others do.
 */
export const listingToday = async (ctx: Reading, propertyId: string | null): Promise<LocalDate> =>
  propertyId === null ? portfolioToday(ctx) : dayAt(ctx.tx, propertyId, (await container()).clock);

/** A day together with the clock it was read from: a page that stays open can tell when it is over. */
export interface DayHere {
  today: string;
  zone: string;
}

/** The day a page goes by, and the listings where it is another one right now. */
export interface DayOfPage extends DayHere {
  elsewhere: Array<{ today: string; listings: number }>;
}

/** The day of a page about one listing, or about all of them: then most of them decide. */
export async function dayOfPage(ctx: Reading, propertyId: string | null): Promise<DayOfPage> {
  const { clock } = await container();
  const [here, ...others] = await listingZones(ctx.tx, ctx.orgId, propertyId);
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

/** Today at the listings for a page that has read nothing yet. Once per request. */
export const dayHere = cache(async (): Promise<DayHere> => {
  const [c, orgId] = await Promise.all([container(), currentOrgId()]);
  const zone = orgId ? await asSystem(c.db.db, orgId, (tx) => portfolioZone(tx, orgId)) : "UTC";
  return { today: c.clock.today(zone).toString(), zone };
});
