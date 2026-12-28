import { byText, disagreement, type AriSnapshot } from "@pms/core";
import { parseReportedAri } from "@pms/connectivity";
import { DrizzleAriStore, rawRows, readInboundWebhook, sql, type Tx } from "@pms/db";

/**
 * Whether an `ari` webhook reports something we did not send (spec 05 §5.4.6): a price changed in
 * the provider's own screen, another program that is still connected. Every push of our own comes
 * back as such a webhook as well, and those only repeat us. What went out after the notice was
 * written, or still waits to go, is newer than what it says. A notice nobody can read counts as a
 * change: then the calendar is compared rather than trusted.
 */
export async function changedElsewhere(
  tx: Tx,
  p: { webhookId: string; propertyId: string; receivedAt: string },
): Promise<boolean> {
  const stored = await readInboundWebhook(tx, p.webhookId);
  const plans = await rawRows<{ id: string; remote: string; currency: string }>(
    tx,
    sql`select id, coalesce(channex_rate_plan_id, id::text) as remote, currency from rate_plan
      where property_id = ${p.propertyId} and archived_at is null`,
  );
  const rooms = await rawRows<{ id: string; remote: string }>(
    tx,
    sql`select id, coalesce(channex_room_type_id, id::text) as remote from room_type
      where property_id = ${p.propertyId} and archived_at is null`,
  );
  const reported = parseReportedAri(
    stored?.payload.payload,
    Object.fromEntries(plans.map((plan) => [plan.remote, plan.currency])),
  );
  if (!reported) return true;
  const written = Date.parse(String(stored?.payload.timestamp));
  return differsFrom(new DrizzleAriStore(tx), p.propertyId, {
    restrictions: inOurWords(reported.restrictions, "ratePlanId", plans),
    availability: inOurWords(reported.availability, "roomTypeId", rooms),
    at: Number.isNaN(written) ? p.receivedAt : new Date(written).toISOString(),
  });
}

/** What is said about our own plans and rooms, under our ids; the rest is none of our business. */
function inOurWords<K extends "ratePlanId" | "roomTypeId", T extends Record<K, string>>(
  reported: readonly T[],
  key: K,
  ours: ReadonlyArray<{ id: string; remote: string }>,
): T[] {
  const local = new Map(ours.map((o) => [o.remote, o.id]));
  return reported.flatMap((r) => {
    const id = local.get(r[key]);
    return id ? [{ ...r, [key]: id }] : [];
  });
}

async function differsFrom(
  store: DrizzleAriStore,
  propertyId: string,
  reported: AriSnapshot & { at: string },
): Promise<boolean> {
  const dates = [...reported.restrictions, ...reported.availability]
    .map((r) => r.date)
    .sort(byText);
  const [first, last] = [dates[0], dates.at(-1)];
  if (!first || !last) return false;
  const taken = await store.loadTaken(propertyId, first, last, reported.at);
  const nights = new Map(taken.rate.map((c) => [`${c.ratePlanId}|${c.date}`, c.values]));
  const counts = new Map(
    taken.availability.map((c) => [`${c.roomTypeId}|${c.date}`, c.availability]),
  );
  return (
    reported.restrictions.some((r) => {
      const ours = nights.get(`${r.ratePlanId}|${r.date}`);
      return ours !== undefined && disagreement(ours, r, "no_change").length > 0;
    }) ||
    reported.availability.some((r) => {
      const ours = counts.get(`${r.roomTypeId}|${r.date}`);
      return ours !== undefined && ours !== r.availability;
    })
  );
}
