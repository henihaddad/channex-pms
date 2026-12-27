import { AUTOMATED_RATE_SOURCES } from "@pms/core";
import { sql } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";
import { HOUSE_TIMES } from "./operations.js";

/** What Today says about a stay beside its name: rooms, hours, cleaning, code, form (spec 11 §11.2a). */
export interface StayDetail {
  bookingId: string;
  /** Per room, as booked. `unit` is null where the place has a single unit, or none is chosen yet. */
  rooms: Array<{ id: string; unit: string | null; state: string }>;
  /** "HH:MM" agreed with the guest, else the house time. */
  checkIn: string;
  checkOut: string;
  agreedIn: boolean;
  agreedOut: boolean;
  /** The hour the guest wrote in the check-in form. */
  saidArrival: string | null;
  formDone: boolean;
  code: "sent" | "made" | null;
  /** The clean between the guest before and this one, when it is on this very day. */
  clean: { state: string; who: string | null; from: string; to: string } | null;
  threadId: string | null;
}

/** A night with at least half the rooms of a type still free, and what it asks for them. */
export interface EmptyNight {
  ratePlanId: string;
  roomTypeId: string;
  propertyId: string;
  date: string;
  free: number;
  units: number;
  rateMinor: number;
}

/** A repair nobody has yet. */
export interface LoneRepair {
  id: string;
  propertyId: string;
  propertyTitle: string;
  unitName: string | null;
  category: string;
  severity: string;
  description: string;
  reportedVia: string;
  createdAt: string;
}

/** The day in figures, read off the bookings themselves so they are never a rollup behind. */
export interface TodayNumbers {
  arrivals: number;
  /** Arrivals whose guests have filled in the check-in form. */
  formsDone: number;
  departures: number;
  /** Places one guest leaves and the next one reaches today. */
  changeovers: number;
  /** Tonight first, then the nights after it: rooms sold of the rooms that can be sold. */
  nights: Array<{ date: string; sold: number; rooms: number }>;
  /** What tonight's rooms bring and what they brought a week ago, a line per currency, largest first. */
  revenue: Array<{ currency: string; minor: number; lastWeekMinor: number }>;
  /** When a channel last took a push from us; null before the first. */
  lastSyncAt: string | null;
  /** The city, when every place is in the same one. */
  city: string | null;
  /** Whether there has ever been a booking: until then Today is the first-run checklist. */
  anyBooking: boolean;
}

/** The last thing that happened to a booking. */
export interface BookingChange {
  bookingId: string;
  what: "new" | "modified" | "cancelled";
  /** When the guest did it, as the channel tells it. */
  at: string;
  /** The dates before, when it is the dates that changed. */
  was: { arrival: string; departure: string } | null;
}

/** What waits for somebody on a page of its own. */
export interface WaitingElsewhere {
  payouts: {
    count: number;
    first: { owner: string; amountMinor: number; currency: string; reason: string | null } | null;
  };
  statements: {
    count: number;
    first: {
      id: string;
      owner: string;
      netDueMinor: number | null;
      currency: string;
      from: string;
    } | null;
  };
  disputes: number;
  /** Changes a channel has not been told we have, after a quarter of an hour. */
  unacked: number;
  /** Virtual cards that stop working within a week. */
  expiringCards: number;
}

/** Ways a night gets its price without anybody deciding it, or by taking a decision back. */
const NOT_A_NEW_PRICE = [
  ...AUTOMATED_RATE_SOURCES.filter((s) => s !== "smart_pricing"),
  "undo",
] as const;

