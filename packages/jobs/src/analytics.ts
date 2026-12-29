import {
  ALERT_DEFAULTS,
  alos,
  cancellationSpike,
  channelMix,
  kpis,
  lowOccupancy,
  reviewScoreDrop,
  shiftDate,
  slaBreaches,
  statementMismatch,
  syncDegraded,
  unackedBookings,
  zeroBookingChannel,
  type AlertCandidate,
  type Clock,
  type Crypto,
  type KpiSet,
  type LocalDate,
  type Mailer,
  type NearNight,
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleMessagingRepository,
  placesBehind,
  portfolioToday,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { watchBarredGuests } from "./barred-guests.js";
import { eachOrg, orgsWithPlaces } from "./each-org.js";
import { watchDoubleBookings } from "./double-bookings.js";
import { watchMoneyBack } from "./money-back.js";

export interface AnalyticsDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
}

const repoFor = (tx: Tx, orgId: string) => new DrizzleAnalyticsRepository(tx, orgId);

/** Rebuild facts and the daily aggregate for one org over a date range (both inclusive). */
export async function rollup(
  deps: AnalyticsDeps,
  orgId: string,
  from: string,
  to: string,
  run: (
    fn: (tx: Tx) => Promise<{ nights: number; bookings: number; days: number }>,
  ) => Promise<{ nights: number; bookings: number; days: number }> = (fn) =>
    asSystem(deps.db, orgId, fn),
): Promise<{ nights: number; bookings: number; days: number }> {
  return run((tx) => repoFor(tx, orgId).rebuild(from, to));
}

/** What the figures cover: the last 45 days are restated every night, 400 days ahead are drafted. */
const WINDOW = { pastDays: 45, futureDays: 400 };
/** Reports look back three years, so nothing older is worked out. */
const HISTORY_DAYS = 1_100;
/** An owner statement is held against the figures for a little more than a year. */
const STATEMENT_DAYS = 400;
/** Where a day begins first: a day that has begun there has begun, or is about to, at every place. */
const FIRST_CLOCK = "Pacific/Kiritimati";

/**
 * The figures of an organization brought up to date, for all its places or for some: the usual
 * window, and further back when a stay from before it came along with a new channel or was changed.
 */
export async function restate(
  deps: Pick<AnalyticsDeps, "db" | "clock">,
  orgId: string,
  opts: { propertyIds?: readonly string[]; window?: { pastDays: number; futureDays: number } } = {},
  run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T> = (fn) => asSystem(deps.db, orgId, fn),
): Promise<{ nights: number; bookings: number; days: number }> {
  const { pastDays, futureDays } = opts.window ?? WINDOW;
  return run(async (tx) => {
    const repo = repoFor(tx, orgId);
    const today = (await portfolioToday(tx, orgId, deps.clock)).toString();
    const usual = shiftDate(today, -pastDays);
    const since = shiftDate(today, -HISTORY_DAYS);
    const oldest = await repo.oldestToRestate(today, since, opts.propertyIds);
    const from = oldest !== null && oldest < usual ? oldest : usual;
    return repo.rebuild(from, shiftDate(today, futureDays), opts.propertyIds);
  });
}

/** The nightly run (spec 11 §11.5): the last 45 days restated, the next 400 drafted, for every org. */
export async function nightlyRollups(
  deps: AnalyticsDeps,
  orgId?: string,
  window: { pastDays: number; futureDays: number } = WINDOW,
): Promise<{ orgs: number; days: number }> {
  const build = (org: string) => restate(deps, org, { window });
  // one that was asked for says what went wrong to whoever asked
  if (orgId) return { orgs: 1, days: (await build(orgId)).days };
  const orgs = await orgsWithPlaces(deps.db);
  let days = 0;
  await eachOrg(deps.log, "rollups.nightly", orgs, async (org) => {
    days += (await build(org)).days;
  });
  return { orgs: orgs.length, days };
}

/**
 * Every quarter of an hour: the places where something happened since their figures were worked out,
 * so that a booking of this morning is in the report of this morning.
 */
