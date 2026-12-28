import {
  ALERT_DEFAULTS,
  byCharacter,
  cancellationSpike,
  channelMix,
  csvCell,
  DAY_BEGINS_AT,
  dayIn,
  kpis,
  lowOccupancy,
  median,
  Money,
  pace,
  pickup,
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
  type DailyFact,
  type KpiSet,
  type LocalDate,
  type Mailer,
  type NearNight,
} from "@pms/core";
import {
  asSystem,
  dayThere,
  DrizzleAnalyticsRepository,
  DrizzleMessagingRepository,
  listingsBehind,
  onDaysThere,
  portfolioToday,
  portfolioZone,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { eachOrg, oneByOne, orgsWithListings } from "./each-org.js";
import { pdfDataUri, textPdf } from "./statement-pdf.js";

export interface AnalyticsDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
}

const repoFor = (tx: Tx, orgId: string) => new DrizzleAnalyticsRepository(tx, orgId);
const money = (minor: number | null, currency: string): string =>
  minor === null ? "" : `${Money.of(minor, currency).toDecimalString()} ${currency}`;
const pct = (bps: number | null): string => (bps === null ? "" : `${(bps / 100).toFixed(1)}%`);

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
/** Statements of the last year or so are held against the figures. */
const STATEMENT_DAYS = 400;

/**
 * The figures of an organization brought up to date, for all its listings or for some: the usual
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
    const today = (await portfolioToday(tx, orgId, deps.clock)).toString();
    const repo = repoFor(tx, orgId);
    const usual = shiftDate(today, -pastDays);
    const oldest = await repo.oldestToRestate(
      today,
      shiftDate(today, -HISTORY_DAYS),
      opts.propertyIds,
    );
    return repo.rebuild(
      oldest !== null && oldest < usual ? oldest : usual,
      shiftDate(today, futureDays),
      opts.propertyIds,
    );
  });
}

/** The nightly run (spec 11 §11.5): the last 45 days restated, the next 400 drafted, for every org. */
export async function nightlyRollups(
  deps: AnalyticsDeps,
  orgId?: string,
  window: { pastDays: number; futureDays: number } = WINDOW,
): Promise<{ orgs: number; days: number }> {
  const orgs = orgId ? [orgId] : await orgsWithListings(deps.db);
  const done = await eachOrg(deps.log, "rollups.nightly", orgs, (org) =>
    restate(deps, org, { window }),
  );
  return { orgs: done.length, days: done.reduce((n, r) => n + r.days, 0) };
}

/**
 * Every quarter of an hour: the listings where something happened since their figures were worked
 * out, so that a booking of this morning is in the report of this morning.
 */
export async function freshRollups(
  deps: AnalyticsDeps,
  orgId?: string,
): Promise<{ orgs: number; listings: number }> {
  // the most forward clock there is: every listing has figures for the day that begins there
  const day = deps.clock.today(DAY_BEGINS_AT).toString();
  const behind = new Map<string, string[]>();
  for (const l of await withoutTenant(deps.db, (tx) => listingsBehind(tx, day, orgId)))
    behind.set(l.orgId, [...(behind.get(l.orgId) ?? []), l.propertyId]);
  const done = await eachOrg(deps.log, "rollups.fresh", [...behind.keys()], async (org) => {
    const propertyIds = behind.get(org) ?? [];
    await restate(deps, org, { propertyIds });
    return propertyIds.length;
  });
  return { orgs: done.length, listings: done.reduce((n, k) => n + k, 0) };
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
  previous: KpiSet;
  currency: string;
  freshness: string | null;
  channels: ReturnType<typeof channelMix>;
  leadTimeMedianDays: number | null;
  alos: number | null;
  pickup7: { nights: number; revenueMinor: number; baselineDate: string | null };
  pace: ReturnType<typeof pace>;
  snapshotMonths: number;
}

