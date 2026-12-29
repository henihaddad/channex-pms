import { and, eq, ne, sql, type SQL } from "drizzle-orm";
import {
  bookingTerms,
  owedMinor,
  priceMakeup,
  shortName,
  stayTotalMinor,
  type BookingRevisionPayload,
  type BookingTerms,
  type ChannelReportKind,
  type Crypto,
  type PriceMakeup,
  type RevisionDiff,
  type WayInState,
} from "@pms/core";
import * as s from "../schema/index.js";
import { CANCELLED_AT, dayThere } from "../moments.js";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { nobodyCameSql } from "./absent.js";
import { WAY_IN } from "./access.js";
import { BOOKED_AT } from "./booked-at.js";
import { WHY_BLOCKED } from "./calendar-links.js";
import { DEPOSIT_TO_GIVE_BACK } from "./deposits.js";
import { rowsOfPersonSql } from "./guest-writing.js";
import { DrizzleGuestRepository } from "./guests.js";
import { IN_CREDIT, OTHER_CHARGES, OWED, owedNow, PAID, ROOM_CHARGES } from "./money.js";
import { HOUSE_TIMES } from "./operations.js";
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
  /** One booking, in the shape of the list. */
  bookingId?: string;
  /** These bookings and no other. */
  ids?: readonly string[];
  propertyId?: string;
  groupId?: string;
  /** Guest rows: the stays of one person. */
  guestIds?: readonly string[];
  channel?: string;
  status?: string;
  mappingState?: string;
  unassigned?: boolean;
  noAccessCode?: boolean;
  q?: string;
  /** Who `q` is about, when that was looked up already (`DrizzleGuestRepository.matching`). */
  people?: readonly string[];
  limit?: number;
  offset?: number;
}

