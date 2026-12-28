import { kpis, LocalDate } from "@pms/core";
import {
  DrizzleMessagingRepository,
  DrizzleReservationRepository,
  type AlertRow,
  type DrizzleAnalyticsRepository,
  type GuestWishes,
  type ReservationRow,
  type TodayDetails,
} from "@pms/db";
import { guestsToPayBack, type GuestGetsBack, type Listed } from "@pms/jobs";
import { analytics, dashboardRole, type DashboardRole } from "./analytics";
import { engineDeps } from "./booking-engine";
import { container } from "./container";
import { portfolioDay } from "./portfolio-day";
import type { ActorCtx } from "./with-permission";

/** Rows a list on Today shows before it links to the whole one. */
const LISTED = 8;

export interface TodayView {
  role: DashboardRole;
  today: string;
  timezone: string;
  board: Awaited<ReturnType<DrizzleAnalyticsRepository["today"]>>;
  queue: Awaited<ReturnType<DrizzleAnalyticsRepository["actionQueue"]>>;
  details: TodayDetails;
  next7: Array<{ date: string; occupancyBps: number | null }>;
  alerts: AlertRow[];
  inbox: { needsReply: number; breaching: number };
  /** Guests who get money back; empty for somebody who may not read the money. */
  toGiveBack: Listed<GuestGetsBack>;
  /** Null for somebody who may not read bookings. */
  stays: {
    arriving: ReservationRow[];
    leaving: ReservationRow[];
    /** Booked, changed or cancelled since yesterday, newest first. */
    changed: ReservationRow[];
    /** What the guests who arrive asked for. */
    wishes: ReadonlyMap<string, GuestWishes>;
  } | null;
}

/** Everything Today shows (spec 11 §11.2) in one read, on the day it is where the listings are. */
export async function todayView(ctx: ActorCtx, propertyId: string | null): Promise<TodayView> {
  const { crypto, clock } = await container();
  const { today, timezone } = await portfolioDay(ctx);
  const repo = analytics(ctx);
  const only = propertyId ? [propertyId] : null;
  const week = LocalDate.parse(today).plusDays(7).toString();
  const byDate = new Map<string, Parameters<typeof kpis>[0]>();
  for (const r of await repo.daily({ from: today, to: week, propertyIds: only }))
    byDate.set(r.date, [...(byDate.get(r.date) ?? []), r]);
  const inbox = await new DrizzleMessagingRepository(ctx.tx, ctx.orgId, crypto).counts(
    ctx.userId,
    clock.now().toString(),
  );
  return {
    role: await dashboardRole(ctx),
    today,
    timezone,
    board: await repo.today(today, only),
    queue: await repo.actionQueue(today),
    details: await repo.todayDetails(today, only),
    next7: [...byDate]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([date, rows]) => ({ date, occupancyBps: kpis(rows).occupancyBps })),
    alerts: await repo.alerts("open"),
    inbox: { needsReply: inbox.needsReply, breaching: inbox.breaching },
    toGiveBack: ctx.can("folio:read")
      ? await guestsToPayBack(await engineDeps(), ctx.tx, ctx.orgId, { limit: 1, propertyId })
      : { rows: [], total: 0 },
    stays: ctx.can("booking:read") ? await staysOf(ctx, today, propertyId) : null,
  };
}

async function staysOf(ctx: ActorCtx, today: string, propertyId: string | null) {
  const repo = new DrizzleReservationRepository(ctx.tx, ctx.orgId, (await container()).crypto);
  const only = propertyId ? { propertyId } : {};
  const list = async (f: Parameters<typeof repo.list>[0]) =>
    (await repo.list({ ...only, limit: LISTED, ...f }, today)).rows;
  const since = LocalDate.parse(today).plusDays(-1).toString();
  const recent = [
    ...(await list({ dateType: "booked", from: since, limit: 12 })),
    ...(await list({ view: "modified_since_yesterday", limit: 12 })),
  ];
  const arriving = await list({ view: "arrivals_today" });
  return {
    arriving,
    wishes: await repo.wishesOf(arriving.map((r) => r.id)),
    leaving: await list({ view: "departures_today" }),
    changed: [...new Map(recent.map((r) => [r.id, r])).values()].sort((a, b) =>
      b.updatedAt > a.updatedAt ? 1 : -1,
    ),
  };
}