/** KPIs for a range with "compare to previous period", channel mix, pickup and pace, from the rollups (one set of numbers for every screen). */
export async function dashboardKpis(
  tx: Tx,
  orgId: string,
  f: { from: string; to: string; propertyIds?: string[] | null; today: string },
): Promise<DashboardKpis> {
  const repo = repoFor(tx, orgId);
  const span = Math.round((Date.parse(f.to) - Date.parse(f.from)) / 86_400_000);
  const current = await repo.daily({ from: f.from, to: f.to, propertyIds: f.propertyIds ?? null });
  const previous = await repo.daily({
    from: shiftDate(f.from, -span),
    to: f.from,
    propertyIds: f.propertyIds ?? null,
  });
  const leads = await repo.leadTimes(f.from, f.to);
  const counts = await repo.bookingsCount(f.from, f.to, f.propertyIds ?? null);
  const snaps = await repo.snapshots({
    propertyIds: f.propertyIds ?? null,
    stayFrom: f.from,
    stayTo: f.to,
    snapshotFrom: shiftDate(f.today, -400),
    snapshotTo: f.today,
  });
  const [fresh] = await rawRows<{ at: string | null }>(
    tx,
    sql`select max(computed_at)::text as at from agg_daily_kpi where org_id = ${orgId}`,
  );
  return {
    period: { from: f.from, to: f.to },
    current: kpis(current),
    previous: kpis(previous),
    currency: current[0]?.currency ?? "EUR",
    freshness: fresh?.at ?? null,
    channels: channelMix(await repo.channels(f.from, f.to, f.propertyIds ?? null)),
    leadTimeMedianDays: median(leads.map((l) => l.leadDays)),
    alos: counts.bookings > 0 ? Math.round((counts.nights * 10) / counts.bookings) / 10 : null,
    pickup7: pickup(snaps, { from: f.from, to: f.to }, f.today, 7),
    pace: pace(snaps, { from: f.from, to: f.to }, f.today),
    snapshotMonths: await repo.snapshotMonths(),
  };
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
    const near = new Map<string, Parameters<typeof lowOccupancy>[0] & { nights: NearNight[] }>();
    for (const { propertyId, propertyTitle, rooms, ...night } of await repo.nearDates(
      today,
      ALERT_DEFAULTS.lowOccupancyNights,
    )) {
      const home = near.get(propertyId) ?? { propertyId, propertyTitle, rooms, nights: [] };
      home.nights.push(night);
      near.set(propertyId, home);
    }
    for (const home of near.values()) {
      const c = lowOccupancy(home);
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
    const raised = await repo.raise(candidates, today);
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
    if (raised > 0) deps.log.info({ orgId, raised, resolved }, "alerts.computed");
    return { raised, resolved };
  });
}

