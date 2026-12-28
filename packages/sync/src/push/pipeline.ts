import {
  ProviderError,
  ThrottleError,
  TransientError,
  ValidationError,
  type AvailabilityEntry,
  type BatchLimits,
  type CallMeta,
  type Clock,
  type ConnectivityProvider,
  type PushResult,
  type RestrictionEntry,
  type RestrictionValues,
  DEFAULT_BATCH_LIMITS,
} from "@pms/core";
import { buildAvailabilityBatch, buildRestrictionBatch } from "../batch/build.js";
import { expandDates } from "../batch/dates.js";
import { diffAri, stateFromCells, type AriState } from "../batch/apply.js";
import type { AriCellStore, CellOutcome, CellRef } from "@pms/core";
import { RetryLater, type CircuitBreaker, type RateLimiter } from "./ports.js";

export interface PushContext {
  orgId: string;
  propertyId: string;
  provider: ConnectivityProvider;
  store: AriCellStore;
  limiter: RateLimiter;
  breaker: CircuitBreaker;
  clock: Clock;
  meta: CallMeta;
  limits?: BatchLimits;
  /** 0..1: fraction of pushes followed by a read-back verification (spec 05 §5.4.6 #2). */
  verifySampleRate?: number;
  /**
   * The property-local date. Channex refuses past dates on /restrictions (docs: ari; on staging
   * it moves `date_from` to today with a warning), so cells before it are not pushed.
   */
  today?: string;
  /** Rate plan id → currency, for parsing read-back rates in the plan's exponent. */
  currencies?: Record<string, string>;
  /** Deterministic sampling source; defaults to Math.random. */
  random?: () => number;
  log?: { info(o: object, m: string): void; warn(o: object, m: string): void };
}

export interface PushSummary {
  batches: number;
  accepted: number;
  rejected: number;
  verified: boolean;
  driftCells: number;
  skipped?: "breaker_open" | "nothing_pending";
}

/**
 * Push every pending ARI cell of one property (spec 05 §5.4.1). Availability
 * goes first (money-losing lane), restrictions after. Throttling and outages
 * surface as RetryLater; validation failures mark cells `failed` with the reason
 * and never retry until edited (CX-4: local edits are already persisted as pending),
 * except a rejection for a property or plan the provider does not know yet, which retries.
 */
export async function pushProperty(ctx: PushContext): Promise<PushSummary> {
  const summary: PushSummary = {
    batches: 0,
    accepted: 0,
    rejected: 0,
    verified: false,
    driftCells: 0,
  };
  if (!ctx.breaker.allow(ctx.orgId)) {
    summary.skipped = "breaker_open";
    throw new RetryLater(30_000, "circuit breaker open");
  }
  const loaded = await ctx.store.loadPending(ctx.propertyId);
  const pending = ctx.today ? await dropPast(ctx, loaded, ctx.today) : loaded;
  if (pending.rate.length === 0 && pending.availability.length === 0) {
    summary.skipped = "nothing_pending";
    return summary;
  }
  const limits = ctx.limits ?? DEFAULT_BATCH_LIMITS;
  const versionOf = new Map<string, number>();
  const inFlight: Array<CellRef & { version: number }> = [];
  for (const c of pending.availability) {
    const ref: CellRef = { kind: "availability", roomTypeId: c.roomTypeId, date: c.date };
    versionOf.set(keyOf(ref), c.version);
    inFlight.push({ ...ref, version: c.version });
  }
  for (const c of pending.rate) {
    const ref: CellRef = { kind: "rate", ratePlanId: c.ratePlanId, date: c.date };
    versionOf.set(keyOf(ref), c.version);
    inFlight.push({ ...ref, version: c.version });
  }
  await ctx.store.markInFlight(ctx.propertyId, inFlight);

  const availabilityChunks = buildAvailabilityBatch(pending.availability, limits);
  const restrictionChunks = buildRestrictionBatch(pending.rate, limits);
  let dateFrom = "9999-12-31";
  let dateTo = "0000-01-01";
  for (const c of [...pending.rate, ...pending.availability]) {
    if (c.date < dateFrom) dateFrom = c.date;
    if (c.date > dateTo) dateTo = c.date;
  }

  for (const chunk of availabilityChunks) {
    await run(ctx, "availability", chunk, versionOf, summary, (entries, meta) =>
      ctx.provider.pushAvailability({ propertyId: ctx.propertyId, entries }, meta),
    );
  }
  for (const chunk of restrictionChunks) {
    await run(ctx, "restrictions", chunk, versionOf, summary, (entries, meta) =>
      ctx.provider.pushRatesAndRestrictions({ propertyId: ctx.propertyId, entries }, meta),
    );
  }

  const sample = ctx.verifySampleRate ?? 0.05;
  if (sample > 0 && (ctx.random ?? Math.random)() < sample) {
    summary.verified = true;
    summary.driftCells = await verify(ctx, dateFrom, dateTo);
  }
  return summary;
}

