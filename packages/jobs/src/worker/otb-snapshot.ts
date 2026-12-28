import { LocalDate, type Clock } from "@pms/core";
import { asSystem, rawRows, rowsOf, schema, sql, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { oneByOne } from "../each-org.js";

/**
 * Nightly on-the-books snapshot (spec 11 §11.5, Q14). Runs hourly; each
 * property is snapshotted once per property-local day, after 02:00 local.
 * Pace and pickup are computed from these rows later (M6); they cannot be
 * backfilled, which is why the job exists before there are bookings.
 */
export interface SnapshotSource {
  /** rooms available and sold per stay date for the horizon; empty until inventory (M2) and bookings (M3) exist. */
  onTheBooks(
    tx: Parameters<Parameters<typeof asSystem>[2]>[0],
    propertyId: string,
    from: LocalDate,
    days: number,
  ): Promise<
    Array<{
      stayDate: LocalDate;
      roomsAvailable: number;
      roomsSold: number;
      roomRevenueMinor: number;
      currency: string;
    }>
  >;
}

export const HORIZON_DAYS = 365;

export async function runOtbSnapshots(
  db: Db,
  clock: Clock,
  source: SnapshotSource,
  log: Pick<Logger, "info" | "error">,
): Promise<number> {
  const props = await rawRows<{ id: string; org_id: string; timezone: string; currency: string }>(
    db,
    sql`select id, org_id, timezone, currency from property where state <> 'archived' and archived_at is null`,
  );
  const snapshot = async (p: (typeof props)[number]): Promise<number> => {
    const local = clock.now().toZonedDateTimeISO(p.timezone);
    if (local.hour < 2) return 0;
    const today = LocalDate.of(local.year, local.month, local.day);
    const n = await asSystem(db, p.org_id, async (tx) => {
      const existing = rowsOf(
        await tx.execute(
          sql`select 1 from otb_snapshot where property_id = ${p.id} and snapshot_date = ${today.toString()} limit 1`,
        ),
      );
      if (existing.length > 0) return 0;
      const rows = await source.onTheBooks(tx, p.id, today, HORIZON_DAYS);
      if (rows.length === 0) return 0;
      await tx
        .insert(schema.otbSnapshot)
        .values(
          rows.map((r) => ({
            orgId: p.org_id,
            propertyId: p.id,
            stayDate: r.stayDate.toString(),
            snapshotDate: today.toString(),
            roomsAvailable: r.roomsAvailable,
            roomsSold: r.roomsSold,
            roomRevenueMinor: r.roomRevenueMinor,
            currency: r.currency,
          })),
        )
        .onConflictDoNothing();
      return rows.length;
    });
    if (n > 0)
      log.info({ propertyId: p.id, rows: n, snapshotDate: today.toString() }, "otb.snapshot");
    return n;
  };
  // a day that is missed can't be made up for, so one listing in disorder costs no other its own
  const written = await oneByOne(props, snapshot, (p, err) => {
    log.error({ orgId: p.org_id, propertyId: p.id, err }, "otb.snapshot.failed");
  });
  return written.reduce((n, k) => n + k, 0);
}

/** Until M2/M3 land, the source is inventory-less: zero rows, so nothing is written but the job runs. */
export const emptySnapshotSource: SnapshotSource = { onTheBooks: async () => [] };