/** Every hour (`alerts.compute`). */
export async function computeAlertsForAll(
  deps: AnalyticsDeps,
): Promise<{ raised: number; resolved: number }> {
  const done = await eachOrg(deps.log, "alerts.compute", await orgsWithListings(deps.db), (org) =>
    computeAlerts(deps, org),
  );
  return {
    raised: done.reduce((n, r) => n + r.raised, 0),
    resolved: done.reduce((n, r) => n + r.resolved, 0),
  };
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

// ---- report catalogue (spec 11 §11.3) ---------------------------------------------------------------

export interface ReportDefinition {
  key: string;
  name: string;
  group: "commercial" | "operational" | "financial" | "guest";
  /** Which permission gates it in the console. */
  permission: "report:read" | "report:read_financial";
  /** A report that lists bookings or statements one by one is for whoever may read those. */
  lists?: "booking:read" | "statement:read";
  description: string;
}

export const REPORT_CATALOGUE: ReportDefinition[] = [
  {
    key: "production_by_day",
    name: "Production by day",
    group: "commercial",
    permission: "report:read",
    description: "Rooms available, sold, occupancy, ADR, RevPAR per day.",
  },
  {
    key: "kpi_summary",
    name: "KPI summary",
    group: "commercial",
    permission: "report:read",
    description: "The dictionary's numbers for the range, per property.",
  },
  {
    key: "pace_pickup",
    name: "Pace and pickup",
    group: "commercial",
    permission: "report:read",
    description: "On the books per stay month with 7-day pickup and STLY where snapshots allow.",
  },
  {
    key: "booking_window",
    name: "Booking window",
    group: "commercial",
    permission: "report:read",
    description: "Lead-time distribution per channel.",
  },
  {
    key: "channel_performance",
    name: "Channel performance",
    group: "commercial",
    permission: "report:read",
    description: "Nights, revenue, commission (estimates labelled) and net ADR per channel.",
  },
  {
    key: "arrivals",
    name: "Arrivals manifest",
    group: "operational",
    permission: "report:read",
    lists: "booking:read",
    description: "Who arrives on a date, with unit and channel.",
  },
  {
    key: "departures",
    name: "Departures manifest",
    group: "operational",
    permission: "report:read",
    lists: "booking:read",
    description: "Who leaves on a date.",
  },
  {
    key: "in_house",
    name: "In-house manifest",
    group: "operational",
    permission: "report:read",
    lists: "booking:read",
    description: "Who is staying on a date.",
  },
  {
    key: "sync_health_history",
    name: "Sync health history",
    group: "operational",
    permission: "report:read",
    description: "Channel events per day.",
  },
  {
    key: "unmapped_history",
    name: "Unmapped booking history",
    group: "operational",
    permission: "report:read",
    lists: "booking:read",
    description: "Bookings that arrived without a mapping.",
  },
  {
    key: "daily_revenue",
    name: "Daily revenue",
    group: "financial",
    permission: "report:read_financial",
    description: "Room revenue, extras, commission and withheld taxes per day (daily close basis).",
  },
  {
    key: "commission_reconciliation",
    name: "Commission reconciliation",
    group: "financial",
    permission: "report:read_financial",
    lists: "booking:read",
    description: "Reported vs estimated commission per booking.",
  },
  {
    key: "invoice_register",
    name: "Invoice register",
    group: "financial",
    permission: "report:read_financial",
    description: "Invoices and credit notes issued.",
  },
  {
    key: "owner_statement_register",
    name: "Owner statement register",
    group: "financial",
    permission: "report:read_financial",
    lists: "statement:read",
    description: "Every statement with its reconciliation to the revenue report.",
  },
  {
    key: "guest_repeat",
    name: "Guest history and repeat rate",
    group: "guest",
    permission: "report:read",
    description: "Repeat guests and stays per guest, no contact details.",
  },
  {
    key: "review_scores",
    name: "Review scores",
    group: "guest",
    permission: "report:read",
    description: "Ratings per property and channel by month.",
  },
  {
    key: "message_response",
    name: "Message response performance",
    group: "guest",
    permission: "report:read",
    description: "First-response medians per property and channel.",
  },
];

/** Every right a report takes: on the screen, as a file and in a schedule. */
export function reportRights(
  key: string,
): Array<ReportDefinition["permission"] | NonNullable<ReportDefinition["lists"]>> {
  const def = REPORT_CATALOGUE.find((r) => r.key === key);
  return def ? [def.permission, ...(def.lists ? [def.lists] : [])] : ["report:read"];
}

export interface ReportResult {
  key: string;
  name: string;
  columns: string[];
  rows: Array<Array<string | number | null>>;
  basis: string;
  generatedAt: string;
}

export interface ReportFilters {
  from: string;
  to: string;
  propertyId?: string | null;
  date?: string | null;
}

const rowOf = (f: DailyFact & { propertyId?: string }, currency: string) => {
  const k = kpis([f]);
  return [
    f.date,
    f.roomsAvailable,
    f.roomsSold,
    pct(k.occupancyBps),
    money(k.adrMinor, currency),
    money(k.revparMinor, currency),
    money(f.roomRevenueMinor, currency),
    money(f.totalRevenueMinor, currency),
  ];
};

/** Run one catalogue report. Every number goes through `kpis()`; the basis is printed on the export (spec 11 §11.5). */
export async function runReport(
  tx: Tx,
  orgId: string,
  { crypto, clock }: { crypto: Crypto; clock: Clock },
  key: string,
  f: ReportFilters,
): Promise<ReportResult> {
  const repo = repoFor(tx, orgId);
  const def = REPORT_CATALOGUE.find((r) => r.key === key);
  if (!def) throw new Error(`unknown report ${key}`);
  const ids = f.propertyId ? [f.propertyId] : null;
  const generatedAt = clock.now().toString();
  const base = {
    key,
    name: def.name,
    generatedAt,
    basis:
      "confirmed room-nights by stay date in property-local time; cancellations restate their stay date",
  };
  const scope = f.propertyId ? sql`and b.property_id = ${f.propertyId}` : sql``;
  switch (key) {
    case "production_by_day": {
      const rows = await repo.daily({ from: f.from, to: f.to, propertyIds: ids });
      const byDate = new Map<string, DailyFact[]>();
      for (const r of rows) byDate.set(r.date, [...(byDate.get(r.date) ?? []), r]);
      const currency = rows[0]?.currency ?? "EUR";
      return {
        ...base,
        columns: [
          "date",
          "rooms_available",
          "rooms_sold",
          "occupancy",
          "adr",
          "revpar",
          "room_revenue",
          "total_revenue",
        ],
        rows: [...byDate.entries()]
          .sort(([a], [b]) => byCharacter(a, b))
          .map(([date, fs]) =>
            rowOf(
              {
                ...kpis(fs),
                date,
                roomsAvailable: kpis(fs).roomsAvailable,
                roomsSold: kpis(fs).roomsSold,
                roomRevenueMinor: kpis(fs).roomRevenueMinor,
                totalRevenueMinor: kpis(fs).totalRevenueMinor,
                commissionMinor: 0,
                withheldTaxMinor: 0,
                bookingsCreated: 0,
                cancellations: 0,
                arrivals: 0,
                noShows: 0,
                directNights: 0,
              },
              currency,
            ),
          ),
      };
    }
    case "kpi_summary": {
      const league = await repo.league(f.from, f.to);
      return {
        ...base,
        columns: [
          "property",
          "rooms_available",
          "rooms_sold",
          "occupancy",
          "adr",
          "revpar",
          "trevpar",
          "net_adr",
          "direct_share",
          "cancellation_rate",
          "budget_revenue",
          "room_revenue",
        ],
        rows: league
          .filter((p) => !ids || ids.includes(p.propertyId))
          .map((p) => {
            const k = kpis(p.facts);
            return [
              p.title,
              k.roomsAvailable,
              k.roomsSold,
              pct(k.occupancyBps),
              money(k.adrMinor, p.currency),
              money(k.revparMinor, p.currency),
              money(k.trevparMinor, p.currency),
              money(k.netAdrMinor, p.currency),
              pct(k.directShareBps),
              pct(k.cancellationRateBps),
              money(p.budgetRoomRevenueMinor, p.currency),
              money(k.roomRevenueMinor, p.currency),
            ];
          }),
      };
    }
    case "pace_pickup": {
      const today = f.date ?? dayIn(generatedAt, await portfolioZone(tx, orgId));
      const rows: ReportResult["rows"] = [];
      let m = new Date(`${f.from.slice(0, 7)}-01T00:00:00Z`);
      while (m.toISOString().slice(0, 10) < f.to) {
        const from = m.toISOString().slice(0, 10);
        const next = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1));
        const to = next.toISOString().slice(0, 10);
        const snaps = await repo.snapshots({
          propertyIds: ids,
          stayFrom: from,
          stayTo: to,
          snapshotFrom: shiftDate(today, -400),
          snapshotTo: today,
        });
        const p = pace(snaps, { from, to }, today);
        const pk = pickup(snaps, { from, to }, today, 7);
        rows.push([
          from.slice(0, 7),
          p.otbNights,
          pk.nights,
          p.available ? p.stlyNights : "n/a (needs a year of snapshots)",
          p.available ? pct(p.deltaBps) : "",
        ]);
        m = next;
      }
      return {
        ...base,
        basis: "on-the-books snapshots taken nightly per property",
        columns: ["stay_month", "otb_nights", "pickup_7d", "stly_nights", "vs_stly"],
        rows,
      };
    }
    case "booking_window": {
      const leads = await repo.leadTimes(f.from, f.to);
      const buckets = ["0", "1-3", "4-7", "8-14", "15-30", "31-60", "61+"];
      const bucket = (d: number) =>
        d <= 0
          ? "0"
          : d <= 3
            ? "1-3"
            : d <= 7
              ? "4-7"
              : d <= 14
                ? "8-14"
                : d <= 30
                  ? "15-30"
                  : d <= 60
                    ? "31-60"
                    : "61+";
      const channels = [...new Set(leads.map((l) => l.channel))].sort(byCharacter);
      return {
        ...base,
        basis: "bookings by booked date",
        columns: ["channel", ...buckets, "median_days"],
        rows: channels.map((c) => {
          const xs = leads.filter((l) => l.channel === c);
          return [
            c,
            ...buckets.map((b) => xs.filter((l) => bucket(l.leadDays) === b).length),
            median(xs.map((l) => l.leadDays)),
          ];
        }),
      };
    }
    case "channel_performance": {
      const mix = channelMix(await repo.channels(f.from, f.to, ids));
      const currency =
        (await repo.daily({ from: f.from, to: f.to, propertyIds: ids }))[0]?.currency ?? "EUR";
      return {
        ...base,
        columns: [
          "channel",
          "nights",
          "night_share",
          "revenue",
          "revenue_share",
          "commission",
          "commission_basis",
          "net_adr",
        ],
        rows: mix.map((m) => [
          m.channel,
          m.nights,
          pct(m.nightShareBps),
          money(m.revenueMinor, currency),
          pct(m.revenueShareBps),
          money(m.commissionMinor, currency),
          m.commissionEstimated ? "estimated" : "reported",
          money(m.netAdrMinor, currency),
        ]),
      };
    }
    case "arrivals":
    case "departures":
    case "in_house": {
      const date = f.date ?? f.from;
      const cond =
        key === "arrivals"
          ? sql`b.arrival_date = ${date}`
          : key === "departures"
            ? sql`b.departure_date = ${date}`
            : sql`b.arrival_date <= ${date} and b.departure_date > ${date}`;
      const rows = await rawRows<{
        property: string;
        guest: string;
        unit: string | null;
        arrival: string;
        departure: string;
        channel: string | null;
        code: string | null;
        state: string;
      }>(
        tx,
        sql`select p.title as property, coalesce(br.guest_names->0->>'name', 'Guest') || ' ' || coalesce(br.guest_names->0->>'surname', '') as guest, u.name as unit, b.arrival_date::text as arrival, b.departure_date::text as departure, b.ota_name as channel, b.ota_reservation_code as code, b.ops_state as state
        from booking b join property p on p.id = b.property_id join booking_room br on br.booking_id = b.id left join unit u on u.id = br.assigned_unit_id where b.org_id = ${orgId} and b.status <> 'cancelled' and ${cond} ${scope} order by p.title, guest`,
      );
      return {
        ...base,
        basis: `bookings on ${date}`,
        columns: [
          "property",
          "guest",
          "unit",
          "arrival",
          "departure",
          "channel",
          "reference",
          "state",
        ],
        rows: rows.map((r) => [
          r.property,
          r.guest,
          r.unit,
          r.arrival,
          r.departure,
          r.channel ?? "direct",
          r.code,
          r.state,
        ]),
      };
    }
    case "sync_health_history": {
      const rows = await rawRows<{ day: string; property: string; kind: string; n: number }>(
        tx,
        sql`select ${dayThere(sql`e.created_at`)}::text as day, p.title as property, e.kind, count(*)::int as n from channel_event e join property p on p.id = e.property_id where e.org_id = ${orgId} and ${onDaysThere(sql`e.created_at`, f.from, f.to)} ${f.propertyId ? sql`and e.property_id = ${f.propertyId}` : sql``} group by 1, 2, 3 order by 1 desc, 2`,
      ).catch(() => []);
      return {
        ...base,
        basis: "channel events by day",
        columns: ["day", "property", "event", "count"],
        rows: rows.map((r) => [r.day, r.property, r.kind, r.n]),
      };
    }
    case "unmapped_history": {
      const rows = await rawRows<{
        day: string;
        property: string;
        channel: string | null;
        code: string | null;
        state: string;
      }>(
        tx,
        sql`select ${dayThere(sql`b.created_at`)}::text as day, p.title as property, b.ota_name as channel, b.ota_reservation_code as code, b.mapping_state as state from booking b join property p on p.id = b.property_id where b.org_id = ${orgId} and (b.mapping_state <> 'mapped' or exists (select 1 from booking_revision r where r.booking_id = b.id and r.revision_type = 'new' and r.normalised->'rooms'->0->>'roomTypeId' is null)) and ${onDaysThere(sql`b.created_at`, f.from, f.to)} ${scope} order by b.created_at desc`,
      );
      return {
        ...base,
        basis: "bookings by received date",
        columns: ["day", "property", "channel", "reference", "mapping_state"],
        rows: rows.map((r) => [r.day, r.property, r.channel, r.code, r.state]),
      };
    }
    case "daily_revenue": {
      const rows = await repo.daily({ from: f.from, to: f.to, propertyIds: ids });
      return {
        ...base,
        columns: [
          "date",
          "property",
          "room_revenue",
          "extras",
          "commission",
          "withheld_tax",
          "net_room_revenue",
        ],
        rows: rows.map((r) => [
          r.date,
          r.propertyId,
          money(r.roomRevenueMinor, r.currency),
          money(r.totalRevenueMinor - r.roomRevenueMinor, r.currency),
          money(r.commissionMinor, r.currency),
          money(r.withheldTaxMinor, r.currency),
          money(r.roomRevenueMinor - r.commissionMinor - r.withheldTaxMinor, r.currency),
        ]),
      };
    }
    case "commission_reconciliation": {
      const rows = await rawRows<{
        property: string;
        code: string | null;
        channel: string;
        total: number;
        reported: number | null;
        estimated: number;
        currency: string;
      }>(
        tx,
        sql`select p.title as property, b.ota_reservation_code as code, fb.channel, fb.total_minor as total, b.ota_commission_minor as reported, coalesce((select sum(f.commission_minor) from fact_room_night f where f.booking_id = fb.booking_id and f.commission_estimated), 0) as estimated, fb.currency
        from fact_booking fb join booking b on b.id = fb.booking_id join property p on p.id = fb.property_id where fb.org_id = ${orgId} and fb.arrival_date >= ${f.from} and fb.arrival_date < ${f.to} ${scope} order by p.title, fb.arrival_date`,
      );
      return {
        ...base,
        basis: "bookings by arrival date",
        columns: [
          "property",
          "reference",
          "channel",
          "total",
          "commission_reported",
          "commission_estimated",
        ],
        rows: rows.map((r) => [
          r.property,
          r.code,
          r.channel,
          money(Number(r.total), r.currency),
          r.reported === null ? "" : money(Number(r.reported), r.currency),
          money(Number(r.estimated), r.currency),
        ]),
      };
    }
    case "invoice_register": {
      const rows = await rawRows<{
        number: string;
        kind: string;
        issued: string;
        property: string;
        total: number;
        currency: string;
      }>(
        tx,
        sql`select i.number, i.kind, ${dayThere(sql`i.issued_at`)}::text as issued, p.title as property, i.total_minor as total, i.currency from invoice i join property p on p.id = i.property_id where i.org_id = ${orgId} and ${onDaysThere(sql`i.issued_at`, f.from, f.to)} ${f.propertyId ? sql`and i.property_id = ${f.propertyId}` : sql``} order by i.issued_at`,
      ).catch(() => []);
      return {
        ...base,
        basis: "invoices by issue date",
        columns: ["number", "kind", "issued", "property", "total"],
        rows: rows.map((r) => [
          r.number,
          r.kind,
          r.issued,
          r.property,
          money(Number(r.total), r.currency),
        ]),
      };
    }
    case "owner_statement_register": {
      const rec = await repo.statementReconciliation(f.from);
      const rows = await rawRows<{
        id: string;
        owner: string;
        property: string;
        period: string;
        state: string;
        net: number;
        currency: string;
      }>(
        tx,
        sql`select st.id, o.name as owner, p.title as property, st.period_from::text as period, st.state, (st.totals->>'netDue')::bigint as net, st.currency from owner_statement st join owner o on o.id = st.owner_id join property p on p.id = st.property_id where st.org_id = ${orgId} and st.state <> 'void' and st.period_from >= ${f.from} and st.period_from < ${f.to} order by st.period_from desc, o.name`,
      );
      return {
        ...base,
        basis:
          "statements by period; reconciliation = billed nights net of restatements vs confirmed room revenue",
        columns: [
          "period",
          "owner",
          "property",
          "state",
          "net_due",
          "statement_revenue",
          "report_revenue",
          "reconciled",
        ],
        rows: rows.map((r) => {
          const x = rec.find((y) => y.statementId === r.id);
          return [
            r.period.slice(0, 7),
            r.owner,
            r.property,
            r.state,
            money(Number(r.net), r.currency),
            x ? money(x.statementMinor, r.currency) : "",
            x ? money(x.reportMinor, r.currency) : "",
            x
              ? x.statementMinor === x.reportMinor
                ? "yes"
                : x.follows
                  ? "next statement"
                  : "NO"
              : "n/a",
          ];
        }),
      };
    }
    case "guest_repeat": {
      const rows = await rawRows<{
        guest: string;
        stays: number;
        nights: number;
        first: string;
        last: string;
      }>(
        tx,
        sql`select g.id as guest, count(*)::int as stays, sum(b.departure_date - b.arrival_date)::int as nights, min(b.arrival_date)::text as first, max(b.arrival_date)::text as last from booking b join guest g on g.id = b.guest_id where b.org_id = ${orgId} and b.status <> 'cancelled' and b.arrival_date >= ${f.from} and b.arrival_date < ${f.to} ${scope} group by g.id order by stays desc limit 500`,
      );
      const repeat = rows.filter((r) => Number(r.stays) > 1).length;
      return {
        ...base,
        basis: `repeat rate ${rows.length ? Math.round((repeat * 100) / rows.length) : 0}% of ${rows.length} guests; guests are ids, never contact details`,
        columns: ["guest", "stays", "nights", "first_stay", "last_stay"],
        rows: rows.map((r) => [
          r.guest.slice(-8),
          Number(r.stays),
          Number(r.nights),
          r.first,
          r.last,
        ]),
      };
    }
    case "review_scores": {
      const rows = await rawRows<{
        month: string;
        property: string;
        ota: string;
        avg: number;
        n: number;
      }>(
        tx,
        sql`select to_char(${dayThere(sql`r.inserted_at`)}, 'YYYY-MM') as month, p.title as property, r.ota, round(avg(r.rating)::numeric, 2) as avg, count(*)::int as n from review r join property p on p.id = r.property_id where r.org_id = ${orgId} and ${onDaysThere(sql`r.inserted_at`, f.from, f.to)} ${f.propertyId ? sql`and r.property_id = ${f.propertyId}` : sql``} group by 1, 2, 3 order by 1 desc, 2`,
      );
      return {
        ...base,
        basis: "reviews by received month",
        columns: ["month", "property", "channel", "average", "reviews"],
        rows: rows.map((r) => [r.month, r.property, r.ota, Number(r.avg), r.n]),
      };
    }
    case "message_response": {
      const { firstResponseKpi } = await import("./messaging.js");
      const k = await firstResponseKpi(tx, orgId, crypto, `${f.from}T00:00:00Z`);
      return {
        ...base,
        basis: "guest messages by received time; median minutes to the first staff reply",
        columns: ["scope", "name", "median_minutes", "conversations"],
        rows: [
          ["overall", "", k.overall, k.byProperty.reduce((a, p) => a + p.n, 0)],
          ...k.byProperty.map((p) => ["property", p.title, p.median, p.n]),
          ...k.byChannel.map((c) => ["channel", c.provider, c.median, c.n]),
        ],
      };
    }
    default:
      throw new Error(`report ${key} has no runner`);
  }
}