export async function freshRollups(
  deps: AnalyticsDeps,
  orgId?: string,
): Promise<{ orgs: number; places: number }> {
  const day = deps.clock.today(FIRST_CLOCK).toString();
  const behind = new Map<string, string[]>();
  for (const p of await withoutTenant(deps.db, (tx) => placesBehind(tx, day, orgId)))
    behind.set(p.orgId, [...(behind.get(p.orgId) ?? []), p.propertyId]);
  const done = await eachOrg(deps.log, "rollups.fresh", [...behind.keys()], async (org) => {
    const propertyIds = behind.get(org) ?? [];
    await restate(deps, org, { propertyIds });
    return propertyIds.length;
  });
  return { orgs: done.length, places: done.reduce((n, k) => n + k, 0) };
}

/** The SnapshotSource the nightly on-the-books job has been waiting for since M0 (RLS scopes the org). */
export function snapshotSource(): {
  onTheBooks: (
    tx: Tx,
    propertyId: string,
    from: LocalDate,
    days: number,
  ) => Promise<
    Array<{
      stayDate: LocalDate;
      roomsAvailable: number;
      roomsSold: number;
      roomRevenueMinor: number;
      currency: string;
    }>
  >;
} {
  return {
    onTheBooks: (tx, propertyId, from, days) =>
      new DrizzleAnalyticsRepository(tx, "").onTheBooks(propertyId, from, days),
  };
}

export interface DashboardKpis {
  period: { from: string; to: string };
  current: KpiSet;
  /** The same number of days before it; null when the listings were not here for all of them. */
  previous: KpiSet | null;
  /** The currency of every amount here, and the others there are: they are never added. */
  currency: string;
  currencies: string[];
  freshness: string | null;
  channels: ReturnType<typeof channelMix>;
  leadTimeMedianDays: number | null;
  alos: number | null;
}

/**
 * KPIs for a range against the days before it and the channel mix, from the rollups (one set of
 * numbers for every screen). They are of one currency: the one asked for, else that of most
 * listings.
 */
export async function dashboardKpis(
  tx: Tx,
  orgId: string,
  f: {
    from: string;
    to: string;
    propertyIds?: string[] | null;
    currency?: string | null;
  },
): Promise<DashboardKpis> {
  const repo = repoFor(tx, orgId);
  const currencies = await repo.currencies({
    from: f.from,
    to: f.to,
    propertyIds: f.propertyIds ?? null,
  });
  const currency =
    currencies.find((c) => c === f.currency) ?? currencies[0] ?? (await homeCurrency(tx, orgId));
  const scope = { propertyIds: f.propertyIds ?? null, currency };
  const span = Math.round((Date.parse(f.to) - Date.parse(f.from)) / 86_400_000);
  const current = await repo.facts({ from: f.from, to: f.to, by: "month", ...scope });
  const previous = await repo.facts({
    from: shiftDate(f.from, -span),
    to: f.from,
    by: "month",
    ...scope,
  });
  const counts = await repo.bookingsCount({ from: f.from, to: f.to, ...scope });
  const [fresh] = await rawRows<{ at: string | null }>(
    tx,
    sql`select max(computed_at)::text as at from agg_daily_kpi where org_id = ${orgId}`,
  );
  return {
    period: { from: f.from, to: f.to },
    current: kpis(current),
    previous: previous.reduce((days, m) => days + m.days, 0) === span ? kpis(previous) : null,
    currency,
    currencies,
    freshness: fresh?.at ?? null,
    channels: channelMix(await repo.channels({ from: f.from, to: f.to, ...scope })),
    leadTimeMedianDays: await repo.medianLeadDays({ from: f.from, to: f.to, ...scope }),
    alos: alos(counts.nights, counts.bookings),
  };
}

/** Before the first listing: the currency the organization was made with. */
async function homeCurrency(tx: Tx, orgId: string): Promise<string> {
  const [org] = await rawRows<{ currency: string }>(
    tx,
    sql`select default_currency as currency from organization where id = ${orgId}`,
  );
  return org?.currency ?? "EUR";
}

