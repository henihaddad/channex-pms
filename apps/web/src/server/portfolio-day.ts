import { rawRows, sql } from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";

/** The portfolio's own clock: the time zone of its oldest property. */
export async function portfolioZone(ctx: Pick<ActorCtx, "tx">): Promise<string> {
  const [tz] = await rawRows<{ timezone: string }>(
    ctx.tx,
    sql`select timezone from property where archived_at is null order by created_at limit 1`,
  );
  return tz?.timezone ?? "UTC";
}

/** "Today" is a property-local date (spec 08), so for a portfolio it is the date in its zone. */
export async function portfolioToday(ctx: Pick<ActorCtx, "tx">): Promise<string> {
  const zone = await portfolioZone(ctx);
  return (await container()).clock.today(zone).toString();
}