export function toCsv(r: ReportResult): string {
  // quotes only where they are needed: numbers and dates stay bare, as in every report so far
  const esc = (v: string | number | null) => {
    const cell = csvCell(v);
    return /^"[^",\n\r]*"$/.test(cell) ? cell.slice(1, -1) : cell;
  };
  return (
    [
      `# ${r.name} · generated ${r.generatedAt} · basis: ${r.basis}`,
      r.columns.join(","),
      ...r.rows.map((row) => row.map(esc).join(",")),
    ].join("\n") + "\n"
  );
}

export function toPdf(r: ReportResult): Uint8Array {
  const widths = r.columns.map((c, i) =>
    Math.min(24, Math.max(c.length, ...r.rows.map((row) => String(row[i] ?? "").length))),
  );
  const line = (cells: Array<string | number | null>) =>
    cells
      .map((c, i) =>
        String(c ?? "")
          .slice(0, 24)
          .padEnd(widths[i] ?? 8),
      )
      .join("  ");
  return textPdf(
    [`Generated ${r.generatedAt}`, `Basis: ${r.basis}`, "", line(r.columns), ...r.rows.map(line)],
    { title: r.name },
  );
}

/** Reports are in the mailbox when people begin their day. */
const MORNING = 7;

/**
 * Scheduled email reports (spec 11 §11.3), looked at every hour: from seven in the morning at the
 * listings, schedules that are due run against their filters and go out as CSV or PDF.
 */