/** Spec 11 §11.4: evaluate every rule for an org, raise once per condition, resolve what no longer holds. */
export async function computeAlerts(
  deps: AnalyticsDeps,
  orgId: string,
): Promise<{ raised: number; resolved: number }> {
  const nowIso = deps.clock.now().toString();
  return asSystem(deps.db, orgId, async (tx) => {
    const repo = repoFor(tx, orgId);
    const today = (await portfolioToday(tx, orgId, deps.clock)).toString();
    const candidates: AlertCandidate[] = [];
    const byProperty = new Map<
      string,
      { propertyTitle: string; rooms: number; nights: NearNight[] }
    >();
    for (const d of await repo.nearDates(today, ALERT_DEFAULTS.lowOccupancyNights)) {
      const e = byProperty.get(d.propertyId) ?? {
        propertyTitle: d.propertyTitle,
        rooms: d.rooms,
        nights: [],
      };
      e.nights.push(d);
      byProperty.set(d.propertyId, e);
    }
    for (const [propertyId, e] of byProperty) {
      const c = lowOccupancy({ propertyId, ...e });
      if (c) candidates.push(c);
    }
    for (const ch of await repo.channelSilence()) {
      const c = zeroBookingChannel({ ...ch, now: nowIso });
      if (c) candidates.push(c);
    }
    for (const r of await repo.cancellationRates(today)) {
      const c = cancellationSpike(r);
      if (c) candidates.push(c);
    }
    for (const h of await repo.syncHealthByProperty()) {
      const c = syncDegraded(h);
      if (c) candidates.push(c);
    }
    const un = unackedBookings({ orgId, ...(await repo.unacked()) });
    if (un) candidates.push(un);
    const msgs = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
    const sla = slaBreaches({ orgId, breaching: (await msgs.counts("", nowIso)).breaching });
    if (sla) candidates.push(sla);
    for (const r of await repo.reviewAverages(today)) {
      const c = reviewScoreDrop(r);
      if (c) candidates.push(c);
    }
    for (const r of await repo.statementReconciliation(shiftDate(today, -STATEMENT_DAYS))) {
      const c = statementMismatch(r);
      if (c) candidates.push(c);
    }
    let raised = await repo.raise(candidates, today);
    let resolved = 0;
    for (const type of [
      "low_occupancy",
      "zero_booking_channel",
      "cancellation_spike",
      "sync_degraded",
      "unacked_bookings",
      "sla_breaches",
      "review_score_drop",
      "statement_mismatch",
    ] as const)
      resolved += await repo.resolveStale(
        type,
        candidates.filter((c) => c.type === type).map((c) => c.key),
      );
    // raised when a listing is taken over; somebody has opened a later night since
    resolved += await repo.resolveStale("calendar_ended", await repo.calendarsStillEnded());
    // raised with the booking that causes them; here because nights pass without anybody changing them
    const doubles = await watchDoubleBookings(tx, orgId, deps.clock.now().epochMilliseconds, true);
    raised += doubles.raised;
    resolved += doubles.resolved;
    // raised when it happens; here because what a stay costs may change what its guest has to come
    const back = await watchMoneyBack(tx, orgId, deps.clock.now().epochMilliseconds);
    raised += back.raised;
    resolved += back.resolved;
    const unwanted = await watchBarredGuests(tx, orgId, deps);
    raised += unwanted.raised;
    resolved += unwanted.resolved;
    if (raised > 0) deps.log.info({ orgId, raised, resolved }, "alerts.computed");
    return { raised, resolved };
  });
}

export async function computeAlertsForAll(
  deps: AnalyticsDeps,
): Promise<{ raised: number; resolved: number }> {
  const out = { raised: 0, resolved: 0 };
  await eachOrg(deps.log, "alerts.compute", await orgsWithPlaces(deps.db), async (org) => {
    const r = await computeAlerts(deps, org);
    out.raised += r.raised;
    out.resolved += r.resolved;
  });
  return out;
}

/**
 * The statement-to-report reconciliation job (spec 11 §11.3): a mismatch becomes a critical alert, a
 * stay that `changed` after its statement went out a piece of news.
 */
export async function reconcileStatements(
  deps: AnalyticsDeps,
  orgId: string,
): Promise<{ checked: number; mismatches: number; changed: number }> {
  return asSystem(deps.db, orgId, async (tx) => {
    const repo = repoFor(tx, orgId);
    const today = (await portfolioToday(tx, orgId, deps.clock)).toString();
    const rows = await repo.statementReconciliation(shiftDate(today, -STATEMENT_DAYS));
    const differ = rows
      .map((r) => statementMismatch(r))
      .filter((c): c is AlertCandidate => c !== null);
    await repo.raise(differ, today);
    const mismatches = differ.filter((c) => c.severity === "critical").length;
    return { checked: rows.length, mismatches, changed: differ.length - mismatches };
  });
}
