import {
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
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleMessagingRepository,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { watchBarredGuests } from "./barred-guests.js";
import { watchChannelReports } from "./channel-reports.js";
import { watchDoubleBookings } from "./double-bookings.js";

export interface AnalyticsDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
  /** Where the console is, for the links in what goes out by mail. */
  appUrl?: string;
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

interface Window {
  pastDays: number;
  futureDays: number;
}
/** What a change usually reaches: last month's stays, and every night that is on sale. */
const USUAL: Window = { pastDays: 45, futureDays: 400 };
/** What reports compare with, the year before included: whatever changed since is put right once a month. */
const EVERYTHING: Window = { pastDays: 400, futureDays: 400 };

/**
 * The nightly run (spec 11 §11.5) for every org: the last 45 days restated, on the 1st of a month the
 * last 400, and the next 400 drafted. One portfolio that fails does not keep the others from theirs.
 */
export async function nightlyRollups(
  deps: AnalyticsDeps,
  orgId?: string,
  asked?: Window,
): Promise<{ orgs: number; days: number }> {
  const orgs = orgId
    ? [orgId]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ id: string }>(
            tx,
            sql`select distinct org_id as id from property where archived_at is null`,
          ),
        )
      ).map((r) => r.id);
  const today = deps.clock.today("UTC");
  const window = asked ?? (today.day === 1 ? EVERYTHING : USUAL);
  const from = today.minusDays(window.pastDays).toString();
  const to = today.plusDays(window.futureDays).toString();
  let days = 0;
  for (const org of orgs)
    try {
      days += (await rollup(deps, org, from, to)).days;
    } catch (err) {
      if (orgId) throw err;
      deps.log.error({ orgId: org, err }, "rollups.failed");
    }
  return { orgs: orgs.length, days };
}

/**
 * The hourly restatement: the same rebuild, only for organizations with a booking that changed
 * in the last `minutes`. A manager who opens Reports in the afternoon sees this morning's
 * bookings in it, and an account created today has numbers before its first night.
 */
export async function changedRollups(
  deps: AnalyticsDeps,
  minutes: number,
): Promise<{ orgs: number; days: number }> {
  const since = deps.clock.now().subtract({ minutes }).toString();
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from booking where updated_at >= ${since}`,
    ),
  );
  let days = 0;
  for (const o of orgs) days += (await nightlyRollups(deps, o.id, USUAL)).days;
  return { orgs: orgs.length, days };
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
  const currencies = await repo.currencies(f.propertyIds ?? null);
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
  const today = deps.clock.today("UTC").toString();
  const nowIso = deps.clock.now().toString();
  return asSystem(deps.db, orgId, async (tx) => {
    const repo = repoFor(tx, orgId);
    const candidates: AlertCandidate[] = [];
    const byProperty = new Map<
      string,
      {
        propertyTitle: string;
        nights: Array<{ date: string; occupancyBps: number | null; daysOut: number }>;
      }
    >();
    for (const d of await repo.nearDates(today, 8)) {
      const e = byProperty.get(d.propertyId) ?? { propertyTitle: d.propertyTitle, nights: [] };
      e.nights.push({ date: d.date, occupancyBps: d.occupancyBps, daysOut: d.daysOut });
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
    for (const r of await repo.statementReconciliation()) {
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
    // raised with the booking that causes them; here because nights pass without anybody changing them
    const doubles = await watchDoubleBookings(tx, orgId, deps.clock.now().epochMilliseconds, true);
    raised += doubles.raised;
    resolved += doubles.resolved;
    const reports = await watchChannelReports(tx, orgId, deps.clock);
    raised += reports.raised;
    resolved += reports.resolved;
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
  const orgs = (
    await withoutTenant(deps.db, (tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select distinct org_id as id from property where archived_at is null`,
      ),
    )
  ).map((r) => r.id);
  const out = { raised: 0, resolved: 0 };
  for (const org of orgs) {
    const r = await computeAlerts(deps, org);
    out.raised += r.raised;
    out.resolved += r.resolved;
  }
  return out;
}

/** The statement-to-report reconciliation job (spec 11 §11.3): mismatches become critical alerts. */
export async function reconcileStatements(
  deps: AnalyticsDeps,
  orgId: string,
): Promise<{ checked: number; mismatches: number }> {
  const today = deps.clock.today("UTC").toString();
  return asSystem(deps.db, orgId, async (tx) => {
    const repo = repoFor(tx, orgId);
    const rows = await repo.statementReconciliation();
    const bad = rows
      .map((r) => statementMismatch(r))
      .filter((c): c is AlertCandidate => c !== null);
    await repo.raise(bad, today);
    return { checked: rows.length, mismatches: bad.length };
  });
}