/** What the Today page asks across the whole portfolio (spec 11 §11.2a). */
export class DrizzleTodayRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** The numbers at the top of Today, and how full the coming nights are. */
  async numbers(today: string, nights = 7): Promise<TodayNumbers> {
    const [c] = await rawRows<Omit<TodayNumbers, "nights" | "revenue">>(
      this.tx,
      sql`select
          (count(*) filter (where b.arrival_date = ${today}))::int as arrivals,
          (count(*) filter (where b.arrival_date = ${today} and exists (select 1 from pre_checkin pc where pc.booking_id = b.id and pc.completed_at is not null)))::int as "formsDone",
          (count(*) filter (where b.departure_date = ${today}))::int as departures,
          (select count(*) from turnover_task t where t.org_id = ${this.orgId} and t.date = ${today} and t.is_same_day and t.cancelled_at is null)::int as changeovers,
          greatest((select max(synced_at) from rate_day where org_id = ${this.orgId}), (select max(synced_at) from availability_day where org_id = ${this.orgId}))::text as "lastSyncAt",
          (select case when count(distinct nullif(address->>'city', '')) = 1 then max(address->>'city') end from property where org_id = ${this.orgId} and archived_at is null) as city,
          exists (select 1 from booking where org_id = ${this.orgId}) as "anyBooking"
        from booking b where b.org_id = ${this.orgId} and b.status <> 'cancelled' and (b.arrival_date = ${today} or b.departure_date = ${today})`,
    );
    const full = await rawRows<TodayNumbers["nights"][number]>(
      this.tx,
      sql`with d as (select generate_series(${today}::date, ${today}::date + ${nights}::int - 1, interval '1 day')::date as date),
        inventory as (
          select coalesce(sum(rt.count_of_rooms), 0)::int as n from room_type rt join property p on p.id = rt.property_id
          where p.org_id = ${this.orgId} and p.archived_at is null and rt.archived_at is null),
        sold as (
          select x.date, count(*)::int as n from booking_room_day x join booking_room br on br.id = x.booking_room_id join booking b on b.id = br.booking_id
          where b.org_id = ${this.orgId} and b.status <> 'cancelled' and x.status = 'confirmed'
            and x.date >= ${today} and x.date < ${today}::date + ${nights}::int
          group by 1),
        shut as (
          select d.date, count(*)::int as n from unit_block ub join d on d.date >= ub.date_from and d.date < ub.date_to
          where ub.org_id = ${this.orgId} and ub.cancelled_at is null and ub.reduces_availability and ub.reason in ('maintenance', 'renovation')
          group by 1)
        select d.date::text as date, coalesce(sold.n, 0) as sold, greatest(0, inventory.n - coalesce(shut.n, 0)) as rooms
        from d cross join inventory left join sold on sold.date = d.date left join shut on shut.date = d.date order by d.date`,
    );
    const revenue = await rawRows<{ currency: string; minor: string; last: string }>(
      this.tx,
      sql`select b.currency, coalesce(sum(x.amount_minor) filter (where x.date = ${today}), 0)::text as minor,
          coalesce(sum(x.amount_minor) filter (where x.date = ${today}::date - 7), 0)::text as last
        from booking_room_day x join booking_room br on br.id = x.booking_room_id join booking b on b.id = br.booking_id
        where b.org_id = ${this.orgId} and b.status <> 'cancelled' and x.status = 'confirmed' and x.date in (${today}::date, ${today}::date - 7)
        group by b.currency order by sum(x.amount_minor) filter (where x.date = ${today}) desc nulls last`,
    );
    return {
      arrivals: c?.arrivals ?? 0,
      formsDone: c?.formsDone ?? 0,
      departures: c?.departures ?? 0,
      changeovers: c?.changeovers ?? 0,
      lastSyncAt: c?.lastSyncAt ?? null,
      city: c?.city ?? null,
      anyBooking: c?.anyBooking ?? false,
      nights: full,
      revenue: revenue.map((r) => ({
        currency: r.currency,
        minor: Number(r.minor),
        lastWeekMinor: Number(r.last),
      })),
    };
  }

  /**
   * Bookings made, changed or cancelled from the day `since` on, the latest first. It goes by when
   * the guest did it: a channel connected today brings a year of bookings, and none of them is news.
   */
  async changes(since: string, limit = 8): Promise<BookingChange[]> {
    return rawRows<BookingChange & Record<string, unknown>>(
      this.tx,
      sql`select * from (
          select distinct on (r.booking_id) r.booking_id as "bookingId", r.revision_type as what, r.inserted_at as at,
            case when r.revision_type = 'modified' and jsonb_typeof(r.diff_from_previous->'datesChanged'->'from') = 'object' then r.diff_from_previous->'datesChanged'->'from' end as was
          from booking_revision r where r.org_id = ${this.orgId} and r.inserted_at >= ${since}
          order by r.booking_id, r.inserted_at desc) x
        order by x.at desc limit ${limit}`,
    );
  }

  /** What Today can only point to: money to owners, statements, cards, changes a channel waits for. */
  async elsewhere(): Promise<WaitingElsewhere> {
    const [c] = await rawRows<{
      payouts: number;
      statements: number;
      disputes: number;
      unacked: number;
      cards: number;
    }>(
      this.tx,
      sql`select
        (select count(*) from owner_payout where org_id = ${this.orgId} and state = 'failed')::int as payouts,
        (select count(*) from owner_statement where org_id = ${this.orgId} and state = 'draft')::int as statements,
        (select count(*) from owner_statement where org_id = ${this.orgId} and dispute_state = 'open')::int as disputes,
        (select count(*) from booking_revision where org_id = ${this.orgId} and acked_at is null and received_at < now() - interval '15 minutes')::int as unacked,
        (select count(*) from payment_instrument where org_id = ${this.orgId} and vcc_effective_to is not null and vcc_effective_to < now() + interval '7 days' and vcc_effective_to > now())::int as cards`,
    );
    const [payout] = await rawRows<{
      owner: string;
      amount: string;
      currency: string;
      reason: string | null;
    }>(
      this.tx,
      sql`select o.name as owner, op.amount_minor::text as amount, op.currency, op.failure_reason as reason
        from owner_payout op join owner o on o.id = op.owner_id
        where op.org_id = ${this.orgId} and op.state = 'failed' order by op.updated_at desc limit 1`,
    );
    const [statement] = await rawRows<{
      id: string;
      owner: string;
      net: string | null;
      currency: string;
      from: string;
    }>(
      this.tx,
      sql`select st.id, o.name as owner, (st.totals->>'netDue') as net, st.currency, st.period_from::text as "from"
        from owner_statement st join owner o on o.id = st.owner_id
        where st.org_id = ${this.orgId} and st.state = 'draft' order by st.period_from desc limit 1`,
    );
    return {
      payouts: {
        count: c?.payouts ?? 0,
        first: payout
          ? {
              owner: payout.owner,
              amountMinor: Number(payout.amount),
              currency: payout.currency,
              reason: payout.reason,
            }
          : null,
      },
      statements: {
        count: c?.statements ?? 0,
        first: statement
          ? {
              id: statement.id,
              owner: statement.owner,
              netDueMinor: statement.net === null ? null : Number(statement.net),
              currency: statement.currency,
              from: statement.from,
            }
          : null,
      },
      disputes: c?.disputes ?? 0,
      unacked: c?.unacked ?? 0,
      expiringCards: c?.cards ?? 0,
    };
  }

  async stays(bookingIds: readonly string[], date: string): Promise<Map<string, StayDetail>> {
    if (bookingIds.length === 0) return new Map();
    const rows = await rawRows<StayDetail>(
      this.tx,
      sql`select b.id as "bookingId",
          coalesce(b.agreed_checkin, pol.check_in_time, ${HOUSE_TIMES.checkIn}) as "checkIn",
          coalesce(b.agreed_checkout, pol.check_out_time, ${HOUSE_TIMES.checkOut}) as "checkOut",
          b.agreed_checkin is not null as "agreedIn", b.agreed_checkout is not null as "agreedOut",
          pc.arrival_time as "saidArrival", coalesce(pc.completed_at is not null, false) as "formDone",
          (select case when bool_or(ac.delivery_state = 'delivered') then 'sent' when count(*) > 0 then 'made' end
             from access_credential ac where ac.booking_id = b.id and ac.revoked_at is null) as code,
          coalesce((select json_agg(json_build_object('id', br.id,
              'unit', case when u.is_system_managed then null else u.name end,
              'state', coalesce(ss.state, 'expected')) order by br.id)
             from booking_room br left join unit u on u.id = br.assigned_unit_id
             left join stay_state ss on ss.booking_room_id = br.id where br.booking_id = b.id), '[]'::json) as rooms,
          (select json_build_object('state', t.state, 'who', usr.name, 'from', t.window_from, 'to', t.window_to)
             from turnover_task t left join "user" usr on usr.id = t.assignee_id
             where t.date = ${date} and t.state <> 'cancelled' and t.type in ('changeover', 'departure')
               and (t.arriving_booking_id = b.id or t.departing_booking_id = b.id)
             order by (t.arriving_booking_id = b.id) desc nulls last, t.id limit 1) as clean,
          (select mt.id from message_thread mt where mt.booking_id = b.id order by mt.last_message_at desc nulls last limit 1) as "threadId"
        from booking b
        left join pre_checkin pc on pc.booking_id = b.id
        left join lateral (select check_in_time, check_out_time from policy where property_id = b.property_id order by id limit 1) pol on true
        where b.org_id = ${this.orgId} and b.id in (${sql.join(
          bookingIds.map((id) => sql`${id}`),
          sql`, `,
        )})`,
    );
    return new Map(
      rows.map((r) => [
        r.bookingId,
        { ...r, checkIn: r.checkIn.slice(0, 5), checkOut: r.checkOut.slice(0, 5) },
      ]),
    );
  }

  /**
   * The nights that still want a guest, from `from` up to but not including `to`: at least half of
   * a room type free, on sale, with a price. Places on autopilot are left out, it is on them
   * already, and so is a night somebody priced in the last day: a new price needs time to sell.
   */
  async emptyNights(from: string, to: string, nowIso: string): Promise<EmptyNight[]> {
    const rows = await rawRows<Omit<EmptyNight, "rateMinor"> & { rate: string | number }>(
      this.tx,
      sql`with d as (select generate_series(${from}::date, ${to}::date - 1, interval '1 day')::date as date),
        plan as (
          select distinct on (rt.id) rp.id, rt.id as room_type_id, rt.count_of_rooms as units, p.id as property_id
          from rate_plan rp join room_type rt on rt.id = rp.room_type_id and rt.archived_at is null
          join property p on p.id = rp.property_id and p.archived_at is null and p.state <> 'archived'
          left join smart_pricing sp on sp.rate_plan_id = rp.id
          where rp.org_id = ${this.orgId} and rp.archived_at is null and rp.parent_rate_plan_id is null
            and coalesce(sp.mode, 'off') <> 'autopilot'
          order by rt.id, rp.created_at, rp.id),
        sold as (
          select x.room_type_id, x.date, count(*)::int as n from booking_room_day x
          join booking_room br on br.id = x.booking_room_id join booking b on b.id = br.booking_id
          where b.org_id = ${this.orgId} and x.date >= ${from} and x.date < ${to} and x.status = 'confirmed' and b.status <> 'cancelled'
          group by 1, 2),
        blocked as (
          select ub.room_type_id, d.date, count(*)::int as n from unit_block ub join d on d.date >= ub.date_from and d.date < ub.date_to
          where ub.org_id = ${this.orgId} and ub.cancelled_at is null and ub.reduces_availability group by 1, 2)
        select plan.id as "ratePlanId", plan.room_type_id as "roomTypeId", plan.property_id as "propertyId", d.date::text as date,
          plan.units, plan.units - coalesce(sold.n, 0) - coalesce(blocked.n, 0) as free, (rd.values->>'rate')::bigint as rate
        from plan cross join d
        join rate_day rd on rd.rate_plan_id = plan.id and rd.date = d.date
        left join sold on sold.room_type_id = plan.room_type_id and sold.date = d.date
        left join blocked on blocked.room_type_id = plan.room_type_id and blocked.date = d.date
        where (rd.values->>'rate') is not null and not coalesce((rd.values->>'stopSell')::boolean, false)
          and not (rd.updated_at > ${nowIso}::timestamptz - interval '1 day' and rd.source not in (${sql.join(
            NOT_A_NEW_PRICE.map((x) => sql`${x}`),
            sql`, `,
          )}))
          and plan.units - coalesce(sold.n, 0) - coalesce(blocked.n, 0) > 0
          and (plan.units - coalesce(sold.n, 0) - coalesce(blocked.n, 0)) * 2 >= plan.units
        order by plan.property_id, plan.room_type_id, d.date`,
    );
    return rows.map(({ rate, ...r }) => ({ ...r, rateMinor: Number(rate) }));
  }

  /** Places where a stay that starts before `to` has no room yet, and the last night such a stay sleeps. */
  async roomless(
    from: string,
    to: string,
  ): Promise<Array<{ propertyId: string; propertyTitle: string; stays: number; through: string }>> {
    return rawRows(
      this.tx,
      sql`select p.id as "propertyId", p.title as "propertyTitle", count(*)::int as stays, max(br.checkout_date)::text as through
        from booking b join booking_room br on br.booking_id = b.id join property p on p.id = b.property_id
        left join stay_state ss on ss.booking_room_id = br.id
        where b.org_id = ${this.orgId} and b.status <> 'cancelled' and p.archived_at is null
          and br.assigned_unit_id is null and br.room_type_id is not null
          and br.checkin_date < ${to} and br.checkout_date > ${from} and coalesce(ss.state, 'expected') <> 'no_show'
          and (select count(*) from unit u where u.room_type_id = br.room_type_id and u.archived_at is null) > 1
        group by p.id, p.title order by p.title`,
    );
  }

  /** Places with nights a channel refused, or shows differently from us. */
  async brokenNights(): Promise<
    Array<{ propertyId: string; propertyTitle: string; refused: number; different: number }>
  > {
    return rawRows(
      this.tx,
      sql`select p.id as "propertyId", p.title as "propertyTitle",
          (count(*) filter (where x.sync_state = 'failed'))::int as refused, (count(*) filter (where x.sync_state = 'conflicted'))::int as different
        from (select property_id, sync_state from rate_day where org_id = ${this.orgId} and sync_state in ('failed', 'conflicted')
              union all select property_id, sync_state from availability_day where org_id = ${this.orgId} and sync_state in ('failed', 'conflicted')) x
        join property p on p.id = x.property_id and p.archived_at is null
        group by p.id, p.title order by p.title`,
    );
  }

  /** Repairs that cannot wait, or that a guest is waiting for, and that nobody has. */
  async loneRepairs(limit = 5): Promise<LoneRepair[]> {
    return rawRows<LoneRepair & Record<string, unknown>>(
      this.tx,
      sql`select i.id, i.property_id as "propertyId", p.title as "propertyTitle", case when u.is_system_managed then null else u.name end as "unitName",
          i.category, i.severity, i.description, i.reported_via as "reportedVia", i.created_at::text as "createdAt"
        from maintenance_issue i join property p on p.id = i.property_id left join unit u on u.id = i.unit_id
        where i.org_id = ${this.orgId} and i.state = 'open' and i.assignee_id is null and i.vendor is null
          and (i.severity in ('urgent', 'high') or i.reported_via = 'guest')
        order by case i.severity when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, i.created_at limit ${limit}`,
    );
  }

  /** Give a repair to a person, or back to nobody. Only one that is still open, or still theirs. */
  async giveRepair(
    issueId: string,
    to: string | null,
    from: string | null,
  ): Promise<{ propertyId: string } | null> {
    const [r] = await rawRows<{ propertyId: string }>(
      this.tx,
      sql`update maintenance_issue set assignee_id = ${to}::uuid, state = ${to === null ? "open" : "assigned"}
        where id = ${issueId} and org_id = ${this.orgId} and assignee_id is not distinct from ${from}::uuid
          and state = ${from === null ? "open" : "assigned"}
        returning property_id as "propertyId"`,
    );
    return r ?? null;
  }
}