type Entry = AvailabilityEntry | RestrictionEntry;

export const PAST_DATE_REASON = "past date: the channel manager only takes today and later";

/** Cells before the property's today fail with a reason instead of going out (docs: ari, "Past dates are not allowed"). */
async function dropPast(
  ctx: PushContext,
  pending: Awaited<ReturnType<AriCellStore["loadPending"]>>,
  today: string,
): Promise<typeof pending> {
  const past: CellOutcome[] = [
    ...pending.rate
      .filter((c) => c.date < today)
      .map((c): CellOutcome => ({
        kind: "rate",
        ratePlanId: c.ratePlanId,
        date: c.date,
        version: c.version,
        status: "failed",
        reason: PAST_DATE_REASON,
      })),
    ...pending.availability
      .filter((c) => c.date < today)
      .map((c): CellOutcome => ({
        kind: "availability",
        roomTypeId: c.roomTypeId,
        date: c.date,
        version: c.version,
        status: "failed",
        reason: PAST_DATE_REASON,
      })),
  ];
  if (past.length === 0) return pending;
  await ctx.store.applyOutcomes(ctx.propertyId, past);
  ctx.log?.warn({ propertyId: ctx.propertyId, cells: past.length, today }, "ari.push.past_dates");
  return {
    rate: pending.rate.filter((c) => c.date >= today),
    availability: pending.availability.filter((c) => c.date >= today),
  };
}

const REFERENCE_RETRY_MS = 15_000;

/**
 * A rejection that names a missing property, rate plan or room type is a timing or mapping
 * problem, not a bad cell: Channex answers this way for a push that lands right after
 * provisioning created the objects. Such cells are retried; every other rejection is final.
 */
export function isReferenceMiss(reason: string): boolean {
  return /not found/i.test(reason) && /(property|rate.?plan|room.?type)/i.test(reason);
}

/**
 * Channex rate limits are per property and per endpoint (docs: Rate Limits: 10 restriction
 * and 10 availability requests a minute per property), so that is the bucket.
 */
export const limitKey = (ctx: PushContext, kind: "availability" | "restrictions"): string =>
  `${ctx.propertyId}:${kind}`;

