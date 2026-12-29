import {
  DrizzleAnalyticsRepository,
  DrizzleReservationRepository,
  DrizzleSmartPricingRepository,
  DrizzleTodayRepository,
  type AlertRow,
  type BookingChange,
  type LoneRepair,
  type TodayNumbers,
  type WaitingElsewhere,
} from "@pms/db";
import { guestsOwing, markBrokenPending, queueAriPush, type GuestOwing } from "@pms/jobs";
import type { ActorCtx } from "../with-permission";
import { dashboardRole, type DashboardRole } from "../analytics";
import { container } from "../container";
import { guestNames } from "../guest-name";
import { dayOfPage, type DayOfPage } from "../portfolio-day";
import { repairPeople } from "../repairs";
import { doorsNeed, type DoorsNeed } from "../getting-in";
import { requestsNeed, type RequestsNeed } from "../requests";
import { rightsOf } from "../rights";
import { previewWaiting, type RoomPreview } from "../rooms";
import { clashesNeed, type ClashNeed } from "./clashes";
import { cleanersNeed, type CleanersNeed } from "./cleans";
import { guestsNeed, type GuestsNeed } from "./guests";
import { pricesNeed, type PricesNeed } from "./prices";
import { todayStays, type TodayStays } from "./stays";
import { DAYS, plus, type Person } from "./week";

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
  const now = Date.now();
  const n = await markBrokenPending(ctx.tx, propertyId, now);
  if (n > 0) await queueAriPush(ctx.tx, ctx.orgId, propertyId, now, "send_again");
  return n;
}

// ---- repairs nobody has (spec 08 §8.8) -----------------------------------------------------------

export interface RepairsNeed {
  repairs: LoneRepair[];
  people: Person[];
  me: string;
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
  /** Somebody else has the same rooms: no booking to be glad about yet. */
  double: boolean;
}

