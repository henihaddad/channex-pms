import type { AvailabilityCell, RateCell, SyncState } from "./ari.js";

export type CellRef =
  | { kind: "rate"; ratePlanId: string; date: string }
  | { kind: "availability"; roomTypeId: string; date: string };

export type CellOutcome = CellRef & { version: number } & (
    { status: "synced" } | { status: "failed"; reason: string }
  );

export interface PendingAri {
  rate: Array<RateCell & { version: number }>;
  availability: Array<AvailabilityCell & { version: number }>;
}

/** The ARI cell store the push pipeline drives (spec 05 §5.4.5). Implemented over Drizzle and in memory. */
export interface AriCellStore {
  /**
   * Settles what still waits for nights before `today`, or was refused for them, as `past`
   * (docs: ari, past dates are not allowed). Says how many cells that were.
   */
  settlePast(propertyId: string, today: string): Promise<number>;
  loadPending(propertyId: string): Promise<PendingAri>;
  markInFlight(propertyId: string, cells: Array<CellRef & { version: number }>): Promise<void>;
  /** Applies outcomes only where the cell's version is unchanged; cells edited mid-flight stay pending. */
  applyOutcomes(propertyId: string, outcomes: CellOutcome[]): Promise<void>;
  /** Only cells the channel had taken and nobody has changed since they were loaded. */
  markConflicted(propertyId: string, cells: Array<CellRef & { version: number }>): Promise<void>;
  loadDesired(propertyId: string, dateFrom: string, dateTo: string): Promise<DesiredAri>;
}

/** What we want the channel to show, and whether it has taken it (`synced`) or not yet. */
export interface DesiredAri {
  rate: Array<RateCell & { version: number; state: SyncState }>;
  availability: Array<AvailabilityCell & { version: number; state: SyncState }>;
}

export const cellKey = (c: CellRef): string =>
  c.kind === "rate" ? `rate|${c.ratePlanId}|${c.date}` : `availability|${c.roomTypeId}|${c.date}`;
