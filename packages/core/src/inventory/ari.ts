/**
 * The ARI cell model (spec 03 §3.3, spec 05 §5.4). Availability is a property
 * of the room type; rates and restrictions are a property of the rate plan.
 * Every cell is a desired/synced pair with a sync state.
 */
export const WEEKDAYS = ["mo", "tu", "we", "th", "fr", "sa", "su"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/**
 * Where a night's price or free rooms stand with the channels (spec 05 §5.4.5). `past`: the night
 * was over before it was sent, or while it was refused. Channels take today and later, so nothing
 * is sent for it any more, and it is no problem that waits for somebody.
 */
export type SyncState = "pending" | "in_flight" | "synced" | "failed" | "conflicted" | "past";

/** Restriction fields Channex accepts per rate plan and date (spec 05 §5.4). Rates are minor units. */
export interface RestrictionValues {
  rate?: number;
  /** occupancy → rate in minor units, for multi-occupancy plans. */
  rates?: Record<number, number>;
  minStay?: number;
  minStayArrival?: number;
  minStayThrough?: number;
  maxStay?: number;
  closedToArrival?: boolean;
  closedToDeparture?: boolean;
  stopSell?: boolean;
}

export const RESTRICTION_FIELDS = [
  "rate",
  "rates",
  "minStay",
  "minStayArrival",
  "minStayThrough",
  "maxStay",
  "closedToArrival",
  "closedToDeparture",
  "stopSell",
] as const satisfies readonly (keyof RestrictionValues)[];

export type RestrictionField = (typeof RESTRICTION_FIELDS)[number];

/** What a night says that restricts nothing: any length of stay, come and go on any day. */
export const NO_RESTRICTION = {
  minStay: 1,
  minStayArrival: 1,
  minStayThrough: 1,
  maxStay: 0,
  closedToArrival: false,
  closedToDeparture: false,
  stopSell: false,
} as const satisfies Omit<Required<RestrictionValues>, "rate" | "rates">;

/**
 * The values with every cleared field written out. A channel keeps what it is not told about, and
 * refuses the whole night when it is told "null" (docs: ari), so a maximum stay that was taken away
 * is said as "no maximum". A price has no such value: a cleared one is left out.
 */
export function stated(values: {
  [K in keyof RestrictionValues]?: RestrictionValues[K] | null;
}): RestrictionValues {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(values)) {
    const said = value ?? (field in NO_RESTRICTION ? NO_RESTRICTION[field as NoRestriction] : null);
    if (said !== null) out[field] = said;
  }
  return out;
}
type NoRestriction = keyof typeof NO_RESTRICTION;

/**
 * The fields in which the channel's copy of a night differs from what we send for it (spec 05
 * §5.4.6). Only what we hold is compared. We send one minimum stay as both of the channel's
 * (arrival and through), and prices per number of guests never come back, so such a night is
 * compared on everything else. Asked for a whole night, a channel that leaves a field out restricts
 * nothing there; a notice of changes leaves out what stayed as it was.
 */
export function disagreement(
  ours: RestrictionValues,
  theirs: RestrictionValues,
  leftOut: "no_restriction" | "no_change" = "no_restriction",
): RestrictionField[] {
  const out: RestrictionField[] = [];
  const compare = (field: RestrictionField, sent: unknown, kept: unknown, nothing: unknown) => {
    if (sent === undefined) return;
    if (sent !== (kept ?? (leftOut === "no_change" ? sent : nothing))) out.push(field);
  };
  if (!ours.rates) compare("rate", ours.rate, theirs.rate, undefined);
  for (const field of ["minStayArrival", "minStayThrough"] as const)
    compare(field, ours[field] ?? ours.minStay, theirs[field] ?? theirs.minStay, 1);
  for (const field of ["maxStay", "closedToArrival", "closedToDeparture", "stopSell"] as const)
    compare(field, ours[field], theirs[field], NO_RESTRICTION[field]);
  return out;
}

export interface RateCell {
  ratePlanId: string;
  /** ISO date, property-local. */
  date: string;
  values: RestrictionValues;
  /**
   * Whose price this is, where that is not whoever writes it: a night that is put back belongs again
   * to what had priced it (one of `AUTOMATED_RATE_SOURCES`), and does not count as priced by hand.
   */
  source?: string;
}

export interface AvailabilityCell {
  roomTypeId: string;
  date: string;
  availability: number;
}

/** Wire entries, one per Channex `values[]` element. Dates are inclusive. */
export interface RestrictionEntry extends RestrictionValues {
  ratePlanId: string;
  dateFrom: string;
  dateTo: string;
  days?: Weekday[];
}

export interface AvailabilityEntry {
  roomTypeId: string;
  dateFrom: string;
  dateTo: string;
  days?: Weekday[];
  availability: number;
}

export interface BatchLimits {
  /** Maximum entries per request. */
  maxEntries: number;
}

export const DEFAULT_BATCH_LIMITS: BatchLimits = { maxEntries: 500 };

/**
 * Derived availability (spec 05 §5.4.2). Staff never type availability for a
 * date with bookings; it is computed. Negative results are clamped to zero and
 * reported so the caller can raise an overbooking alert.
 */
export function computeAvailable(input: {
  countOfRooms: number;
  booked: number;
  outOfOrder: number;
  blocks: number;
  keepBack: number;
}): { available: number; overbookedBy: number } {
  const raw = input.countOfRooms - input.booked - input.outOfOrder - input.blocks - input.keepBack;
  return raw < 0 ? { available: 0, overbookedBy: -raw } : { available: raw, overbookedBy: 0 };
}

/** Per-cell sync state machine (spec 05 §5.4.5). Returns null for an illegal transition. */
export function nextSyncState(
  current: SyncState,
  event: "edit" | "push" | "ok" | "fail" | "retry" | "drift" | "night_over",
): SyncState | null {
  switch (event) {
    case "edit":
      return "pending";
    case "push":
      return current === "pending" || current === "failed" || current === "conflicted"
        ? "in_flight"
        : null;
    case "ok":
      return current === "in_flight" ? "synced" : null;
    case "fail":
      return current === "in_flight" ? "failed" : null;
    case "retry":
      return current === "failed" ? "in_flight" : null;
    case "drift":
      return "conflicted";
    case "night_over":
      return current === "synced" ? null : "past";
  }
}
