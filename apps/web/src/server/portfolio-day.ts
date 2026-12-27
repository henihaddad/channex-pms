import { rawRows, sql } from "@pms/db";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/** "Today" is a property-local date (spec 08): the portfolio takes its oldest property's zone. */
export async function portfolioDay(ctx: ActorCtx): Promise<{ today: string; timezone: string }> {
  const [row] = await rawRows<{ timezone: string }>(
    ctx.tx,
    sql`select timezone from property where archived_at is null order by created_at limit 1`,
  );
  const timezone = row?.timezone ?? "UTC";
  return { today: (await container()).clock.today(timezone).toString(), timezone };
}

export const portfolioToday = async (ctx: ActorCtx): Promise<string> =>
  (await portfolioDay(ctx)).today;
