import { portfolioZone } from "@pms/db";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/** "Today" is a property-local date (spec 08): the portfolio takes its oldest property's zone. */
export async function portfolioDay(ctx: ActorCtx): Promise<{ today: string; timezone: string }> {
  const timezone = await portfolioZone(ctx.tx);
  return { today: (await container()).clock.today(timezone).toString(), timezone };
}

export const portfolioToday = async (ctx: ActorCtx): Promise<string> =>
  (await portfolioDay(ctx)).today;