async function run(
  ctx: PushContext,
  kind: "availability" | "restrictions",
  entries: Entry[],
  versionOf: Map<string, number>,
  summary: PushSummary,
  push: (entries: never, meta: CallMeta) => Promise<PushResult>,
): Promise<void> {
  await ctx.limiter.acquire(limitKey(ctx, kind));
  const meta = {
    ...ctx.meta,
    dedupeKey: `${ctx.meta.dedupeKey}:${kind}:${String(summary.batches)}`,
  };
  let result: PushResult;
  try {
    result = await push(entries as never, meta);
  } catch (e) {
    if (e instanceof ThrottleError) {
      ctx.limiter.reportThrottle(limitKey(ctx, kind), e.retryAfterMs);
      await revertToPending(ctx, entries, versionOf);
      throw new RetryLater(e.retryAfterMs ?? 1_000, "throttled");
    }
    if (e instanceof TransientError) {
      ctx.breaker.onFailure(ctx.orgId);
      await revertToPending(ctx, entries, versionOf);
      throw new RetryLater(5_000, e.message);
    }
    if (e instanceof ValidationError && isReferenceMiss(e.message)) {
      // the provider does not know the property or plan yet (a push racing provisioning): try again shortly
      ctx.breaker.onSuccess(ctx.orgId);
      await revertToPending(ctx, entries, versionOf);
      throw new RetryLater(REFERENCE_RETRY_MS, e.message);
    }
    if (e instanceof ValidationError) {
      // the whole batch was rejected: every cell fails with the reason (no retry until edited)
      await ctx.store.applyOutcomes(
        ctx.propertyId,
        cellsOf(entries, versionOf).map((c) => ({ ...c, status: "failed", reason: e.message })),
      );
      summary.batches += 1;
      summary.rejected += entries.length;
      ctx.breaker.onSuccess(ctx.orgId); // the provider answered; it is not down
      return;
    }
    if (e instanceof ProviderError && e.kind === "auth") {
      await revertToPending(ctx, entries, versionOf);
      throw e; // pause the org queue; a human must reconnect (spec 05 §5.10)
    }
    throw e;
  }
  ctx.breaker.onSuccess(ctx.orgId);
  ctx.limiter.reportSuccess(limitKey(ctx, kind));
  summary.batches += 1;
  summary.accepted += result.accepted;
  summary.rejected += result.rejected.length;
  const rejectedByIndex = new Map(result.rejected.map((r) => [r.index, r.reason]));
  const outcomes: CellOutcome[] = [];
  let referenceMiss: string | null = null;
  entries.forEach((entry, index) => {
    const reason = rejectedByIndex.get(index);
    // "Not found property/rate plan": the provider has not registered the references yet, so the
    // cells go back to pending for a retry instead of failing until someone edits them
    if (reason !== undefined && isReferenceMiss(reason)) referenceMiss = reason;
    for (const c of cellsOf([entry], versionOf))
      outcomes.push(
        reason === undefined
          ? { ...c, status: "synced" }
          : { ...c, status: "failed", reason: isReferenceMiss(reason) ? "retry" : reason },
      );
  });
  // FIFO: a later entry may cover a cell an earlier one already touched; the last outcome wins
  const last = new Map<string, CellOutcome>();
  for (const o of outcomes) last.set(keyOf(o), o);
  await ctx.store.applyOutcomes(ctx.propertyId, [...last.values()]);
  if (referenceMiss !== null) throw new RetryLater(REFERENCE_RETRY_MS, referenceMiss);
  ctx.log?.info(
    {
      propertyId: ctx.propertyId,
      kind,
      entries: entries.length,
      accepted: result.accepted,
      rejected: result.rejected.length,
    },
    "ari.push.batch",
  );
}

async function revertToPending(
  ctx: PushContext,
  entries: Entry[],
  versionOf: Map<string, number>,
): Promise<void> {
  await ctx.store.applyOutcomes(
    ctx.propertyId,
    cellsOf(entries, versionOf).map((c) => ({ ...c, status: "failed", reason: "retry" })),
  );
}

function cellsOf(
  entries: Entry[],
  versionOf: Map<string, number>,
): Array<CellRef & { version: number }> {
  const out: Array<CellRef & { version: number }> = [];
  for (const e of entries) {
    for (const date of expandDates(e.dateFrom, e.dateTo, e.days)) {
      const ref: CellRef =
        "roomTypeId" in e
          ? { kind: "availability", roomTypeId: e.roomTypeId, date }
          : { kind: "rate", ratePlanId: e.ratePlanId, date };
      const version = versionOf.get(keyOf(ref));
      if (version !== undefined) out.push({ ...ref, version });
    }
  }
  return out;
}