export async function sendScheduledReports(deps: AnalyticsDeps, orgId?: string): Promise<number> {
  const orgs = orgId
    ? [orgId]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ id: string }>(
            tx,
            sql`select distinct org_id as id from report_schedule where enabled order by 1`,
          ),
        )
      ).map((r) => r.id);
  const sent = await eachOrg(deps.log, "reports.scheduled", orgs, async (org) => {
    const { today, due } = await asSystem(deps.db, org, async (tx) => {
      const zone = await portfolioZone(tx, org);
      const day = deps.clock.today(zone).toString();
      if (deps.clock.now().toZonedDateTimeISO(zone).hour < MORNING) return { today: day, due: [] };
      const all = await repoFor(tx, org).schedules();
      return {
        today: day,
        due: all.filter(
          (s) => s.enabled && isDue(s.cadence, s.lastSentAt && dayThen(s.lastSentAt, zone), day),
        ),
      };
    });
    const done = await oneByOne(
      due,
      (sch) => sendReport(deps, org, sch, today),
      (sch, err) => {
        deps.log.error({ orgId: org, scheduleId: sch.id, err }, "reports.scheduled.failed");
      },
    );
    return done.length;
  });
  return sent.reduce((n, k) => n + k, 0);
}

async function sendReport(
  deps: AnalyticsDeps,
  orgId: string,
  sch: Awaited<ReturnType<DrizzleAnalyticsRepository["schedules"]>>[number],
  today: string,
): Promise<void> {
  const window = sch.cadence === "daily" ? 1 : sch.cadence === "weekly" ? 7 : 30;
  const filters = {
    from: shiftDate(today, -window),
    to: today,
    ...(sch.filters as Partial<ReportFilters>),
  };
  const result = await asSystem(deps.db, orgId, (tx) =>
    runReport(tx, orgId, deps, sch.reportKey, filters),
  );
  const attachment =
    sch.format === "pdf"
      ? pdfDataUri(toPdf(result))
      : `data:text/csv;base64,${Buffer.from(toCsv(result)).toString("base64")}`;
  // an address that takes no mail keeps nobody else from theirs, and nobody gets it twice
  await oneByOne(
    sch.recipients,
    (to) =>
      deps.mailer.send({
        to,
        template: "scheduled_report",
        locale: "en",
        params: {
          name: sch.name,
          report: result.name,
          rows: String(result.rows.length),
          attachment,
        },
      }),
    (_, err) => {
      deps.log.error({ orgId, scheduleId: sch.id, err }, "reports.scheduled.undelivered");
    },
  );
  await asSystem(deps.db, orgId, (tx) => repoFor(tx, orgId).markScheduleSent(sch.id));
}

/** The day of a moment as the database writes it ("2026-12-28 05:00:00+00"). */
const dayThen = (moment: string, zone: string): string =>
  dayIn(new Date(moment).toISOString(), zone);

function isDue(cadence: string, last: string | null, today: string): boolean {
  if (!last) return true;
  const days = Math.round((Date.parse(today) - Date.parse(last)) / 86_400_000);
  return cadence === "daily" ? days >= 1 : cadence === "weekly" ? days >= 7 : days >= 28;
}