export interface ReservationRow {
  id: string;
  /** Who booked, as one of the rows of a person (spec 08 §8.12). */
  guestId: string | null;
  propertyId: string;
  propertyTitle: string;
  otaName: string | null;
  otaReservationCode: string | null;
  status: string;
  arrivalDate: string;
  departureDate: string;
  nights: number;
  currency: string;
  /** The nights, as the channel or the booking site sold them. */
  totalAmountMinor: number;
  /** Everything the stay costs the guest, whoever collects it (core `stayTotalMinor`). */
  stayTotalMinor: number;
  mappingState: string;
  /** "Ana S.": what the CSV export carries. Empty when no name is on file, or none any more. */
  guestName: string;
  /** "Ana Silva": what the list shows (the lead guest's name is on the booking already). */
  guestFullName: string;
  adults: number;
  children: number;
  unitNames: string | null;
  unassignedRooms: number;
  /** Where their way in stands (spec 08 §8.4a). */
  wayIn: WayInState;
  /** What this guest still has to pay us for the whole stay; below nothing, what is to go back. */
  balanceMinor: number;
  /** For the balance in words (core `bookingBalance`). */
  paymentCollect: string | null;
  roomChargesMinor: number;
  otherChargesMinor: number;
  paidMinor: number;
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
  cancelled_this_week: () => ({ status: "cancelled", view: "cancelled_this_week" }),
  modified_since_yesterday: () => ({ view: "modified_since_yesterday" }),
  payment_action_needed: () => ({ view: "payment_action_needed" }),
  arriving_this_week: (t) => ({ dateType: "arrival", from: t, to: shift(t, 6), status: "active" }),
  balance_due: () => ({ view: "balance_due" }),
  cancelled: () => ({ status: "cancelled" }),
};
/** The four filters the list leads with (design canvas, November 2026), each with its count. */
export const LIST_PILLS = ["arriving_this_week", "in_stay", "balance_due", "cancelled"] as const;
export type ListPill = (typeof LIST_PILLS)[number];
function shift(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Views about something that happened to a booking, not about when the guest comes. */
const LATEST_FIRST: ReadonlySet<string> = new Set([
  "cancelled",
  "cancelled_this_week",
  "modified_since_yesterday",
]);

/**
 * A virtual card `pi` with money left that nobody can charge after this week. The channel pays the
 * host through it, so one that runs out uncharged is money lost.
 */
export const CARD_RUNS_OUT = sql`(coalesce(pi.vcc_balance_minor, 1) > 0 and pi.vcc_effective_to > now() and pi.vcc_effective_to <= now() + interval '7 days')`;

/** Per room of booking `b`: expected | checked_in | checked_out | no_show. */
export const STAY_STATES = sql`coalesce((select json_agg(coalesce(ss.state, 'expected'))
  from booking_room br left join stay_state ss on ss.booking_room_id = br.id where br.booking_id = b.id), '[]'::json)`;

/** Reservation list, detail, timeline and actions (spec 08 §8.1–8.5). PII stays sealed until a `booking:read_pii` reader opens it. */
export class DrizzleReservationRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  private async where(f: ReservationFilters, today: string): Promise<SQL> {
    const view =
      f.view && SHIPPED_VIEWS[f.view]
        ? { ...SHIPPED_VIEWS[f.view]!(today), ...f, view: f.view }
        : f;
    const dateCol =
      view.dateType === "departure"
        ? sql`b.departure_date`
        : view.dateType === "booked"
          ? dayThere(BOOKED_AT)
          : sql`b.arrival_date`;
    const where = [sql`true`];
    if (view.bookingId) where.push(sql`b.id = ${view.bookingId}`);
    if (view.ids) where.push(sql`b.id = any(${uuids(view.ids)})`);
    if (view.guestIds) where.push(sql`b.guest_id = any(${uuids(view.guestIds)})`);
    if (view.propertyId) where.push(sql`b.property_id = ${view.propertyId}`);
    if (view.groupId)
      where.push(
        sql`exists (select 1 from property_group_membership m where m.property_id = b.property_id and m.group_id = ${view.groupId})`,
      );
    if (view.channel) where.push(sql`lower(b.ota_name) = lower(${view.channel})`);
    // "active": everything still happening, whatever its last revision type
    if (view.status === "active") where.push(sql`b.status <> 'cancelled'`);
    else if (view.status) where.push(sql`b.status = ${view.status}`);
    if (view.mappingState === "unmapped") where.push(sql`b.mapping_state <> 'mapped'`);
    else if (view.mappingState) where.push(sql`b.mapping_state = ${view.mappingState}`);
    if (view.dateType === "stay") {
      if (view.from) where.push(sql`b.departure_date > ${view.from}`);
      if (view.to) where.push(sql`b.arrival_date <= ${view.to}`);
    } else {
      // a stay is written down here after it was made, so most of them are ruled out by that alone
      if (view.from && view.dateType === "booked")
        where.push(sql`b.created_at >= ${view.from}::date - 1`);
      if (view.from) where.push(sql`${dateCol} >= ${view.from}`);
      if (view.to) where.push(sql`${dateCol} <= ${view.to}`);
    }
    if (view.unassigned)
      where.push(
        sql`exists (select 1 from booking_room br join property p on p.id = b.property_id where br.booking_id = b.id and br.assigned_unit_id is null and p.kind <> 'single_unit') and b.status <> 'cancelled'`,
      );
    if (view.noAccessCode)
      where.push(sql`b.status <> 'cancelled' and ${WAY_IN} in ('none', 'no_room', 'not_set')`);
    if (view.view === "same_day_changeovers")
      where.push(
        sql`exists (select 1 from turnover_task t where (t.departing_booking_id = b.id or t.arriving_booking_id = b.id) and t.is_same_day and t.state <> 'cancelled' and t.date = ${view.from ?? today})`,
      );
    if (view.view === "modified_since_yesterday")
      where.push(
        sql`b.status = 'modified' and b.updated_at >= ${shift(today, -2)}::date
          and ${dayThere(sql`b.updated_at`)} >= ${shift(today, -1)}::date`,
      );
    if (view.view === "cancelled_this_week")
      where.push(
        sql`b.updated_at >= ${shift(today, -8)}::date and ${dayThere(CANCELLED_AT)} >= ${shift(today, -7)}::date`,
      );
    // a virtual card about to lapse, a payment whose day has gone by, a guest who left owing, or one who has money to come
    if (view.view === "payment_action_needed")
      where.push(
        sql`(exists (select 1 from payment_instrument pi where pi.booking_id = b.id and ${CARD_RUNS_OUT})
          or exists (select 1 from payment_schedule ps where ps.booking_id = b.id and ps.state = 'scheduled' and ps.due_on < ${today})
          or ((b.departure_date < ${today} or b.status = 'cancelled') and ${OWED} > 0)
          or ${IN_CREDIT} or ${DEPOSIT_TO_GIVE_BACK(today)})`,
      );
    if (view.view === "balance_due") where.push(sql`${owedNow(today)} > 0`);
    if (view.q?.trim()) where.push(await this.about(view.q.trim(), view.people));
    return sql.join(where, sql` and `);
  }

  /** Which `booking b` something typed is about: a code or a part of it, who booked, or who comes along. */
  async about(q: string, known?: readonly string[]): Promise<SQL> {
    const people =
      known ?? (await new DrizzleGuestRepository(this.tx, this.orgId, this.crypto).matching(q));
    const like = `%${q.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;
    return sql`(b.ota_reservation_code ilike ${like} or b.guest_id in (select x.id from guest x where coalesce(x.same_as, x.id) in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(people)}::jsonb)))
      or exists (select 1 from booking_room br, jsonb_array_elements(br.guest_names) n where br.booking_id = b.id and concat_ws(' ', n->>'name', n->>'surname') ilike ${like}))`;
  }

  /**
   * Who is here and who comes next stands first, then those who left, the latest first. What was
   * changed or cancelled is listed by when that happened.
   */
  private order(f: ReservationFilters, today: string) {
    if (f.view && LATEST_FIRST.has(f.view)) return sql`b.updated_at desc, b.id`;
    if (f.dateType === "booked") return sql`b.created_at desc, b.id`;
    return sql`(b.departure_date >= ${today}) desc,
      case when b.departure_date >= ${today} then b.arrival_date end, b.arrival_date desc, b.id`;
  }

  async count(f: ReservationFilters, today: string): Promise<number> {
    return this.counted(await this.where(f, today));
  }

  private async counted(where: SQL): Promise<number> {
    const [count] = await rawRows<{ n: number }>(
      this.tx,
      sql`select count(*)::int as n from booking b join property p on p.id = b.property_id where ${where}`,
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
    const cond = await this.where(f, today);
    const rows = await rawRows<
      Omit<ReservationRow, "guestName" | "guestFullName" | "balanceMinor" | "stayTotalMinor"> & {
        guestNameEnc: string;
        guestSurnameEnc: string;
      }
    >(
      this.tx,
      sql`select b.id, b.guest_id as "guestId", b.property_id as "propertyId", p.title as "propertyTitle", b.ota_name as "otaName", b.ota_reservation_code as "otaReservationCode", b.status, b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate",
        (b.departure_date - b.arrival_date) as nights, b.currency, b.total_amount_minor as "totalAmountMinor", b.mapping_state as "mappingState", g.name_enc as "guestNameEnc", g.surname_enc as "guestSurnameEnc",
        coalesce((select sum((br.occupancy->>'adults')::int) from booking_room br where br.booking_id = b.id), 0)::int as adults,
        coalesce((select sum((br.occupancy->>'children')::int) from booking_room br where br.booking_id = b.id), 0)::int as children,
        (select string_agg(u.name, ', ') from booking_room br join unit u on u.id = br.assigned_unit_id where br.booking_id = b.id) as "unitNames",
        (select count(*)::int from booking_room br where br.booking_id = b.id and br.assigned_unit_id is null and p.kind <> 'single_unit') as "unassignedRooms",
        ${WAY_IN} as "wayIn",
        b.payment_collect as "paymentCollect", ${ROOM_CHARGES}::bigint as "roomChargesMinor", ${OTHER_CHARGES}::bigint as "otherChargesMinor", ${PAID}::bigint as "paidMinor",
        ${STAY_STATES} as "stayStates",
        (b.status = 'modified' and not exists (select 1 from booking_acknowledgement a where a.booking_id = b.id and a.revision_id = b.last_revision_id::text)) as unacknowledged,
        b.created_at as "createdAt", b.updated_at as "updatedAt"
        from booking b join property p on p.id = b.property_id left join guest g on g.id = b.guest_id
        where ${cond} order by ${this.order(f, today)} limit ${f.limit ?? 200} offset ${f.offset ?? 0}`,
    );
    const total = await this.counted(cond);
    const out: ReservationRow[] = [];
    for (const r of rows) {
      const { guestNameEnc, guestSurnameEnc, ...rest } = r;
      const name = guestNameEnc ? await this.crypto.open(guestNameEnc) : "";
      const surname = guestSurnameEnc ? await this.crypto.open(guestSurnameEnc) : "";
      const guestFullName = `${name} ${surname}`.trim();
      const cost = {
        status: rest.status,
        paymentCollect: rest.paymentCollect,
        totalMinor: Number(rest.totalAmountMinor),
        roomChargesMinor: Number(rest.roomChargesMinor),
        otherChargesMinor: Number(rest.otherChargesMinor),
      };
      const paidMinor = Number(rest.paidMinor);
      out.push({
        ...rest,
        totalAmountMinor: cost.totalMinor,
        stayTotalMinor: stayTotalMinor(cost),
        balanceMinor: owedMinor(cost) - paidMinor,
        roomChargesMinor: cost.roomChargesMinor,
        otherChargesMinor: cost.otherChargesMinor,
        paidMinor,
        guestName: shortName(guestFullName),
        guestFullName,
      });
    }
    return { rows: out, total };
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
      sql`select br.id, br.room_type_id as "roomTypeId", rt.title as "roomTypeTitle", br.rate_plan_id as "ratePlanId", rp.title as "ratePlanTitle", br.checkin_date::text as "checkinDate", br.checkout_date::text as "checkoutDate", br.occupancy, br.guest_names as "guestNames", br.amount_minor as "amountMinor", br.assigned_unit_id as "assignedUnitId", br.room_locked as "roomLocked", u.name as "unitName",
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
      normalised: Partial<BookingRevisionPayload>;
    }>(
      this.tx,
      sql`select r.id, r.channex_revision_id as "channexRevisionId", r.revision_type as "revisionType", r.system_id as "systemId", r.inserted_at as "insertedAt", r.received_at as "receivedAt", r.diff_from_previous as diff, exists (select 1 from booking_acknowledgement a where a.revision_id = r.channex_revision_id) as acknowledged, r.normalised
        from booking_revision r where r.booking_id = ${id} order by r.inserted_at desc, r.system_id desc`,
    );
    const guest = b.guestId
      ? (await this.tx.select().from(s.guest).where(eq(s.guest.id, b.guestId)).limit(1))[0]
      : undefined;
    // a card the processor keeps is only a reference here: there is nothing to show of it
    const instruments = await this.tx
      .select()
      .from(s.paymentInstrument)
      .where(
        and(eq(s.paymentInstrument.bookingId, id), ne(s.paymentInstrument.type, "saved_card")),
      );
    // what happened to the stay besides revisions, for the readable timeline (spec 08 §8.3)
    const events = await rawRows<ReservationDetail["events"][number]>(
      this.tx,
      sql`select * from (
          select 'form_done' as kind, pc.completed_at::text as at, null as detail from pre_checkin pc where pc.booking_id = ${id} and pc.completed_at is not null
          union all select 'code_issued', c.issued_at::text, u.name from access_credential c left join unit u on u.id = c.unit_id where c.booking_id = ${id} and c.made_by <> 'fixed'
          union all select 'code_set', c.set_at::text, u.name from access_credential c left join unit u on u.id = c.unit_id where c.booking_id = ${id} and c.made_by <> 'fixed' and c.set_at > c.issued_at
          union all select 'code_revoked', c.revoked_at::text, c.revoke_reason from access_credential c where c.booking_id = ${id} and c.revoked_at is not null and c.made_by <> 'fixed'
          union all select 'checked_in', ss.checked_in_at::text, null from stay_state ss where ss.booking_id = ${id} and ss.checked_in_at is not null
          union all select 'checked_out', ss.checked_out_at::text, null from stay_state ss where ss.booking_id = ${id} and ss.checked_out_at is not null
          union all select 'no_show', ss.updated_at::text, ss.no_show_reason from stay_state ss where ss.booking_id = ${id} and ss.state = 'no_show'
          union all select 'told_' || r.kind, r.reported_at::text, r.state from channel_report r where r.booking_id = ${id}
          union all select 'deposit_left', d.held_at::text, d.amount_minor::text from deposit d where d.booking_id = ${id} and d.held_at is not null
          union all select 'deposit_kept', d.settled_at::text, d.kept_minor::text from deposit d where d.booking_id = ${id} and d.state in ('kept', 'part_kept')
          union all select 'deposit_back', d.settled_at::text, (d.amount_minor - d.kept_minor)::text from deposit d where d.booking_id = ${id} and d.state in ('returned', 'part_kept')
          union all select 'message_sent', ar.executed_at::text, coalesce(r.name, '') from automation_run ar left join automation_rule r on r.id = ar.rule_id where ar.booking_id = ${id} and ar.state = 'sent'
        ) e order by at desc`,
    );
    const [extra] = await rawRows<{
      checkInTime: string | null;
      checkOutTime: string | null;
      agreedCheckIn: string | null;
      agreedCheckOut: string | null;
      guestStays: number;
      preCheckin: ReservationDetail["preCheckin"];
      arrivalHour: string | null;
      wishes: SealedWishes;
    }>(
      this.tx,
      sql`select (select check_in_time from policy where property_id = ${b.propertyId} limit 1) as "checkInTime",
          (select check_out_time from policy where property_id = ${b.propertyId} limit 1) as "checkOutTime",
          (select agreed_checkin from booking where id = ${id}) as "agreedCheckIn", (select agreed_checkout from booking where id = ${id}) as "agreedCheckOut",
          (select count(*)::int from booking b2 where b2.guest_id in (${rowsOfPersonSql(sql`${b.guestId}::uuid`)}) and b2.status <> 'cancelled' and not ${nobodyCameSql("b2")} and b2.arrival_date <= ${b.arrivalDate}) as "guestStays",
          (select json_build_object('completedAt', pc.completed_at, 'guests', jsonb_array_length(pc.guests), 'idOnFile', pc.id_document_ref is not null) from pre_checkin pc where pc.booking_id = ${id}) as "preCheckin",
          ${ARRIVAL_HOUR} as "arrivalHour", ${SEALED_WISHES} as wishes from booking b where b.id = ${id}`,
    );
    const said = revisions[0]?.normalised;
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
        guests: (n.rooms ?? []).reduce((a, x) => a + x.occupancy.adults + x.occupancy.children, 0),
        timelineText: describeDiff(r.diff, r.revisionType, b.currency),
      })),
      events,
      checkInTime: extra?.agreedCheckIn ?? extra?.checkInTime ?? HOUSE_TIMES.checkIn,
      checkOutTime: extra?.agreedCheckOut ?? extra?.checkOutTime ?? HOUSE_TIMES.checkOut,
      houseTimes: {
        checkIn: extra?.checkInTime ?? HOUSE_TIMES.checkIn,
        checkOut: extra?.checkOutTime ?? HOUSE_TIMES.checkOut,
      },
      agreedTimes: {
        checkIn: extra?.agreedCheckIn ?? null,
        checkOut: extra?.agreedCheckOut ?? null,
      },
      guestStays: extra?.guestStays ?? 0,
      preCheckin: extra?.preCheckin ?? null,
      arrivalHour: extra?.arrivalHour ?? null,
      wishes: await openWishes(this.crypto, extra?.wishes),
      terms: bookingTerms(said?.rooms ?? []),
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
      instruments: instruments.map((i) => ({
        id: i.id,
        type: i.type,
        cardType: i.cardType,
        maskedNumber: i.maskedNumber,
        expiry: i.expiry,
        vccBalanceMinor: i.vccBalanceMinor ?? null,
        vccEffectiveTo: i.vccEffectiveTo ?? null,
      })),
      financials: {
        roomRevenueMinor,
        makeup: priceMakeup(
          { totalMinor: Number(b.totalAmountMinor), nightsMinor: roomRevenueMinor },
          said,
        ),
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
          ${WAY_IN} as "wayIn", p.timezone, ${isoAt(sql`cr.valid_from`)} as "codeValidFrom",
          ${ROOM_CHARGES}::bigint as "roomChargesMinor", ${OTHER_CHARGES}::bigint as "otherChargesMinor", ${PAID}::bigint as "paidMinor",
          exists (select 1 from message_thread t where t.booking_id = b.id) as "hasThread"
        from booking b join property p on p.id = b.property_id left join guest g on g.id = b.guest_id
          left join pre_checkin pc on pc.booking_id = b.id
          left join lateral (select min(c.valid_from) as valid_from from access_credential c where c.booking_id = b.id and c.property_id = b.property_id and c.revoked_at is null) cr on true
        where b.status <> 'cancelled' and b.departure_date > ${today} and b.arrival_date <= ${until}
        order by b.arrival_date, (${ARRIVAL_HOUR} < '05:00') nulls last, "arrivalTime", b.id limit 300`,
    );
    const out: CheckinRow[] = [];
    for (const r of rows) {
      const { guestNameEnc, guestSurnameEnc, ...rest } = r;
      out.push({
        ...rest,
        totalAmountMinor: Number(rest.totalAmountMinor),
        roomChargesMinor: Number(rest.roomChargesMinor),
        otherChargesMinor: Number(rest.otherChargesMinor),
        paidMinor: Number(rest.paidMinor),
        wishes: await openWishes(this.crypto, rest.wishes),
        guestName:
          guestNameEnc && guestSurnameEnc
            ? `${await this.crypto.open(guestNameEnc)} ${await this.crypto.open(guestSurnameEnc)}`.trim()
            : "",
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

  async acknowledge(bookingId: string, revisionId: string, userId: string): Promise<void> {
    await this.tx
      .insert(s.bookingAcknowledgement)
      .values({ orgId: this.orgId, bookingId, revisionId, acknowledgedBy: userId })
      .onConflictDoNothing();
  }
  /**
   * Where a room's stay stands. Going back takes the time back too: a check-in that is undone
   * never happened, while the check-in under an undone check-out keeps its hour.
   */
  async setStayState(
    bookingRoomId: string,
    state: "expected" | "checked_in" | "checked_out" | "no_show",
    by: string,
    noShow: { reason?: string | undefined; feeMinor?: number | null } = {},
  ): Promise<void> {
    const [br] = await this.tx
      .select({ bookingId: s.bookingRoom.bookingId })
      .from(s.bookingRoom)
      .where(eq(s.bookingRoom.id, bookingRoomId))
      .limit(1);
    if (!br) throw new RangeError("room not found");
    const came = state === "checked_in" || state === "checked_out";
    const always = {
      state,
      updatedBy: by,
      noShowReason: state === "no_show" ? (noShow.reason ?? null) : null,
      noShowFeeMinor: state === "no_show" ? (noShow.feeMinor ?? null) : null,
    };
    await this.tx
      .insert(s.stayState)
      .values({
        orgId: this.orgId,
        bookingRoomId,
        bookingId: br.bookingId,
        ...always,
        checkedInAt: state === "checked_in" ? sql`now()` : null,
        checkedOutAt: state === "checked_out" ? sql`now()` : null,
      })
      .onConflictDoUpdate({
        target: s.stayState.bookingRoomId,
        set: {
          ...always,
          updatedAt: sql`now()`,
          checkedInAt: !came
            ? null
            : state === "checked_in"
              ? sql`coalesce(stay_state.checked_in_at, now())`
              : sql`stay_state.checked_in_at`,
          checkedOutAt: state === "checked_out" ? sql`now()` : null,
        },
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
        from booking b join property p on p.id = b.property_id left join booking_revision r on r.booking_id = b.id and r.channex_revision_id = b.last_revision_id::text where b.mapping_state <> 'mapped' and b.status <> 'cancelled' order by b.arrival_date`,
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
      from booking_room br join booking b on b.id = br.booking_id left join stay_state ss on ss.booking_room_id = br.id where b.property_id = ${propertyId} and b.status <> 'cancelled' and br.assigned_unit_id is not null and br.checkout_date > ${from} and br.checkin_date <= ${to}`,
    );
    const blocks = await rawRows<{
      unitId: string | null;
      from: string;
      to: string;
      reason: string;
    }>(
      this.tx,
      // closed for "any room" of a type means its only one, where there is just one
      sql`select coalesce(b.unit_id, one.id) as "unitId", b.date_from::text as "from", b.date_to::text as "to", ${WHY_BLOCKED} as reason
        from unit_block b left join calendar_link_entry e on e.block_id = b.id
        left join lateral (select min(u.id::text)::uuid as id from unit u where u.room_type_id = b.room_type_id and u.archived_at is null having count(*) = 1) one on true
        where b.property_id = ${propertyId} and b.cancelled_at is null and b.date_to > ${from} and b.date_from <= ${to}`,
    );
    return units.map((u) => ({
      ...u,
      stays: stays.filter((x) => x.unitId === u.unitId),
      blocks: blocks.filter((x) => x.unitId === u.unitId),
    }));
  }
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
  /** Where their way in stands (spec 08 §8.4a), and from when on their code opens. */
  wayIn: WayInState;
  codeValidFrom: string | null;
  timezone: string;
  roomChargesMinor: number;
  otherChargesMinor: number;
  paidMinor: number;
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
    /** Kept in its room: nothing moves it (spec 08 §8.4). */
    roomLocked: boolean;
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
  /**
   * Local events on the stay, newest first: form done, code issued or revoked, check-in/out, a
   * no-show, what the channel was told (its answer is the detail), the damage deposit (its amount
   * is the detail, in minor units), messages sent.
   */
  events: Array<{
    kind:
      | "form_done"
      | "code_issued"
      | "code_set"
      | "code_revoked"
      | "checked_in"
      | "checked_out"
      | "no_show"
      | `told_${ChannelReportKind}`
      | "deposit_left"
      | "deposit_kept"
      | "deposit_back"
      | "message_sent";
    at: string;
    detail: string | null;
  }>;
  /** When this guest may come in and has to be out: agreed with them, or the house times. */
  checkInTime: string;
  checkOutTime: string;
  houseTimes: { checkIn: string; checkOut: string };
  agreedTimes: { checkIn: string | null; checkOut: string | null };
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
  instruments: Array<{
    id: string;
    type: string;
    cardType: string | null;
    maskedNumber: string | null;
    expiry: string | null;
    vccBalanceMinor: number | null;
    vccEffectiveTo: string | null;
  }>;
  financials: {
    roomRevenueMinor: number;
    /** What the channel's total holds beside the nights, by name. */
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
    const delta = diff.nightsAdded.length - diff.nightsRemoved.length;
    if (delta !== 0) parts.push(`${delta > 0 ? "+" : ""}${String(delta)} nights`);
  }
  if (diff.amountChanged) parts.push(`amount changed (${currency})`);
  if (diff.arrivalHourChanged) parts.push(`Expected at ${diff.arrivalHourChanged.to}`);
  if (diff.wishesChanged) parts.push("Asks for something else");
  if (diff.datesChanged || diff.statusChanged?.to === "cancelled")
    parts.push("turnover tasks re-planned, access code rotated");
  return parts.join(" · ") || "Revision applied";
}
