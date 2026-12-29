import { doubleBooked, localTime, type AlertType } from "@pms/core";
import { DrizzleAnalyticsRepository, loadDoubleBookings, portfolioZone, type Tx } from "@pms/db";

const TYPES = ["double_booking", "booked_while_closed"] as const satisfies readonly AlertType[];

/**
 * Raises an alert for every double booking there is and closes those that are solved (spec 06
 * §6.2b). It runs with the change that causes or ends one, so nobody waits for the hourly alerts to
 * learn that two families are on the way to one house. `found` says a night came out short; without
 * it, and with no alert waiting to be closed, there is nothing to look for.
 */
export async function watchDoubleBookings(
  tx: Tx,
  orgId: string,
  nowMs: number,
  found: boolean,
): Promise<{ raised: number; resolved: number }> {
  const alerts = new DrizzleAnalyticsRepository(tx, orgId);
  if (!found && !(await alerts.hasLiveAlert(TYPES))) return { raised: 0, resolved: 0 };
  const live = (await loadDoubleBookings(tx, new Date(nowMs).toISOString())).map((d) => {
    const last = d.stays.at(-1)!;
    return doubleBooked({
      kind: d.kind,
      key: d.key,
      bookingId: last.bookingId,
      propertyId: last.propertyId,
      propertyTitle: last.propertyTitle,
      bookings: [...new Set(d.stays.map((s) => s.bookingId))],
      nights: d.nights,
    });
  });
  const { date: today } = localTime(nowMs, await portfolioZone(tx, orgId));
  const raised = await alerts.raise(live, today);
  let resolved = 0;
  for (const type of TYPES)
    resolved += await alerts.resolveStale(
      type,
      live.filter((a) => a.type === type).map((a) => a.key),
    );
  return { raised, resolved };
}
