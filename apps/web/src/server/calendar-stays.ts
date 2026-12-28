import { DrizzleStayQuoteRepository, loadStays, type GridBlock, type GridStay } from "@pms/db";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

export interface CalendarStays {
  stays: GridStay[];
  blocks: GridBlock[];
}

/**
 * The bookings, blocks and nights kept for quotes behind the calendar's bars (spec 06 CAL-2a).
 * Whoever may see bookings only as numbers (`aggregate`, spec 02 §2.4) learns that a night is
 * taken: not by whom, from which channel, or which reservation it is.
 */
export async function calendarStays(
  ctx: ActorCtx,
  q: { from: string; to: string; propertyIds: readonly string[] },
): Promise<CalendarStays> {
  const shown = await loadStays(ctx.tx, {
    dateFrom: q.from,
    dateTo: q.to,
    propertyIds: q.propertyIds,
  });
  const c = await container();
  const kept = (
    await new DrizzleStayQuoteRepository(ctx.tx, ctx.orgId, c.crypto).nightsKept({
      ...q,
      nowIso: c.clock.now().toString(),
    })
  ).map((k) => ({ ...k, reason: "quote" }));
  if (!ctx.rowFilter) return { ...shown, blocks: [...shown.blocks, ...kept] };
  const only = ({ propertyId, roomTypeId, from, to, reason }: GridBlock): GridBlock => ({
    propertyId,
    roomTypeId,
    from,
    to,
    reason,
  });
  const taken = shown.stays.flatMap(({ roomTypeId, ...s }) =>
    roomTypeId === null ? [] : [only({ ...s, roomTypeId, reason: "booked" })],
  );
  return { stays: [], blocks: [...taken, ...shown.blocks.map(only), ...kept.map(only)] };
}
