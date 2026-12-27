import {
  DrizzleAnalyticsRepository,
  DrizzleReservationRepository,
  DrizzleSmartPricingRepository,
  DrizzleTodayRepository,
  rawRows,
  sql,
  type AlertRow,
  type BookingChange,
  type LoneRepair,
  type TodayNumbers,
  type WaitingElsewhere,
} from "@pms/db";
import { markBrokenPending, queueAriPush } from "@pms/jobs";
import type { ActorCtx } from "../with-permission";
import { dashboardRole, type DashboardRole } from "../analytics";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { portfolioZone } from "../portfolio-day";
import { rightsOf } from "../rights";
import { previewWaiting, type RoomPreview } from "../rooms";
import { cleanersNeed, type CleanersNeed } from "./cleans";
import { guestsNeed, type GuestsNeed } from "./guests";
import { pricesNeed, type PricesNeed } from "./prices";
import { todayStays, type TodayStays } from "./stays";
import { DAYS, plus, whoAmI, type Person } from "./week";

// ---- guests without a room (spec 08 §8.4) ------------------------------------------------------

export interface RoomsNeed {
  places: Array<{ propertyId: string; place: string } & RoomPreview>;
  /** Places beyond the ones looked at here. */
  more: number;
}
const ROOM_PLACES = 8;

export async function roomsNeed(ctx: ActorCtx, today: string): Promise<RoomsNeed> {
  const until = plus(today, DAYS);
  const waiting = await new DrizzleTodayRepository(ctx.tx, ctx.orgId).roomless(today, until);
  const places: RoomsNeed["places"] = [];
  for (const p of waiting.slice(0, ROOM_PLACES)) {
    const seen = await previewWaiting(ctx, p.propertyId, {
      from: today,
      until,
      through: p.through,
    });
    if (seen.moves.length + seen.left.length > 0)
      places.push({ propertyId: p.propertyId, place: p.propertyTitle, ...seen });
  }
  return { places, more: Math.max(0, waiting.length - ROOM_PLACES) };
}

// ---- nights a channel does not have right (CX-8) -----------------------------------------------

export interface SyncNeed {
  places: Array<{ propertyId: string; propertyTitle: string; refused: number; different: number }>;
}

export async function sendAgain(ctx: ActorCtx, propertyId: string): Promise<number> {
  const n = await markBrokenPending(ctx.tx, propertyId);
  if (n > 0) await queueAriPush(ctx.tx, ctx.orgId, propertyId, Date.now(), "send_again");
  return n;
}

// ---- repairs nobody has (spec 08 §8.8) -----------------------------------------------------------

export interface RepairsNeed {
  repairs: LoneRepair[];
  people: Person[];
  me: string;
}

export async function giveRepair(
  ctx: ActorCtx,
  i: { issueId: string; to: string | null; from: string | null },
): Promise<boolean> {
  if (i.to !== null) await assertMember(ctx, i.to);
  const repo = new DrizzleTodayRepository(ctx.tx, ctx.orgId);
  return (await repo.giveRepair(i.issueId, i.to, i.from)) !== null;
}

async function assertMember(ctx: ActorCtx, userId: string): Promise<void> {
  const [m] = await rawRows<{ ok: number }>(
    ctx.tx,
    sql`select 1 as ok from org_membership where org_id = ${ctx.orgId} and user_id = ${userId} limit 1`,
  );
  if (!m) throw new HttpProblem(422, "not_a_member", "Only a member of the team can be given this");
}

// ---- bookings without a rate (spec 08 §8.5) ------------------------------------------------------

export interface UnmappedNeed {
  bookings: Array<{
    bookingId: string;
    propertyId: string;
    place: string;
    channel: string | null;
    arrivalDate: string;
    departureDate: string;
    /** The one place it can belong to; null when somebody has to choose. */
    only: { roomTypeId: string; ratePlanId: string; title: string } | null;
  }>;
  total: number;
}

async function unmappedNeed(reservations: DrizzleReservationRepository): Promise<UnmappedNeed> {
  const queue = await reservations.unmappedQueue();
  return {
    total: queue.length,
    bookings: queue.slice(0, 3).map((b) => {
      const types = new Set(b.suggestions.map((s) => s.roomTypeId));
      const first = b.suggestions[0];
      return {
        bookingId: b.id,
        propertyId: b.propertyId,
        place: b.propertyTitle,
        channel: b.otaName,
        arrivalDate: b.arrivalDate,
        departureDate: b.departureDate,
        only:
          types.size === 1 && first
            ? {
                roomTypeId: first.roomTypeId,
                ratePlanId: first.ratePlanId,
                title: first.roomTypeTitle,
              }
            : null,
      };
    }),
  };
}

// ---- the page ------------------------------------------------------------------------------------

/** Something a guest or a channel did to a booking since yesterday. */
export interface TodayActivity extends BookingChange {
  guest: string;
  place: string;
  channel: string | null;
  arrivalDate: string;
  departureDate: string;
  totalMinor: number;
  currency: string;
  needsRoom: boolean;
}

