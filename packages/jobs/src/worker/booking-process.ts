import type {
  Clock,
  ConnectivityProvider,
  Crypto,
  IngestAlerts,
  IngestDeps,
  UnreadableRevision,
} from "@pms/core";
import { ackSweep, ingestProperty, takeInMissing } from "@pms/core";
import { BookingRepositoryPerCall, rawRows, sql, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { watchNotTaken, watchTakenElsewhere, type Listing } from "../missing-bookings.js";

export interface BookingDeps {
  db: Db;
  provider: ConnectivityProvider;
  crypto: Crypto;
  clock: Clock;
  log: Logger;
  alerts?: IngestAlerts;
}

export interface BookingProcessJob {
  orgId: string;
  propertyId: string;
  /** `compare` looks for what the feed does not have as well (BK-11). */
  reason: "webhook" | "poll" | "manual" | "compare";
}

const intake = (deps: BookingDeps, orgId: string): IngestDeps => ({
  provider: deps.provider,
  repo: new BookingRepositoryPerCall(deps.db, orgId, deps.crypto),
  clock: deps.clock,
  orgId,
  log: deps.log,
  ...(deps.alerts ? { alerts: deps.alerts } : {}),
});

/** booking.process: pull the feed for one property and run the ack loop (spec 05 §5.6). */
export async function processBookings(
  deps: BookingDeps,
  data: BookingProcessJob,
  jobId: string,
): Promise<void> {
  if (data.reason === "compare") return compareBookings(deps, data, jobId);
  const { failed, ...summary } = await ingestProperty(intake(deps, data.orgId), data.propertyId, {
    dedupeKey: `booking.process:${jobId}`,
    requestId: `job:${jobId}`,
  });
  // an empty feed has nothing to tell; an alert about a reservation somebody else took meanwhile
  // is closed by the comparison, which runs every hour as long as there is one
  if (summary.seen + failed.length > 0) await sayNotTaken(deps, data, failed);
  deps.log.info(
    { ...at(data), reason: data.reason, ...summary, failed: failed.length },
    "booking.process.done",
  );
}

/** The feed, and after it the bookings themselves (spec 05 BK-11). */
async function compareBookings(
  deps: BookingDeps,
  data: BookingProcessJob,
  jobId: string,
): Promise<void> {
  const [p] = await rawRows<{ timezone: string }>(
    deps.db,
    sql`select timezone from property where id = ${data.propertyId}`,
  );
  if (!p) return;
  const r = await takeInMissing(
    intake(deps, data.orgId),
    data.propertyId,
    deps.clock.today(p.timezone).toString(),
    { dedupeKey: `booking.compare:${jobId}`, requestId: `job:${jobId}` },
  );
  const failed = [...r.feed.failed, ...r.failed];
  await sayNotTaken(deps, data, failed);
  await watchTakenElsewhere(deps.db, deps.clock, at(data), r.found.length);
  const done = { compared: r.compared, found: r.found.length, failed: failed.length };
  if (r.found.length > 0) deps.log.warn({ ...at(data), ...done }, "booking.compare.found");
  else deps.log.info({ ...at(data), ...done }, "booking.compare.done");
}

const at = ({ orgId, propertyId }: Listing): Listing => ({ orgId, propertyId });

/** A reservation we cannot take in is tried again every minute, and until then a person has to know. */
async function sayNotTaken(
  deps: BookingDeps,
  data: BookingProcessJob,
  failed: readonly UnreadableRevision[],
): Promise<void> {
  for (const { revisionId, reason } of failed)
    deps.log.error({ ...at(data), revisionId, err: reason }, "booking.not_taken");
  await watchNotTaken(deps.db, deps.clock, at(data), failed);
}

/** booking.ack_sweep: every minute, every org (BK-3). */
export async function processAckSweep(deps: BookingDeps, jobId: string): Promise<void> {
  const orgs = await rawRows<{ id: string }>(
    deps.db,
    sql`select id from organization where state <> 'offboarding'`,
  );
  for (const o of orgs) {
    const r = await ackSweep(intake(deps, o.id), {
      dedupeKey: `ack.sweep:${jobId}:${o.id}`,
      requestId: `job:${jobId}`,
    });
    if (r.reacked || r.alerted || r.failed)
      deps.log.warn({ orgId: o.id, ...r }, "booking.ack_sweep");
  }
}

/** Polling reconciler (HOOK-6): bookings every minute regardless of webhooks. */
export async function livePropertyIds(
  db: Db,
): Promise<Array<{ orgId: string; propertyId: string }>> {
  const rows = await rawRows<{ org_id: string; id: string }>(
    db,
    // a sample portfolio has no channel to poll or compare with (spec 12 §12.3b)
    sql`select p.org_id, p.id from property p join organization o on o.id = p.org_id
        where p.state in ('syncing','live') and p.archived_at is null
          and not coalesce((o.settings->>'sample')::boolean, false)`,
  );
  return rows.map((r) => ({ orgId: r.org_id, propertyId: r.id }));
}