/**
 * Read back and compare (spec 05 §5.4.6): cells that differ become `conflicted`, and whoever asked
 * sees to it that they are sent again. Only what the channel had taken is compared, as it stood
 * before the read: a cell that is still on its way, or was refused, is no surprise.
 */
export async function verify(ctx: PushContext, dateFrom: string, dateTo: string): Promise<number> {
  await ctx.limiter.acquire(limitKey(ctx, "availability"));
  const wanted = await ctx.store.loadDesired(ctx.propertyId, dateFrom, dateTo);
  const desired = {
    rate: wanted.rate.filter((c) => c.state === "synced"),
    availability: wanted.availability.filter((c) => c.state === "synced"),
  };
  const snapshot = await ctx.provider.readAri(
    {
      propertyId: ctx.propertyId,
      dateFrom,
      dateTo,
      ...(ctx.currencies ? { currencies: ctx.currencies } : {}),
    },
    { ...ctx.meta, dedupeKey: `${ctx.meta.dedupeKey}:verify` },
  );
  const mirror: AriState = stateFromCells(
    snapshot.restrictions.map((r) => ({
      ratePlanId: r.ratePlanId,
      date: r.date,
      values: stripUndefined<RestrictionValues>({
        rate: r.rate,
        minStay: r.minStay,
        minStayArrival: r.minStayArrival,
        minStayThrough: r.minStayThrough,
        maxStay: r.maxStay,
        closedToArrival: r.closedToArrival,
        closedToDeparture: r.closedToDeparture,
        stopSell: r.stopSell,
      }),
    })),
    snapshot.availability,
  );
  const desiredState = stateFromCells(
    desired.rate.map((c) => ({ ...c, values: verifiable(c.values) })),
    desired.availability,
  );
  // per-occupancy `rates` cannot be read back (GET /restrictions has no such value, docs: ari):
  // a plan priced by occupancy is compared on everything else, and the read-back `rate` (which
  // occupancy it reports is undocumented) is left out of the comparison for such cells
  for (const [k, v] of desiredState.restrictions)
    if (v.rate === undefined) {
      const m = mirror.restrictions.get(k);
      if (m)
        mirror.restrictions.set(k, stripUndefined<RestrictionValues>({ ...m, rate: undefined }));
    }
  // only compare cells we own: the provider may hold dates we never wrote
  for (const k of [...mirror.restrictions.keys()])
    if (!desiredState.restrictions.has(k)) mirror.restrictions.delete(k);
  for (const k of [...mirror.availability.keys()])
    if (!desiredState.availability.has(k)) mirror.availability.delete(k);
  const d = diffAri(desiredState, mirror);
  const rates = new Set(d.restrictions);
  const rooms = new Set(d.availability);
  const conflicted: Array<CellRef & { version: number }> = [
    ...desired.rate
      .filter((c) => rates.has(`${c.ratePlanId}|${c.date}`))
      .map(({ ratePlanId, date, version }) => ({
        kind: "rate" as const,
        ratePlanId,
        date,
        version,
      })),
    ...desired.availability
      .filter((c) => rooms.has(`${c.roomTypeId}|${c.date}`))
      .map(({ roomTypeId, date, version }) => ({
        kind: "availability" as const,
        roomTypeId,
        date,
        version,
      })),
  ];
  if (conflicted.length > 0) {
    await ctx.store.markConflicted(ctx.propertyId, conflicted);
    ctx.log?.warn({ propertyId: ctx.propertyId, cells: conflicted.length }, "ari.drift.detected");
  }
  return conflicted.length;
}

/** The desired values a read-back can confirm: `rates` never comes back, so it is not compared. */
function verifiable(v: RestrictionValues): RestrictionValues {
  const { rates: _rates, ...rest } = v;
  return rest;
}

function stripUndefined<T extends object>(o: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

const keyOf = (c: CellRef): string =>
  c.kind === "rate" ? `rate|${c.ratePlanId}|${c.date}` : `availability|${c.roomTypeId}|${c.date}`;