async function activity(
  repo: DrizzleTodayRepository,
  reservations: DrizzleReservationRepository,
  today: string,
): Promise<TodayActivity[]> {
  const changes = await repo.changes(plus(today, -1));
  const { rows } = await reservations.list({ ids: changes.map((c) => c.bookingId) }, today);
  const bookings = new Map(rows.map((r) => [r.id, r]));
  return changes.flatMap((c) => {
    const b = bookings.get(c.bookingId);
    if (!b) return [];
    return [
      {
        ...c,
        // Channex writes its times in UTC without saying so
        at: new Date(/(Z|[+-]\d\d:?\d\d)$/.test(c.at) ? c.at : `${c.at}Z`).toISOString(),
        guest: b.guestFullName || b.guestName,
        place: b.propertyTitle,
        channel: b.otaName,
        arrivalDate: b.arrivalDate,
        departureDate: b.departureDate,
        totalMinor: b.totalAmountMinor,
        currency: b.currency,
        needsRoom:
          b.status !== "cancelled" && (b.mappingState !== "mapped" || b.unassignedRooms > 0),
      },
    ];
  });
}

/** Alerts whose matter has a line, and a fix, of its own on this page. */
const SETTLED_HERE = new Set([
  "low_occupancy",
  "sync_degraded",
  "unacked_bookings",
  "sla_breaches",
  "price_tips",
]);

export interface TodayView {
  today: string;
  now: string;
  /** The portfolio's own clock, for the times on the page. */
  zone: string;
  role: DashboardRole;
  numbers: TodayNumbers;
  cleaners: CleanersNeed | null;
  rooms: RoomsNeed | null;
  prices: PricesNeed | null;
  guests: GuestsNeed | null;
  sync: SyncNeed | null;
  repairs: RepairsNeed | null;
  unmapped: UnmappedNeed | null;
  /** Price tips waiting for a yes on places with smart pricing on. */
  tips: number;
  elsewhere: WaitingElsewhere;
  alerts: AlertRow[];
  stays: TodayStays | null;
  activity: TodayActivity[];
  /** What this person can do from here; a row without its button links to where it is done. */
  can: Record<
    "clean" | "rooms" | "prices" | "answer" | "resend" | "repair" | "map" | "checkIn",
    boolean
  >;
}

/** Everything on the page, read once and in one transaction. */
export async function loadTodayView(ctx: ActorCtx): Promise<TodayView> {
  const c = await container();
  const may = await rightsOf(ctx);
  const zone = await portfolioZone(ctx);
  const today = c.clock.today(zone).toString();
  const reservations = new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto);
  const repo = new DrizzleTodayRepository(ctx.tx, ctx.orgId);
  const cleaners = may("turnover:read") ? await cleanersNeed(ctx, today) : null;
  const repairs = may("maintenance:read") ? await repo.loneRepairs() : [];
  const broken = may("ari:read") ? await repo.brokenNights() : [];
  const tips = may("yield_rule:read")
    ? await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).totals(today)
    : null;
  const elsewhere = await repo.elsewhere();
  return {
    today,
    now: c.clock.now().toString(),
    zone,
    role: await dashboardRole(ctx),
    numbers: await repo.numbers(today, DAYS),
    cleaners,
    rooms: may("booking:read") ? await roomsNeed(ctx, today) : null,
    prices: may("ari:read") ? await pricesNeed(ctx, today) : null,
    guests: may("message:read") ? await guestsNeed(ctx, today) : null,
    sync: broken.length > 0 ? { places: broken } : null,
    repairs:
      repairs.length > 0
        ? { repairs, people: cleaners?.people ?? [await whoAmI(ctx)], me: ctx.userId }
        : null,
    unmapped: may("booking:read") ? await unmappedNeed(reservations) : null,
    tips: tips ? [...tips.values()].reduce((n, t) => n + t.open, 0) : 0,
    // an owner's money is for those who may open the owner's page
    elsewhere: {
      payouts: may("payout:read") ? elsewhere.payouts : { count: 0, first: null },
      statements: may("statement:read") ? elsewhere.statements : { count: 0, first: null },
      disputes: may("statement:read") ? elsewhere.disputes : 0,
      unacked: may("channel:read") ? elsewhere.unacked : 0,
      expiringCards: may("folio:read") ? elsewhere.expiringCards : 0,
    },
    alerts: (await new DrizzleAnalyticsRepository(ctx.tx, ctx.orgId).alerts("open", 40)).filter(
      (a) => !SETTLED_HERE.has(a.type),
    ),
    stays: may("booking:read") ? await todayStays(ctx, reservations, today) : null,
    activity: may("booking:read") ? await activity(repo, reservations, today) : [],
    can: {
      clean: may("turnover:assign"),
      rooms: may("booking:assign_unit"),
      prices: may("ari:update_rate"),
      answer: may("message:send"),
      resend: may("ari:force_resync"),
      repair: may("maintenance:update"),
      map: may("booking:resolve_unmapped"),
      checkIn: may("booking:check_in_out"),
    },
  };
}
