import { evaluate, PERMISSIONS, type Grant, type Permission, type RoleKey } from "@pms/authz";
import type { BriefBooked, BriefDone, BriefSetting, Id } from "@pms/core";
import { sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { BOOKING_DUE } from "./booking-money.js";
import { DrizzleIdentityRepository } from "./identity.js";
import { AGREED_TIME } from "./upsells.js";

/** A stay that begins or ends on a day, without anything about the person. */
export type MovingStay = {
  /** Null for a guest who came with the calendar of another site (spec 06 §6.7a). */
  bookingId: string | null;
  linkId: string | null;
  arriving: boolean;
  home: string;
  guests: number | null;
  nights: number;
  channel: string | null;
  /** When they said they come; on the last day, when they must have left. */
  at: string | null;
  /** Null where nothing is owed because there is no bill here. */
  currency: string | null;
  dueMinor: number;
};

/** The first of the cleans nobody is down for, and how many there are. */
export type HomelessClean = { taskId: string; home: string; date: string; n: number };

/** What somebody chose, and the last day one was made for. */
export type SavedBrief = BriefSetting & { madeFor: string | null };

export type BriefReader = SavedBrief & { orgId: string; userId: string };

/** "Baixa Rooms · 101", and only "Chiado Loft" where a home is one place to stay. */
const HOME = sql`p.title || case when p.kind = 'single_unit' then '' else coalesce(' · ' || rooms.names, '') end`;
const ROOMS = sql`left join lateral (
    select string_agg(distinct coalesce(u.name, rt.title), ', ') as names,
      coalesce(sum(coalesce((br.occupancy->>'adults')::int, 0) + coalesce((br.occupancy->>'children')::int, 0)
        + coalesce((br.occupancy->>'infants')::int, 0)), 0)::int as guests
    from booking_room br left join unit u on u.id = br.assigned_unit_id
      left join room_type rt on rt.id = br.room_type_id
    where br.booking_id = b.id) rooms on true`;

/** The morning brief (spec 11 §11.2a): who wants it, and the facts only it asks for. */
export class DrizzleBriefRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- who wants it, and when ---------------------------------------------------------

  async setting(userId: string): Promise<SavedBrief | null> {
    const [r] = await rawRows<{ [K in keyof SavedBrief]: SavedBrief[K] }>(
      this.tx,
      sql`select enabled, hour, weekdays, timezone, made_for::text as "madeFor" from morning_brief where user_id = ${userId}`,
    );
    return r ?? null;
  }

  async save(userId: string, setting: BriefSetting): Promise<void> {
    const values = { ...setting, weekdays: [...setting.weekdays].sort((a, b) => a - b) };
    await this.tx
      .insert(s.morningBrief)
      .values({ orgId: this.orgId, userId, ...values })
      .onConflictDoUpdate({
        target: [s.morningBrief.orgId, s.morningBrief.userId],
        set: { ...values, updatedAt: sql`now()` },
      });
  }

  /** The morning is made by whoever gets here first; two workers never send it twice. */
  async take(userId: string, day: string): Promise<boolean> {
    const rows = await rawRows(
      this.tx,
      sql`update morning_brief set made_for = ${day}, updated_at = now()
          where user_id = ${userId} and enabled and (made_for is null or made_for < ${day}::date) returning user_id`,
    );
    return rows.length > 0;
  }

  /** The clock on the wall of the first listing, for somebody whose own is not known. */
  async clockOfHomes(): Promise<string> {
    const [r] = await rawRows<{ timezone: string }>(
      this.tx,
      sql`select timezone from property where archived_at is null order by created_at limit 1`,
    );
    return r?.timezone ?? "UTC";
  }

  /**
   * What somebody may see in the whole organization now. Asked every morning again: a mail to
   * somebody who left the team, or whose role changed, would tell them what the console no
   * longer does.
   */
  async may(userId: string, nowIso: string): Promise<ReadonlySet<Permission>> {
    const grants = (
      await new DrizzleIdentityRepository(this.tx).listGrantsForSubject("user", userId as Id)
    ).map((g): Grant => ({
      role: (g.roleKey ?? "viewer") as RoleKey,
      scope: { kind: g.scopeType, id: g.scopeId },
      ...(g.overrides ? { overrides: g.overrides as never } : {}),
      expiresAt: g.expiresAt,
    }));
    const at = {
      grants,
      target: { kind: "organization" as const, id: this.orgId },
      graph: { orgId: this.orgId, groupProperties: new Map<string, Set<string>>() },
      now: nowIso,
    };
    return new Set(
      PERMISSIONS.filter((permission) => {
        const d = evaluate({ ...at, permission });
        return d.allow && d.rowFilter === undefined;
      }),
    );
  }

  // ---- the facts ----------------------------------------------------------------------

  /** Who comes and who goes on a day. */
  async stays(day: string): Promise<MovingStay[]> {
    const rows = await rawRows<
      Omit<MovingStay, "dueMinor"> & { due: string | number; checkOut: string | null }
    >(
      this.tx,
      sql`select b.id as "bookingId", null::uuid as "linkId", (b.arrival_date = ${day}::date) as arriving, ${HOME} as home, rooms.guests,
            (b.departure_date - b.arrival_date)::int as nights, b.ota_name as channel, pc.arrival_time as at, b.currency,
            ${BOOKING_DUE}::bigint as due,
            coalesce(${AGREED_TIME("late_check_out", sql`b.id`, sql`b.departure_date`)}, pol.check_out_time, '11:00') as "checkOut"
          from booking b join property p on p.id = b.property_id
            left join pre_checkin pc on pc.booking_id = b.id
            left join lateral (select check_out_time from policy where property_id = p.id order by id limit 1) pol on true
            ${ROOMS}
          where b.status <> 'cancelled' and (b.arrival_date = ${day}::date or b.departure_date = ${day}::date)
          union all
          select null, l.id, (e.date_from = ${day}::date),
            p.title || case when p.kind = 'single_unit' then '' else ' · ' || rt.title end, null,
            (e.date_to - e.date_from)::int, l.name, null, null, 0, null
          from calendar_link_entry e join calendar_link l on l.id = e.link_id join property p on p.id = l.property_id
            join room_type rt on rt.id = l.room_type_id
          where l.state <> 'removed' and e.gone_at is null and e.kind = 'stay' and e.outcome in ('adds', 'clash')
            and (e.date_from = ${day}::date or e.date_to = ${day}::date)
          order by at nulls last, home, "bookingId", "linkId"`,
    );
    return rows.map(({ due, checkOut, ...r }) => ({
      ...r,
      at: r.arriving ? r.at : checkOut,
      dueMinor: Number(due),
    }));
  }

  /**
   * Cleans from one day to another, both included, that nobody is down for. Null where nobody was
   * given a clean in the last two months: somebody who cleans their own homes, or leaves it to
   * an agency outside the product, is not asked every morning who does it. The Today page has a
   * row of its own for a home that is left and entered today, and leaves those out here.
   */
  async nobodyCleans(
    from: string,
    to: string,
    { changeoversToday = true }: { changeoversToday?: boolean } = {},
  ): Promise<HomelessClean | null> {
    const [r] = await rawRows<HomelessClean>(
      this.tx,
      sql`select t.id as "taskId", t.date::text, count(*) over ()::int as n,
            p.title || case when p.kind = 'single_unit' then '' else ' · ' || u.name end as home
          from turnover_task t join property p on p.id = t.property_id join unit u on u.id = t.unit_id
          where t.assignee_id is null and t.crew_id is null and t.state = 'planned' and p.archived_at is null
            and t.date between ${from}::date and ${to}::date
            ${changeoversToday ? sql`` : sql`and not (t.is_same_day and t.date = ${from}::date)`}
            and exists (select 1 from turnover_task g where (g.assignee_id is not null or g.crew_id is not null)
              and g.date > ${from}::date - 60)
          order by t.date, t.window_to, t.id limit 1`,
    );
    return r ?? null;
  }

  /** Bookings made and cancelled since then, by the time the channel gives, so that an import is no news. */
  async booked(since: string, limit = 12): Promise<BriefBooked[]> {
    const rows = await rawRows<
      Omit<BriefBooked, "totalMinor" | "path"> & { total: string | number; bookingId: string }
    >(
      this.tx,
      sql`select b.id as "bookingId", ${HOME} as home, b.arrival_date::text as arrival, b.departure_date::text as departure,
            b.ota_name as channel, b.total_amount_minor as total, b.currency, (b.status = 'cancelled') as cancelled
          from booking b join property p on p.id = b.property_id
            join lateral (select min(r.inserted_at::timestamptz) as first, max(r.inserted_at::timestamptz) as last
              from booking_revision r where r.booking_id = b.id) said on true
            ${ROOMS}
          where (case when b.status = 'cancelled' then said.last else said.first end) > ${since}::timestamptz
          order by (b.status = 'cancelled'), said.last desc, b.id limit ${limit}`,
    );
    return rows.map(({ total, bookingId, ...r }) => ({
      ...r,
      totalMinor: Number(total),
      path: `/reservations/${bookingId}`,
    }));
  }

  /** What went out, changed or came in without anybody's hand since then. */
  async done(since: string): Promise<BriefDone> {
    const [r] = await rawRows<Omit<BriefDone, "paid">>(
      this.tx,
      sql`select
          (select count(*)::int from autopilot_decision d join message m on m.id = d.sent_message_id
            where d.state = 'sent' and m.sent_at > ${since}::timestamptz) as answers,
          (select count(*)::int from automation_run r where r.state = 'sent' and r.executed_at > ${since}::timestamptz) as messages,
          (select coalesce(sum(c.night_count), 0)::int from rate_change c
            where c.source = 'smart_pricing' and c.changed_at > ${since}::timestamptz) as nights`,
    );
    const paid = await rawRows<{ currency: string; minor: string | number }>(
      this.tx,
      sql`select f.currency, sum(pm.amount_minor)::bigint as minor from payment pm join folio f on f.id = pm.folio_id
          where pm.created_by is null and pm.method = 'card' and pm.state = 'captured' and pm.amount_minor > 0
            and pm.received_at > ${since}::timestamptz
          group by f.currency order by f.currency`,
    );
    return {
      answers: r?.answers ?? 0,
      messages: r?.messages ?? 0,
      nights: r?.nights ?? 0,
      paid: paid.map((x) => ({ currency: x.currency, amountMinor: Number(x.minor) })),
    };
  }
}

/** Everybody who wants the brief, across tenants; core `briefDue` says whose morning it is. */
export async function briefReaders(tx: Tx): Promise<BriefReader[]> {
  return rawRows<{ [K in keyof BriefReader]: BriefReader[K] }>(
    tx,
    sql`select org_id as "orgId", user_id as "userId", enabled, hour, weekdays, timezone, made_for::text as "madeFor"
        from morning_brief where enabled order by org_id, user_id`,
  );
}
