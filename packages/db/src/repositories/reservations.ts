import { and, eq, sql } from "drizzle-orm";
import {
  balanceMinor,
  bookingBalance,
  bookingTerms,
  LocalDate,
  priceMakeup,
  shortName,
  type BookingRevisionPayload,
  type BookingTerms,
  type Crypto,
  type PriceMakeup,
  type RevisionDiff,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { comesSql, nobodyCameSql } from "./absent.js";
import {
  balanceSql,
  depositWaitsSql,
  dueByNowSql,
  otherChargesSql,
  paidSql,
  roomChargesSql,
  unusedSql,
} from "./booking-money.js";
import { CARD_GIVEN } from "./channel-reports.js";
import {
  ARRIVAL_HOUR,
  openHome,
  openWishes,
  SEALED_WISHES,
  type GuestHome,
  type GuestWishes,
  type SealedWishes,
} from "./told.js";

export interface ReservationFilters {
  view?: string;
  dateType?: "arrival" | "departure" | "stay" | "booked";
  from?: string;
  to?: string;
  propertyId?: string;
  groupId?: string;
  channel?: string;
  status?: string;
  mappingState?: string;
  unassigned?: boolean;
  noAccessCode?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface ReservationRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  otaName: string | null;
  otaReservationCode: string | null;
  status: string;
  arrivalDate: string;
  departureDate: string;
  nights: number;
  currency: string;
  totalAmountMinor: number;
  mappingState: string;
  /** "Ana S.": what the CSV export carries. */
  guestName: string;
  /** "Ana Silva": what the list shows (the lead guest's name is on the booking already). */
  guestFullName: string;
  adults: number;
  children: number;
  unitNames: string | null;
  unassignedRooms: number;
  credentials: number;
  /** Still owed by the guest; below zero what they have to get back. */
  balanceMinor: number;
  /** For the balance in words (core `bookingBalance`). */
  paymentCollect: string | null;
  unusedMinor: number;
  roomChargesMinor: number;
  otherChargesMinor: number;
  paidMinor: number;
  /** What is open should have been paid by now; otherwise its day is still to come. */
  dueNow: boolean;
  /** One per room: expected | checked_in | checked_out | no_show. */
  stayStates: string[];
  unacknowledged: boolean;
  createdAt: string;
  updatedAt: string;
}

export const SHIPPED_VIEWS: Record<string, (today: string) => Partial<ReservationFilters>> = {
  arrivals_today: (t) => ({ dateType: "arrival", from: t, to: t, status: "active" }),
  departures_today: (t) => ({ dateType: "departure", from: t, to: t, status: "active" }),
  in_stay: (t) => ({ dateType: "stay", from: t, to: t, status: "active" }),
  same_day_changeovers: () => ({ view: "same_day_changeovers" }),
  unassigned: () => ({ unassigned: true }),
  unmapped: () => ({ mappingState: "unmapped" }),
  no_access_code: (t) => ({ noAccessCode: true, dateType: "arrival", from: t }),
  cancelled_this_week: (t) => ({ status: "cancelled", dateType: "booked", from: shift(t, -7) }),
  modified_since_yesterday: () => ({ view: "modified_since_yesterday" }),
  payment_action_needed: () => ({ view: "payment_action_needed" }),
  arriving_this_week: (t) => ({ dateType: "arrival", from: t, to: shift(t, 6), status: "active" }),
  balance_due: () => ({ view: "balance_due" }),
  no_shows: () => ({ status: "no_show" }),
  cancelled: () => ({ status: "cancelled" }),
};
/** The four filters the list leads with (design canvas, November 2026), each with its count. */
export const LIST_PILLS = [
  "arriving_this_week",
  "in_stay",
  "payment_action_needed",
  "cancelled",
] as const;
export type ListPill = (typeof LIST_PILLS)[number];
function shift(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// for the balance in words (core `bookingBalance`): the list's columns and its "Balance due" filter
const UNUSED = unusedSql();
const ROOM_CHARGES = roomChargesSql();
const OTHER_CHARGES = otherChargesSql();
const PAID = paidSql();
/** What the guest of booking `b` owes the host. */
export const BALANCE_DUE = balanceSql();

/** Booking `b` still brings somebody here, or did. */
const HAPPENING = sql`b.status <> 'cancelled' and not ${nobodyCameSql()}`;

/**
 * A virtual card `pi` with money left that nobody can charge after this week. The channel pays the
 * host through it, so one that runs out uncharged is money lost.
 */
export const CARD_RUNS_OUT = sql`(coalesce(pi.vcc_balance_minor, 1) > 0 and pi.vcc_effective_to > now() and pi.vcc_effective_to <= now() + interval '7 days')`;

export interface GuestShortName {
  first: string;
  short: string;
  /** As the channel gave it, or null. */
  language: string | null;
}

/** Reservation list, detail, timeline and actions (spec 08 §8.1–8.5). PII stays sealed until a `booking:read_pii` reader opens it. */
export class DrizzleReservationRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  /** The filters with what the chosen view stands for. */
  private meant(f: ReservationFilters, today: string): ReservationFilters {
    return f.view && SHIPPED_VIEWS[f.view]
      ? { ...SHIPPED_VIEWS[f.view]!(today), ...f, view: f.view }
      : f;
  }

  /**
   * What comes next first: today's stays and the coming ones by arrival, then those that are over,
   * the latest first. Somebody who looks by booking date reads the newest bookings first.
   */
  private order(f: ReservationFilters, today: string) {
    if (this.meant(f, today).dateType === "booked") return sql`b.created_at desc, b.id`;
    const coming = sql`b.departure_date >= ${today}::date`;
    return sql`(${coming}) desc, case when ${coming} then b.arrival_date end, b.arrival_date desc, b.id`;
  }

  private where(f: ReservationFilters, today: string) {
    const view = this.meant(f, today);
    const dateCol =
      view.dateType === "departure"
        ? sql`b.departure_date`
        : view.dateType === "booked"
          ? sql`b.created_at::date`
          : sql`b.arrival_date`;
    const where = [sql`true`];
    if (view.propertyId) where.push(sql`b.property_id = ${view.propertyId}`);
    if (view.groupId)
      where.push(
        sql`exists (select 1 from property_group_membership m where m.property_id = b.property_id and m.group_id = ${view.groupId})`,
      );
    if (view.channel) where.push(sql`lower(b.ota_name) = lower(${view.channel})`);
    // "active": everything still happening, whatever its last revision type
    if (view.status === "active") where.push(HAPPENING);
    // a room of it at least: the other one may be asleep upstairs
    else if (view.status === "no_show")
      where.push(
        sql`exists (select 1 from stay_state ns where ns.booking_id = b.id and ns.state = 'no_show')`,
      );
    else if (view.status) where.push(sql`b.status = ${view.status}`);
    if (view.mappingState === "unmapped") where.push(sql`b.mapping_state <> 'mapped'`);
    else if (view.mappingState) where.push(sql`b.mapping_state = ${view.mappingState}`);
    if (view.dateType === "stay") {
      if (view.from) where.push(sql`b.departure_date > ${view.from}`);
      if (view.to) where.push(sql`b.arrival_date <= ${view.to}`);
    } else {
      if (view.from) where.push(sql`${dateCol} >= ${view.from}`);
      if (view.to) where.push(sql`${dateCol} <= ${view.to}`);
    }
    if (view.unassigned)
      where.push(
        sql`exists (select 1 from booking_room br join property p on p.id = b.property_id where br.booking_id = b.id and br.assigned_unit_id is null and p.kind <> 'single_unit' and ${comesSql()}) and b.status <> 'cancelled'`,
      );
    if (view.noAccessCode)
      where.push(
        sql`not exists (select 1 from access_credential c where c.booking_id = b.id and c.revoked_at is null) and ${HAPPENING}`,
      );
    if (view.view === "same_day_changeovers")
      where.push(
        sql`exists (select 1 from turnover_task t where (t.departing_booking_id = b.id or t.arriving_booking_id = b.id) and t.is_same_day and t.state <> 'cancelled' and t.date = ${view.from ?? today})`,
      );
    if (view.view === "modified_since_yesterday")
      where.push(sql`b.status = 'modified' and b.updated_at >= ${shift(today, -1)}::date`);
    if (view.view === "payment_action_needed")
      where.push(
        sql`(exists (select 1 from payment_instrument pi where pi.booking_id = b.id and ${CARD_RUNS_OUT}) or (${BALANCE_DUE} > 0 and ${dueByNowSql(today)}) or (${BALANCE_DUE} < 0 and b.payment_collect is distinct from 'ota') or ${depositWaitsSql(today)})`,
      );
    if (view.view === "balance_due") where.push(sql`${BALANCE_DUE} > 0`);
    if (view.q)
      where.push(
        sql`(b.ota_reservation_code ilike ${"%" + view.q + "%"} or g.dedupe_hash = ${this.crypto.sha256Hex(view.q.toLowerCase())} or exists (select 1 from booking_room br where br.booking_id = b.id and br.guest_names::text ilike ${"%" + view.q + "%"}))`,
      );
    return sql.join(where, sql` and `);
  }

  async count(f: ReservationFilters, today: string): Promise<number> {
    const [count] = await rawRows<{ n: number }>(
      this.tx,
      sql`select count(*)::int as n from booking b join property p on p.id = b.property_id left join guest g on g.id = b.guest_id where ${this.where(f, today)}`,
    );
    return count?.n ?? 0;
  }

  /** The list's filter pills with their counts. */
  async pillCounts(today: string): Promise<Record<ListPill, number>> {
    const out = {} as Record<ListPill, number>;
    for (const v of LIST_PILLS) out[v] = await this.count({ view: v }, today);
    return out;
  }

  async list(
    f: ReservationFilters,
    today: string,
  ): Promise<{ rows: ReservationRow[]; total: number }> {
    const cond = this.where(f, today);
    const rows = await rawRows<
      Omit<ReservationRow, "guestName" | "guestFullName" | "balanceMinor"> & {
        guestNameEnc: string;
        guestSurnameEnc: string;
      }
    >(
      this.tx,
      sql`select b.id, b.property_id as "propertyId", p.title as "propertyTitle", b.ota_name as "otaName", b.ota_reservation_code as "otaReservationCode", b.status, b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate",
        (b.departure_date - b.arrival_date) as nights, b.currency, b.total_amount_minor as "totalAmountMinor", b.mapping_state as "mappingState", g.name_enc as "guestNameEnc", g.surname_enc as "guestSurnameEnc",
        coalesce((select sum((br.occupancy->>'adults')::int) from booking_room br where br.booking_id = b.id), 0)::int as adults,
        coalesce((select sum((br.occupancy->>'children')::int) from booking_room br where br.booking_id = b.id), 0)::int as children,
        (select string_agg(u.name, ', ') from booking_room br join unit u on u.id = br.assigned_unit_id where br.booking_id = b.id) as "unitNames",
        (select count(*)::int from booking_room br where br.booking_id = b.id and br.assigned_unit_id is null and p.kind <> 'single_unit' and ${comesSql()}) as "unassignedRooms",
        (select count(*)::int from access_credential c where c.booking_id = b.id and c.revoked_at is null) as credentials,
        b.payment_collect as "paymentCollect", ${UNUSED}::bigint as "unusedMinor", ${ROOM_CHARGES}::bigint as "roomChargesMinor", ${OTHER_CHARGES}::bigint as "otherChargesMinor", ${PAID}::bigint as "paidMinor", ${dueByNowSql(today)} as "dueNow",
        coalesce((select json_agg(coalesce(ss.state, 'expected')) from booking_room br left join stay_state ss on ss.booking_room_id = br.id where br.booking_id = b.id), '[]'::json) as "stayStates",
        (b.status = 'modified' and not exists (select 1 from booking_acknowledgement a where a.booking_id = b.id and a.revision_id = b.last_revision_id::text)) as unacknowledged,
        b.created_at as "createdAt", b.updated_at as "updatedAt"
        from booking b join property p on p.id = b.property_id left join guest g on g.id = b.guest_id
        where ${cond} order by ${this.order(f, today)} limit ${f.limit ?? 200} offset ${f.offset ?? 0}`,
    );
    const total = await this.count(f, today);
    const out: ReservationRow[] = [];
    for (const r of rows) {
      const { guestNameEnc, guestSurnameEnc, ...rest } = r;
      const charged = {
        unusedMinor: Number(rest.unusedMinor),
        roomChargesMinor: Number(rest.roomChargesMinor),
        otherChargesMinor: Number(rest.otherChargesMinor),
        paidMinor: Number(rest.paidMinor),
      };
      const name = guestNameEnc ? await this.crypto.open(guestNameEnc) : "";
      const surname = guestSurnameEnc ? await this.crypto.open(guestSurnameEnc) : "";
      out.push({
        ...rest,
        ...charged,
        balanceMinor: balanceMinor(
          bookingBalance({ ...rest, ...charged, totalMinor: Number(rest.totalAmountMinor) }),
        ),
        guestName: guestNameEnc ? shortName(name, surname) : "—",
        guestFullName: guestNameEnc ? `${name} ${surname}`.trim() : "—",
      });
    }
    return { rows: out, total };
  }

  /** "Ana S." and what to call the guest, by booking id: for a line that is about their stay. */
  async shortNames(bookingIds: readonly string[]): Promise<Map<string, GuestShortName>> {
    if (bookingIds.length === 0) return new Map();
    const rows = await rawRows<{
      id: string;
      name: string;
      surname: string | null;
      language: string | null;
    }>(
      this.tx,
      sql`select b.id, g.name_enc as name, g.surname_enc as surname, g.language from booking b join guest g on g.id = b.guest_id
        where b.id in (${sql.join(
          bookingIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}) and g.name_enc is not null`,
    );
    const out = new Map<string, GuestShortName>();
    for (const r of rows) {
      const first = await this.crypto.open(r.name);
      const last = r.surname ? await this.crypto.open(r.surname) : "";
      out.set(r.id, {
        first,
        short: shortName(first, last),
        language: r.language,
      });
    }
    return out;
  }

  async detail(id: string): Promise<ReservationDetail | null> {
    const [b] = await this.tx.select().from(s.booking).where(eq(s.booking.id, id)).limit(1);
    if (!b) return null;
    const [p] = await this.tx
      .select({ title: s.property.title, kind: s.property.kind, timezone: s.property.timezone })
      .from(s.property)
      .where(eq(s.property.id, b.propertyId))
      .limit(1);
    const rooms = await rawRows<ReservationDetail["rooms"][number]>(
      this.tx,
      sql`select br.id, br.room_type_id as "roomTypeId", rt.title as "roomTypeTitle", br.rate_plan_id as "ratePlanId", rp.title as "ratePlanTitle", br.checkin_date::text as "checkinDate", br.checkout_date::text as "checkoutDate", br.occupancy, br.guest_names as "guestNames", br.amount_minor as "amountMinor", br.assigned_unit_id as "assignedUnitId", u.name as "unitName",
        coalesce(ss.state, 'expected') as "stayState", rt.max_occupancy as "maxOccupancy",
        (select json_agg(json_build_object('date', d.date, 'amountMinor', d.amount_minor) order by d.date) from booking_room_day d where d.booking_room_id = br.id) as days
        from booking_room br left join room_type rt on rt.id = br.room_type_id left join rate_plan rp on rp.id = br.rate_plan_id left join unit u on u.id = br.assigned_unit_id left join stay_state ss on ss.booking_room_id = br.id
        where br.booking_id = ${id} order by br.checkin_date`,
    );
    const revisions = await rawRows<{
      id: string;
      channexRevisionId: string;
      revisionType: string;
      systemId: string;
      insertedAt: string;
      receivedAt: string;
      diff: RevisionDiff | null;
      acknowledged: boolean;
      normalised: Record<string, unknown>;
    }>(
      this.tx,
      sql`select r.id, r.channex_revision_id as "channexRevisionId", r.revision_type as "revisionType", r.system_id as "systemId", r.inserted_at as "insertedAt", r.received_at as "receivedAt", r.diff_from_previous as diff, exists (select 1 from booking_acknowledgement a where a.revision_id = r.channex_revision_id) as acknowledged, r.normalised
        from booking_revision r where r.booking_id = ${id} order by r.inserted_at desc, r.system_id desc`,
    );
    const guest = b.guestId
      ? (await this.tx.select().from(s.guest).where(eq(s.guest.id, b.guestId)).limit(1))[0]
      : undefined;
    // cards that came with the booking; the one a guest let us keep belongs to the Money card
    const instruments = await rawRows<ReservationDetail["instruments"][number]>(
      this.tx,
      sql`select i.id, i.type, i.card_type as "cardType", i.masked_number as "maskedNumber", i.expiry, i.vcc_balance_minor as "vccBalanceMinor", i.vcc_effective_to::text as "vccEffectiveTo",
          coalesce(${CARD_GIVEN} <= (select max(cr.told_at) from channel_report cr where cr.booking_id = i.booking_id and cr.kind = 'invalid_card'), false) as refused
        from payment_instrument i where i.booking_id = ${id} and i.customer_ref is null order by ${CARD_GIVEN} desc, i.id desc`,
    );
    // what happened to the stay besides revisions, for the readable timeline (spec 08 §8.3)
    const events = await rawRows<ReservationDetail["events"][number]>(
      this.tx,
      sql`select * from (
          select 'form_done' as kind, pc.completed_at::text as at, null as detail, null::float8 as "amountMinor", false as "byStaff" from pre_checkin pc where pc.booking_id = ${id} and pc.completed_at is not null
          union all select 'code_issued', c.issued_at::text, c.type, null, coalesce(c.issued_by, '') !~ '^(booking_engine|system:|$)' from access_credential c where c.booking_id = ${id}
          union all select 'code_revoked', c.revoked_at::text, c.type, null, coalesce(c.revoke_reason, '') !~ '^(booking cancelled|dates changed|stay moved|did not arrive|over)$' from access_credential c where c.booking_id = ${id} and c.revoked_at is not null
          union all select 'checked_in', ss.checked_in_at::text, null, null, true from stay_state ss where ss.booking_id = ${id} and ss.checked_in_at is not null
          union all select 'checked_out', ss.checked_out_at::text, null, null, true from stay_state ss where ss.booking_id = ${id} and ss.checked_out_at is not null
          union all select said.kind, said.at::text, case when (select count(*) from booking_room x where x.booking_id = ${id}) > 1 then coalesce(u.name, rt.title) end, null,
              said.kind = 'no_show' or ss.updated_by is not null
            from stay_state ss join booking_room br on br.id = ss.booking_room_id left join unit u on u.id = br.assigned_unit_id left join room_type rt on rt.id = br.room_type_id
              cross join lateral (values ('no_show', ss.no_show_at), ('expected_again', ss.expected_again_at)) said(kind, at)
            where ss.booking_id = ${id} and said.at is not null
          union all select case cr.kind when 'no_show' then 'told_no_show' when 'invalid_card' then 'told_bad_card' else 'told_card_ends_it' end, cr.told_at::text, null, null, cr.asked_by is not null
            from channel_report cr where cr.booking_id = ${id} and cr.told_at is not null
          union all select 'card_came', ${CARD_GIVEN}::text, null, null, false from payment_instrument i where i.booking_id = ${id} and i.customer_ref is null
            and ${CARD_GIVEN} > (select min(cr.told_at) from channel_report cr where cr.booking_id = ${id} and cr.kind = 'invalid_card')
          union all select 'message_sent', ar.executed_at::text, coalesce(r.name, ''), null, false from automation_run ar left join automation_rule r on r.id = ar.rule_id where ar.booking_id = ${id} and ar.state = 'sent'
          union all select case q.kind when 'notice' then 'told_of_charge' when 'deposit' then 'asked_deposit' else 'asked_to_pay' end, q.created_at::text, null, q.amount_minor::float8, q.created_by is not null from payment_request q where q.booking_id = ${id}
          union all select case when pm.amount_minor > 0 then 'paid' else 'gave_back' end, pm.received_at::text, pm.method, abs(pm.amount_minor)::float8, pm.provider_ref is null
            from payment pm join folio f on f.id = pm.folio_id where f.booking_id = ${id} and ((pm.state = 'captured' and pm.amount_minor > 0) or (pm.state = 'refunded' and pm.amount_minor < 0))
          union all select 'card_refused', x.created_at::text, x.failure, x.amount_minor::float8, x.source = 'staff' from payment_attempt x where x.booking_id = ${id} and x.state = 'failed'
          union all select 'deposit_left', d.held_at::text, d.how, d.amount_minor::float8, d.how = 'cash' from deposit d where d.booking_id = ${id} and d.held_at is not null
          union all select case when d.kept_minor > 0 then 'deposit_kept' else 'deposit_back' end, d.settled_at::text, d.reason, (case when d.kept_minor > 0 then d.kept_minor else d.amount_minor end)::float8, true
            from deposit d where d.booking_id = ${id} and d.state in ('returned', 'kept', 'part_kept') and d.settled_at is not null
        ) e order by at desc`,
    );
    const [extra] = await rawRows<{
      checkInTime: string | null;
      checkOutTime: string | null;
      guestStays: number;
      preCheckin: ReservationDetail["preCheckin"];
      arrivalHour: string | null;
      wishes: SealedWishes;
    }>(
      this.tx,
      sql`select (select check_in_time from policy where property_id = ${b.propertyId} limit 1) as "checkInTime",
          (select check_out_time from policy where property_id = ${b.propertyId} limit 1) as "checkOutTime",
          (select count(*)::int from booking b2 where ${b.guestId}::uuid is not null and b2.guest_id = ${b.guestId} and b2.status <> 'cancelled' and not ${nobodyCameSql("b2")} and b2.arrival_date <= ${b.arrivalDate}) as "guestStays",
          (select json_build_object('completedAt', pc.completed_at, 'guests', jsonb_array_length(pc.guests), 'idOnFile', pc.id_document_ref is not null) from pre_checkin pc where pc.booking_id = ${id}) as "preCheckin",
          ${ARRIVAL_HOUR} as "arrivalHour", ${SEALED_WISHES} as wishes from booking b where b.id = ${id}`,
    );
    const booked = revisions[0]?.normalised as Partial<BookingRevisionPayload> | undefined;
    const roomRevenueMinor = rooms.reduce((a, r) => a + Number(r.amountMinor), 0);
    return {
      id: b.id,
      propertyId: b.propertyId,
      propertyTitle: p?.title ?? "",
      propertyKind: p?.kind ?? "single_unit",
      timezone: p?.timezone ?? "UTC",
      channexBookingId: b.channexBookingId,
      otaName: b.otaName,
      otaReservationCode: b.otaReservationCode,
      status: b.status,
      arrivalDate: b.arrivalDate,
      departureDate: b.departureDate,
      currency: b.currency,
      totalAmountMinor: b.totalAmountMinor,
      otaCommissionMinor: b.otaCommissionMinor,
      paymentCollect: b.paymentCollect,
      paymentType: b.paymentType,
      mappingState: b.mappingState,
      lastRevisionId: b.lastRevisionId,
      rooms: rooms.map((r) => ({ ...r, days: r.days ?? [] })),
      revisions: revisions.map(({ normalised: n, ...r }) => ({
        ...r,
        amountMinor: Number(n.amount ?? 0),
        guests: ((n.rooms as BookingRevisionPayload["rooms"] | undefined) ?? []).reduce(
          (a, x) => a + x.occupancy.adults + x.occupancy.children,
          0,
        ),
        timelineText: describeDiff(r.diff, r.revisionType, b.currency),
      })),
      events,
      checkInTime: extra?.checkInTime ?? "15:00",
      checkOutTime: extra?.checkOutTime ?? "11:00",
      guestStays: extra?.guestStays ?? 0,
      preCheckin: extra?.preCheckin ?? null,
      arrivalHour: extra?.arrivalHour ?? null,
      wishes: await openWishes(this.crypto, extra?.wishes),
      terms: bookingTerms(booked?.rooms ?? []),
      guest: guest
        ? {
            id: guest.id,
            country: guest.country,
            language: guest.language,
            hasEmail: Boolean(guest.emailEnc),
            hasPhone: Boolean(guest.phoneEnc),
            hasAddress: Boolean(b.addressEnc),
          }
        : null,
      instruments,
      financials: {
        roomRevenueMinor,
        makeup: priceMakeup({
          totalMinor: b.totalAmountMinor,
          nightsMinor: roomRevenueMinor,
          services: booked?.services ?? [],
          taxes: booked?.taxes ?? [],
        }),
        otaCommissionMinor: b.otaCommissionMinor ?? 0,
      },
      unacknowledged:
        b.status === "modified" &&
        !revisions.find((r) => r.channexRevisionId === b.lastRevisionId)?.acknowledged,
    };
  }

  /** Guest PII, opened only for a `booking:read_pii` reader; every call is audited by the wrapper. */
  async guestPii(
    guestId: string,
  ): Promise<{ name: string; surname: string; email: string | null; phone: string | null } | null> {
    const [g] = await this.tx.select().from(s.guest).where(eq(s.guest.id, guestId)).limit(1);
    if (!g) return null;
    return {
      name: await this.crypto.open(g.nameEnc),
      surname: await this.crypto.open(g.surnameEnc),
      email: g.emailEnc ? await this.crypto.open(g.emailEnc) : null,
      phone: g.phoneEnc ? await this.crypto.open(g.phoneEnc) : null,
    };
  }

  /** The address and the company a guest gave for this stay; opened like their contact details. */
  async guestHome(bookingId: string): Promise<GuestHome> {
    const [b] = await this.tx
      .select({ sealed: s.booking.addressEnc })
      .from(s.booking)
      .where(eq(s.booking.id, bookingId))
      .limit(1);
    return openHome(this.crypto, b?.sealed ?? null);
  }

  /** What the guests of these stays asked for, for those who asked for anything. */
  async wishesOf(bookingIds: readonly string[]): Promise<Map<string, GuestWishes>> {
    const out = new Map<string, GuestWishes>();
    if (bookingIds.length === 0) return out;
    const rows = await rawRows<{ id: string; wishes: SealedWishes }>(
      this.tx,
      sql`select b.id, ${SEALED_WISHES} as wishes from booking b where b.id in (${sql.join(
        bookingIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
    for (const { id, wishes } of rows) {
      const open = await openWishes(this.crypto, wishes);
      if (open.booking.length + open.form.length > 0) out.set(id, open);
    }
    return out;
  }

  /**
   * The online check-in board (spec 10 §10.6): who arrives in the next `days` days or is in house,
   * how far their check-in form is, the money, and the door code. Lead guest names are opened
   * for the list as everywhere else under `booking:read`; nothing else.
   */
  async checkinBoard(today: string, days: number): Promise<CheckinRow[]> {
    const until = shift(today, days - 1);
    const rows = await rawRows<
      Omit<CheckinRow, "guestName" | "wishes"> & {
        guestNameEnc: string | null;
        guestSurnameEnc: string | null;
        wishes: SealedWishes;
      }
    >(
      this.tx,
      sql`select b.id, b.property_id as "propertyId", p.title as "propertyTitle", p.kind as "propertyKind", b.ota_name as "otaName", b.status,
          b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate", b.currency, b.total_amount_minor as "totalAmountMinor", b.payment_collect as "paymentCollect",
          g.name_enc as "guestNameEnc", g.surname_enc as "guestSurnameEnc", (g.email_enc is not null) as "hasEmail", g.language as "guestLanguage",
          coalesce((select sum((br.occupancy->>'adults')::int + (br.occupancy->>'children')::int) from booking_room br where br.booking_id = b.id), 0)::int as "guestsExpected",
          pc.completed_at::text as "formCompletedAt", coalesce(jsonb_array_length(pc.guests), 0)::int as "guestsListed", (pc.id_document_ref is not null) as "idOnFile", ${ARRIVAL_HOUR} as "arrivalTime", ${SEALED_WISHES} as wishes,
          cr.value_masked as "codeMasked", cr.valid_from::text as "codeValidFrom", cr.delivery_state as "codeDelivery",
          ${UNUSED}::bigint as "unusedMinor", ${ROOM_CHARGES}::bigint as "roomChargesMinor", ${OTHER_CHARGES}::bigint as "otherChargesMinor", ${PAID}::bigint as "paidMinor", ${dueByNowSql(today)} as "dueNow",
          exists (select 1 from message_thread t where t.booking_id = b.id) as "hasThread"
        from booking b join property p on p.id = b.property_id left join guest g on g.id = b.guest_id
          left join pre_checkin pc on pc.booking_id = b.id
          left join lateral (select c.value_masked, c.valid_from, c.delivery_state from access_credential c where c.booking_id = b.id and c.revoked_at is null order by c.issued_at desc limit 1) cr on true
        where ${HAPPENING} and b.departure_date > ${today} and b.arrival_date <= ${until}
        order by b.arrival_date, "arrivalTime" nulls last, b.id limit 300`,
    );
    const out: CheckinRow[] = [];
    for (const r of rows) {
      const { guestNameEnc, guestSurnameEnc, ...rest } = r;
      out.push({
        ...rest,
        totalAmountMinor: Number(rest.totalAmountMinor),
        unusedMinor: Number(rest.unusedMinor),
        roomChargesMinor: Number(rest.roomChargesMinor),
        otherChargesMinor: Number(rest.otherChargesMinor),
        paidMinor: Number(rest.paidMinor),
        wishes: await openWishes(this.crypto, rest.wishes),
        guestName:
          guestNameEnc && guestSurnameEnc
            ? `${await this.crypto.open(guestNameEnc)} ${await this.crypto.open(guestSurnameEnc)}`.trim()
            : "—",
      });
    }
    return out;
  }

  /**
   * Every guest with what the guest list shows (design canvas, November 2026): stays,
   * properties, lifetime value per currency, channels, what is happening now, marketing consent
   * and pinned notes. Names are opened as on the reservation list; contact details stay sealed.
   */
  async guestList(today: string): Promise<GuestListRow[]> {
    const rows = await rawRows<
      Omit<GuestListRow, "name"> & { nameEnc: string; surnameEnc: string }
    >(
      this.tx,
      sql`select g.id, g.name_enc as "nameEnc", g.surname_enc as "surnameEnc", g.country, g.language,
          (g.email_enc is not null) as "hasEmail", (g.phone_enc is not null) as "hasPhone",
          (select count(*)::int from booking b where b.guest_id = g.id and b.status <> 'cancelled') as stays,
          coalesce((select json_agg(distinct p.title) from booking b join property p on p.id = b.property_id where b.guest_id = g.id and b.status <> 'cancelled'), '[]'::json) as properties,
          coalesce((select json_agg(x) from (select b.currency, sum(b.total_amount_minor)::bigint as "amountMinor" from booking b where b.guest_id = g.id and b.status <> 'cancelled' group by b.currency) x), '[]'::json) as value,
          coalesce((select json_agg(distinct b.ota_name) from booking b where b.guest_id = g.id and b.status <> 'cancelled'), '[]'::json) as channels,
          (select b.id from booking b where b.guest_id = g.id and b.status <> 'cancelled' and b.arrival_date <= ${today} and b.departure_date > ${today} limit 1) as "inHouseBookingId",
          (select min(b.arrival_date)::text from booking b where b.guest_id = g.id and b.status <> 'cancelled' and b.arrival_date > ${today}) as "nextArrival",
          (select r.rating from review r join booking b on b.id = r.booking_id where b.guest_id = g.id order by r.inserted_at desc limit 1) as "lastRating",
          (select n.body from note n join booking b on b.id = n.subject_id where n.subject_type = 'booking' and n.pinned and b.guest_id = g.id order by n.created_at desc limit 1) as "pinnedNote",
          exists (select 1 from booking_hold h join booking b on b.id = h.booking_id where b.guest_id = g.id and h.consent_marketing) as consent,
          exists (select 1 from booking d join booking o on o.guest_id = d.guest_id
            where d.guest_id = g.id and d.status <> 'cancelled' and o.status <> 'cancelled'
              and lower(coalesce(d.ota_name, '')) in ('direct', 'staff', 'phone', 'walk_in')
              and lower(coalesce(o.ota_name, '')) not in ('direct', 'staff', 'phone', 'walk_in')
              and d.created_at::date >= o.departure_date) as "directAfterOta",
          (select b.id from booking b where b.guest_id = g.id order by b.arrival_date desc limit 1) as "lastBookingId",
          g.created_at as "createdAt"
        from guest g where g.erased_at is null order by g.created_at desc limit 2000`,
    );
    const out: GuestListRow[] = [];
    for (const r of rows) {
      const { nameEnc, surnameEnc, ...rest } = r;
      out.push({
        ...rest,
        value: rest.value.map((v) => ({
          currency: v.currency,
          amountMinor: Number(v.amountMinor),
        })),
        channels: rest.channels.filter(Boolean),
        name: `${await this.crypto.open(nameEnc)} ${await this.crypto.open(surnameEnc)}`.trim(),
      });
    }
    return out;
  }

  /** Enabled before-arrival messages by property (null: every property), for "Reminders scheduled". */
  async beforeArrivalRules(): Promise<Array<{ id: string; propertyIds: string[] | null }>> {
    const rows = await rawRows<{ id: string; conditions: Record<string, unknown> }>(
      this.tx,
      sql`select id, conditions from automation_rule where enabled and trigger = 'before_arrival'`,
    );
    return rows.map((r) => {
      const ids = r.conditions.propertyIds;
      return {
        id: r.id,
        propertyIds: Array.isArray(ids) && ids.length > 0 ? (ids as string[]) : null,
      };
    });
  }

  /**
   * Returning guests whose name or email contains `q` (accents and case ignored). Names are
   * sealed, so this opens them in memory for the most recent guests; callers hold
   * `booking:read_pii` and are audited.
   */
  async findGuests(
    q: string,
    limit: number,
  ): Promise<
    Array<{
      guestId: string;
      name: string;
      surname: string;
      email: string | null;
      phone: string | null;
      language: string | null;
      country: string | null;
      stays: number;
    }>
  > {
    const fold = (x: string) =>
      x
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase()
        .trim();
    const needle = fold(q);
    if (needle.length < 2) return [];
    const rows = await rawRows<{
      id: string;
      name_enc: string;
      surname_enc: string;
      email_enc: string | null;
      phone_enc: string | null;
      language: string | null;
      country: string | null;
      stays: number;
    }>(
      this.tx,
      sql`select g.id, g.name_enc, g.surname_enc, g.email_enc, g.phone_enc, g.language, g.country,
          (select count(*)::int from booking b where b.guest_id = g.id and b.status <> 'cancelled') as stays
        from guest g where g.erased_at is null order by g.created_at desc limit 2000`,
    );
    const out = [];
    for (const r of rows) {
      const name = await this.crypto.open(r.name_enc);
      const surname = await this.crypto.open(r.surname_enc);
      const email = r.email_enc ? await this.crypto.open(r.email_enc) : null;
      if (!fold(`${name} ${surname}`).includes(needle) && !fold(email ?? "").includes(needle))
        continue;
      out.push({
        guestId: r.id,
        name,
        surname,
        email,
        phone: r.phone_enc ? await this.crypto.open(r.phone_enc) : null,
        language: r.language,
        country: r.country,
        stays: r.stays,
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  async acknowledge(bookingId: string, revisionId: string, userId: string): Promise<void> {
    await this.tx
      .insert(s.bookingAcknowledgement)
      .values({ orgId: this.orgId, bookingId, revisionId, acknowledgedBy: userId })
      .onConflictDoNothing();
  }
  async assignUnit(bookingRoomId: string, unitId: string | null): Promise<void> {
    await this.tx
      .update(s.bookingRoom)
      .set({ assignedUnitId: unitId })
      .where(eq(s.bookingRoom.id, bookingRoomId));
  }
  /**
   * Checks a room in or out. One that is a no-show by now stays one: it is taken back first
   * (`writeAbsence`), because its nights may be somebody else's.
   */
  async setStayState(
    bookingRoomId: string,
    state: "expected" | "checked_in" | "checked_out",
    by: string,
  ): Promise<void> {
    const [br] = await this.tx
      .select({ bookingId: s.bookingRoom.bookingId })
      .from(s.bookingRoom)
      .where(eq(s.bookingRoom.id, bookingRoomId))
      .limit(1);
    if (!br) throw new RangeError("room not found");
    await this.tx
      .insert(s.stayState)
      .values({
        orgId: this.orgId,
        bookingRoomId,
        bookingId: br.bookingId,
        state,
        updatedBy: by,
        ...(state === "checked_in" ? { checkedInAt: sql`now()` } : {}),
        ...(state === "checked_out" ? { checkedOutAt: sql`now()` } : {}),
      })
      .onConflictDoUpdate({
        target: s.stayState.bookingRoomId,
        set: {
          state,
          updatedBy: by,
          updatedAt: sql`now()`,
          ...(state === "checked_in" ? { checkedInAt: sql`now()` } : {}),
          ...(state === "checked_out" ? { checkedOutAt: sql`now()` } : {}),
        },
        setWhere: sql`${s.stayState.state} <> 'no_show'`,
      });
  }
  /** Mapping resolution queue (spec 08 §8.5): unmapped bookings with the OTA codes and ranked suggestions. */
  async unmappedQueue(): Promise<
    Array<{
      id: string;
      propertyId: string;
      propertyTitle: string;
      otaName: string | null;
      otaReservationCode: string | null;
      arrivalDate: string;
      departureDate: string;
      mappingState: string;
      rooms: Array<{
        id: string;
        roomTypeId: string | null;
        ratePlanId: string | null;
        otaRoomCode: string | null;
        otaRateCode: string | null;
      }>;
      suggestions: Array<{
        roomTypeId: string;
        roomTypeTitle: string;
        ratePlanId: string;
        ratePlanTitle: string;
      }>;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      propertyId: string;
      propertyTitle: string;
      otaName: string | null;
      otaReservationCode: string | null;
      arrivalDate: string;
      departureDate: string;
      mappingState: string;
      rooms: Array<{
        id: string;
        roomTypeId: string | null;
        ratePlanId: string | null;
        otaRoomCode: string | null;
        otaRateCode: string | null;
      }>;
    }>(
      this.tx,
      sql`select b.id, b.property_id as "propertyId", p.title as "propertyTitle", b.ota_name as "otaName", b.ota_reservation_code as "otaReservationCode", b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate", b.mapping_state as "mappingState",
        (select json_agg(json_build_object('id', br.id, 'roomTypeId', br.room_type_id, 'ratePlanId', br.rate_plan_id,
            'otaRoomCode', coalesce(r.normalised->'rooms'->br.nth->'meta'->>'roomTypeCode', r.raw_payload->'attributes'->'rooms'->br.nth->'meta'->>'room_type_code'),
            'otaRateCode', coalesce(r.normalised->'rooms'->br.nth->'meta'->>'ratePlanCode', r.raw_payload->'attributes'->'rooms'->br.nth->'meta'->>'rate_plan_code')) order by br.id)
          from (select x.*, (row_number() over (order by x.id) - 1)::int as nth from booking_room x where x.booking_id = b.id) br) as rooms
        from booking b join property p on p.id = b.property_id left join booking_revision r on r.channex_revision_id = b.last_revision_id::text where b.mapping_state <> 'mapped' and b.status <> 'cancelled' order by b.arrival_date`,
    );
    const out = [];
    for (const r of rows) {
      const suggestions = await rawRows<{
        roomTypeId: string;
        roomTypeTitle: string;
        ratePlanId: string;
        ratePlanTitle: string;
      }>(
        this.tx,
        sql`select rt.id as "roomTypeId", rt.title as "roomTypeTitle", rp.id as "ratePlanId", rp.title as "ratePlanTitle" from rate_plan rp join room_type rt on rt.id = rp.room_type_id where rp.property_id = ${r.propertyId} and rp.archived_at is null order by (rp.parent_rate_plan_id is not null), rt.title, rp.title limit 10`,
      );
      out.push({ ...r, rooms: r.rooms ?? [], suggestions });
    }
    return out;
  }
  /** A person says which room and rate an unmapped booking is about; it holds through later changes (BK-9). */
  async resolveMapping(
    bookingId: string,
    roomTypeId: string,
    ratePlanId: string,
    by: string | null = null,
  ): Promise<void> {
    await this.tx.execute(sql`
      update booking_room br set room_type_id = ${roomTypeId}, rate_plan_id = ${ratePlanId},
        placement = case when br.room_type_id is null then jsonb_build_object(
          'channelRoomTypeId', null, 'channelPropertyId', b.property_id, 'by', ${by}::text, 'at', now()) else br.placement end
      from booking b where b.id = br.booking_id and br.booking_id = ${bookingId}
        and (br.room_type_id is null or br.rate_plan_id is null)`);
    await this.tx.execute(
      sql`update booking_room_day d set room_type_id = ${roomTypeId} from booking_room br where br.id = d.booking_room_id and br.booking_id = ${bookingId} and d.room_type_id is null`,
    );
    await this.tx
      .update(s.booking)
      .set({ mappingState: "mapped", updatedAt: sql`now()` })
      .where(eq(s.booking.id, bookingId));
  }
  async savedViews(
    userId: string,
    surface: string,
  ): Promise<Array<{ id: string; name: string; filters: Record<string, unknown> }>> {
    const rows = await this.tx
      .select()
      .from(s.savedView)
      .where(and(eq(s.savedView.userId, userId), eq(s.savedView.surface, surface)));
    return rows.map((r) => ({ id: r.id, name: r.name, filters: r.filters }));
  }
  async saveView(
    id: string,
    userId: string,
    surface: string,
    name: string,
    filters: Record<string, unknown>,
  ): Promise<void> {
    await this.tx
      .insert(s.savedView)
      .values({ id, orgId: this.orgId, userId, surface, name, filters });
  }
  /** Room rack for hotel-kind properties (spec 08 §8.10): units × dates with occupancy state. */
  async roomRack(
    propertyId: string,
    from: string,
    to: string,
  ): Promise<
    Array<{
      unitId: string;
      unitName: string;
      status: string;
      stays: Array<{ bookingId: string; from: string; to: string; state: string; guest: string }>;
      blocks: Array<{ from: string; to: string; reason: string }>;
    }>
  > {
    const units = await rawRows<{ unitId: string; unitName: string; status: string }>(
      this.tx,
      sql`select id as "unitId", name as "unitName", status from unit where property_id = ${propertyId} and archived_at is null order by name`,
    );
    const stays = await rawRows<{
      unitId: string;
      bookingId: string;
      from: string;
      to: string;
      state: string;
      guest: string;
    }>(
      this.tx,
      sql`select br.assigned_unit_id as "unitId", b.id as "bookingId", br.checkin_date::text as "from", br.checkout_date::text as "to", coalesce(ss.state, 'expected') as state, coalesce(br.guest_names->0->>'surname', '') as guest
      from booking_room br join booking b on b.id = br.booking_id left join stay_state ss on ss.booking_room_id = br.id where b.property_id = ${propertyId} and b.status <> 'cancelled' and ${comesSql()} and br.assigned_unit_id is not null and br.checkout_date > ${from} and br.checkin_date <= ${to}`,
    );
    const blocks = await rawRows<{
      unitId: string | null;
      from: string;
      to: string;
      reason: string;
    }>(
      this.tx,
      sql`select unit_id as "unitId", date_from::text as "from", date_to::text as "to", reason from unit_block where property_id = ${propertyId} and cancelled_at is null and date_to > ${from} and date_from <= ${to}`,
    );
    return units.map((u) => ({
      ...u,
      stays: stays.filter((x) => x.unitId === u.unitId),
      blocks: blocks.filter((x) => x.unitId === u.unitId),
    }));
  }
}

export interface GuestListRow {
  id: string;
  name: string;
  country: string | null;
  language: string | null;
  hasEmail: boolean;
  hasPhone: boolean;
  stays: number;
  properties: string[];
  /** Lifetime value per currency, non-cancelled stays. */
  value: Array<{ currency: string; amountMinor: number }>;
  /** Channex `ota_name`s the guest booked through. */
  channels: string[];
  inHouseBookingId: string | null;
  nextArrival: string | null;
  lastRating: number | null;
  /** The latest pinned note on any of the guest's bookings: the guest is flagged. */
  pinnedNote: string | null;
  /** Ticked "keep me posted" on a direct booking. */
  consent: boolean;
  /** Booked direct after a stay that came through a channel. */
  directAfterOta: boolean;
  /** The most recent booking, for the link from the list. */
  lastBookingId: string | null;
  createdAt: string;
}

export interface CheckinRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  propertyKind: string;
  otaName: string | null;
  status: string;
  arrivalDate: string;
  departureDate: string;
  currency: string;
  totalAmountMinor: number;
  paymentCollect: string | null;
  guestName: string;
  hasEmail: boolean;
  guestLanguage: string | null;
  guestsExpected: number;
  formCompletedAt: string | null;
  guestsListed: number;
  idOnFile: boolean;
  /** When they said they come, "HH:MM". */
  arrivalTime: string | null;
  wishes: GuestWishes;
  codeMasked: string | null;
  codeValidFrom: string | null;
  codeDelivery: string | null;
  unusedMinor: number;
  roomChargesMinor: number;
  otherChargesMinor: number;
  paidMinor: number;
  /** What is open should have been paid by now. */
  dueNow: boolean;
  hasThread: boolean;
}

export interface ReservationDetail {
  id: string;
  propertyId: string;
  propertyTitle: string;
  propertyKind: string;
  timezone: string;
  channexBookingId: string;
  otaName: string | null;
  otaReservationCode: string | null;
  status: string;
  arrivalDate: string;
  departureDate: string;
  currency: string;
  totalAmountMinor: number;
  otaCommissionMinor: number | null;
  /** Channex `payment_collect` / `payment_type`; null when the channel did not say. */
  paymentCollect: string | null;
  paymentType: string | null;
  mappingState: string;
  lastRevisionId: string | null;
  rooms: Array<{
    id: string;
    roomTypeId: string | null;
    roomTypeTitle: string | null;
    ratePlanId: string | null;
    ratePlanTitle: string | null;
    checkinDate: string;
    checkoutDate: string;
    occupancy: { adults: number; children: number; infants: number; ages?: number[] };
    guestNames: Array<{ name: string; surname: string }>;
    amountMinor: number;
    assignedUnitId: string | null;
    unitName: string | null;
    stayState: string;
    maxOccupancy: number | null;
    days: Array<{ date: string; amountMinor: number }>;
  }>;
  revisions: Array<{
    id: string;
    channexRevisionId: string;
    revisionType: string;
    systemId: string;
    insertedAt: string;
    receivedAt: string;
    diff: RevisionDiff | null;
    acknowledged: boolean;
    timelineText: string;
    /** The booking's total and party size as this revision stated them. */
    amountMinor: number;
    guests: number;
  }>;
  /** Local events on the stay, newest first: the form, codes, check-in and out, messages, money. */
  events: Array<{
    kind:
      | "form_done"
      | "code_issued"
      | "code_revoked"
      | "checked_in"
      | "checked_out"
      | "no_show"
      | "expected_again"
      | "told_no_show"
      | "told_bad_card"
      | "told_card_ends_it"
      | "card_came"
      | "message_sent"
      | "asked_to_pay"
      | "told_of_charge"
      | "asked_deposit"
      | "paid"
      | "gave_back"
      | "card_refused"
      | "deposit_left"
      | "deposit_kept"
      | "deposit_back";
    at: string;
    detail: string | null;
    /** For what moved or asked for money; always above zero. */
    amountMinor: number | null;
    /** Somebody here did it; otherwise the guest, or it went by itself. */
    byStaff: boolean;
  }>;
  checkInTime: string;
  checkOutTime: string;
  /** This guest's stays up to and including this one ("2nd stay"). */
  guestStays: number;
  preCheckin: { completedAt: string | null; guests: number; idOnFile: boolean } | null;
  /** When they are expected, "HH:MM": said last by the channel, by the guest or by somebody here. */
  arrivalHour: string | null;
  wishes: GuestWishes;
  terms: BookingTerms;
  guest: {
    id: string;
    country: string | null;
    language: string | null;
    hasEmail: boolean;
    hasPhone: boolean;
    /** The address or the company they gave for this stay. */
    hasAddress: boolean;
  } | null;
  /** The cards that came with the booking, the newest first. */
  instruments: Array<{
    id: string;
    type: string;
    cardType: string | null;
    maskedNumber: string | null;
    expiry: string | null;
    vccBalanceMinor: number | null;
    vccEffectiveTo: string | null;
    /** The channel was told that it does not work (spec 05 BK-13). */
    refused: boolean;
  }>;
  financials: {
    roomRevenueMinor: number;
    /** What the total holds beside the nights, and what the channel says about taxes. */
    makeup: PriceMakeup;
    otaCommissionMinor: number;
  };
  unacknowledged: boolean;
}

/** RES-4 / spec 08 §8.3: a human-readable diff line. */
export function describeDiff(diff: RevisionDiff | null, type: string, currency: string): string {
  if (!diff || diff.first)
    return type === "cancelled" ? "Cancelled on arrival" : "Booking received";
  const parts: string[] = [];
  if (diff.statusChanged && diff.statusChanged.to !== "modified")
    parts.push(`Status ${diff.statusChanged.from ?? "—"} → ${diff.statusChanged.to}`);
  if (diff.datesChanged?.from) {
    const f = diff.datesChanged.from;
    const t = diff.datesChanged.to;
    if (f.arrival !== t.arrival) parts.push(`Arrival ${f.arrival} → ${t.arrival}`);
    if (f.departure !== t.departure) parts.push(`Departure ${f.departure} → ${t.departure}`);
    const nights = (stay: { arrival: string; departure: string }) =>
      LocalDate.parse(stay.arrival).daysUntil(LocalDate.parse(stay.departure));
    const delta = nights(t) - nights(f);
    if (delta !== 0) parts.push(`${delta > 0 ? "+" : ""}${String(delta)} nights`);
  }
  if (diff.amountChanged) parts.push(`amount changed (${currency})`);
  if (diff.arrivalHourChanged) parts.push(`Expected at ${diff.arrivalHourChanged.to}`);
  if (diff.wishesChanged) parts.push("Asks for something else");
  if (diff.datesChanged || diff.statusChanged?.to === "cancelled")
    parts.push("turnover tasks re-planned, access code rotated");
  return parts.join(" · ") || "Revision applied";
}