async function activity(
  repo: DrizzleTodayRepository,
  reservations: DrizzleReservationRepository,
  today: string,
  doubles: ReadonlySet<string>,
): Promise<TodayActivity[]> {
  const changes = await repo.changes(plus(today, -1));
  const { rows } = await reservations.list({ ids: changes.map((c) => c.bookingId) }, today);
  const bookings = new Map(rows.map((r) => [r.id, r]));
  const { named } = await guestNames();
  return changes.flatMap((c) => {
    const b = bookings.get(c.bookingId);
    if (!b) return [];
    return [
      {
        ...c,
        // Channex writes its times in UTC without saying so
        at: new Date(/(Z|[+-]\d\d:?\d\d)$/.test(c.at) ? c.at : `${c.at}Z`).toISOString(),
        guest: named(b.guestFullName),
        place: b.propertyTitle,
        channel: b.otaName,
        arrivalDate: b.arrivalDate,
        departureDate: b.departureDate,
        totalMinor: b.stayTotalMinor,
        currency: b.currency,
        needsRoom:
          b.status !== "cancelled" && (b.mappingState !== "mapped" || b.unassignedRooms > 0),
        double: doubles.has(b.id),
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
  "double_booking",
  "booked_while_closed",
]);

export interface TodayView {
  today: string;
  now: string;
  /** The clock most of the listings live by, for the day and the times on the page. */
  zone: string;
  /** The listings where it is another day right now. */
  otherDays: DayOfPage["elsewhere"];
  role: DashboardRole;
  numbers: TodayNumbers;
  /** Guests on their way to rooms somebody else has, or that are closed. */
  clashes: ClashNeed[];
  cleaners: CleanersNeed | null;
  rooms: RoomsNeed | null;
  prices: PricesNeed | null;
  guests: GuestsNeed | null;
  sync: SyncNeed | null;
  repairs: RepairsNeed | null;
  unmapped: UnmappedNeed | null;
  /** Price tips waiting for a yes on places with smart pricing on. */
  tips: number;
  /** Airbnb guests who asked and wait: their time runs. */
  requests: RequestsNeed | null;
  /** Codes no door knows yet, or knows for nothing, and guests nobody has told how to get in. */
  doors: DoorsNeed | null;
  elsewhere: WaitingElsewhere;
  /** Guests whose payment only somebody here can still bring in (spec 10 §10.4d), the first by name. */
  owing: { count: number; first: GuestOwing | null; all: string };
  alerts: AlertRow[];
  stays: TodayStays | null;
  activity: TodayActivity[];
  /** What this person can do from here; a row without its button links to where it is done. */
  can: Record<
    "clean" | "rooms" | "prices" | "answer" | "resend" | "repair" | "map" | "checkIn",
    boolean
  >;
}

async function owingNeed(ctx: ActorCtx): Promise<Omit<TodayView["owing"], "all">> {
  const { total, rows } = await guestsOwing(await container(), ctx.tx, ctx.orgId, {
    limit: 1,
    pressing: true,
  });
  return { count: total, first: rows[0] ?? null };
}

/** Everything on the page, read once and in one transaction. */
export async function loadTodayView(ctx: ActorCtx): Promise<TodayView> {
  const c = await container();
  const may = await rightsOf(ctx);
  const { today, zone, elsewhere: otherDays } = await dayOfPage(ctx, null);
  const reservations = new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto);
  const repo = new DrizzleTodayRepository(ctx.tx, ctx.orgId);
  const cleaners = may("turnover:read") ? await cleanersNeed(ctx, today) : null;
  const repairs = may("maintenance:read") ? await repo.loneRepairs() : [];
  const broken = may("ari:read") ? await repo.brokenNights() : [];
  const tips = may("yield_rule:read")
    ? await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).totals(c.clock.now().toString())
    : null;
  const elsewhere = await repo.elsewhere();
  const clashes = may("booking:read") ? await clashesNeed(ctx) : [];
  const doubles = new Set(
    clashes.flatMap((x) => (x.kind === "stays" ? x.stays.flatMap((s) => s.bookingId ?? []) : [])),
  );
  return {
    today,
    now: c.clock.now().toString(),
    zone,
    otherDays,
    role: await dashboardRole(ctx),
    numbers: await repo.numbers(today, DAYS),
    clashes,
    cleaners,
    rooms: may("booking:read") ? await roomsNeed(ctx, today) : null,
    prices: may("ari:read") ? await pricesNeed(ctx, today) : null,
    guests: may("message:read") ? await guestsNeed(ctx) : null,
    sync: broken.length > 0 ? { places: broken } : null,
    repairs:
      repairs.length > 0 ? { repairs, people: await repairPeople(ctx), me: ctx.userId } : null,
    unmapped: may("booking:read") ? await unmappedNeed(reservations) : null,
    tips: tips ? [...tips.values()].reduce((n, t) => n + t.open, 0) : 0,
    // for whoever may answer them
    requests: may("booking:modify") ? await requestsNeed(ctx) : null,
    doors: may("access_credential:issue") ? await doorsNeed(ctx, today) : null,
    // an owner's money is for those who may open the owner's page
    elsewhere: {
      payouts: may("payout:read") ? elsewhere.payouts : { count: 0, first: null },
      statements: may("statement:read") ? elsewhere.statements : { count: 0, first: null },
      disputes: may("statement:read") ? elsewhere.disputes : 0,
      unacked: may("channel:read") ? elsewhere.unacked : 0,
      expiringCards: may("folio:read") ? elsewhere.expiringCards : 0,
    },
    owing: {
      ...(may("folio:read") ? await owingNeed(ctx) : { count: 0, first: null }),
      all: may("statement:read") ? "/financials#waiting" : "/reservations?view=balance_due",
    },
    alerts: (await new DrizzleAnalyticsRepository(ctx.tx, ctx.orgId).alerts("open", 40)).filter(
      (a) => !SETTLED_HERE.has(a.type),
    ),
    stays: may("booking:read") ? await todayStays(ctx, reservations, today) : null,
    activity: may("booking:read") ? await activity(repo, reservations, today, doubles) : [],
    can: {
      clean: may("turnover:assign"),
      rooms: may("booking:assign_unit"),
      prices: may("ari:update_rate"),
      answer: may("message:send"),
      resend: may("ari:force_resync"),
      repair: may("maintenance:assign"),
      map: may("booking:resolve_unmapped"),
      checkIn: may("booking:check_in_out"),
    },
  };
}
