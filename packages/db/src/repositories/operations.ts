import { and, asc, eq, inArray, isNull, notInArray, sql, type SQL } from "drizzle-orm";
import {
  Id,
  isClean,
  LocalDate,
  planTurnovers,
  reconcileTasks,
  takenBy,
  transitionTask,
  cleanMinutes,
  type CleanedBefore,
  type CleaningJob,
  type ExistingTask,
  type GuestsThere,
  type PlannedTask,
  type Stay,
  type TaskState,
  type TaskType,
} from "@pms/core";
import * as s from "../schema/index.js";
import type { NoteReaders } from "../schema/operations.js";
import { dayThere, todayThere } from "../moments.js";
import { ACTING_USER, ASKED_BY, chunks, isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { cleanPhotos, type CleanPhoto } from "./clean-photos.js";
import { DrizzleCleaningRepository, LETS_CLEAN, WHOLE_MINUTES } from "./cleaning.js";
import { loadSharing } from "./inventory.js";
import { SPENT_ELSEWHERE } from "./moves.js";
import { askNews } from "./outbox.js";
import { ARRIVAL_HOUR } from "./told.js";

/** An issue as the operations board lists it: open ones first, then those closed this week. */
export interface RecentIssue {
  id: string;
  description: string;
  propertyTitle: string;
  unitName: string | null;
  category: string;
  state: string;
  /** The day it was reported, as it was at the listing. */
  createdOn: string;
  assigneeName: string | null;
  reportedVia: string;
}

/** Somebody who said that they cannot do a clean (CLN-5). */
export interface SaidNo {
  by: string;
  /** Null when they are gone. */
  name: string | null;
  at: string;
  why: string | null;
}

/** When each thing was said about a clean, and by whom where it was somebody else (OPS-20). */
export interface CleanStory {
  acceptedAt: string | null;
  startedAt: string | null;
  doneAt: string | null;
  /** Null as well when whoever has it said so, and for a key. */
  doneBy: string | null;
  inspectedAt: string | null;
  cancelledAt: string | null;
  /** Somebody said that no clean is needed; otherwise the bookings did. */
  skipped: boolean;
  skippedBy: string | null;
}

export interface TaskRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  unitId: string;
  unitName: string;
  date: string;
  type: string;
  windowFrom: string;
  windowTo: string;
  isSameDay: boolean;
  state: TaskState;
  assigneeId: string | null;
  assigneeName: string | null;
  crewId: string | null;
  departingBookingId: string | null;
  arrivingBookingId: string | null;
  /** The first day from the clean on that somebody is booked into this room; null when nobody is. */
  nextArrival: string | null;
  arrivalTime: string | null;
  /** When those guests said they come, "HH:MM"; null while others are still in the room. */
  expectedAt: string | null;
  /** What the team told the cleaners about the two stays it is between (OPS-19). */
  told: Array<{ id: string; body: string; about: "next" | "last" }>;
  escalatedLevel: string | null;
  lastChange: string | null;
  progress: Array<{ key: string; done: boolean; photoRef?: string }>;
  /** What was photographed there, the first one taken first (OPS-8). */
  photos: CleanPhoto[];
  notes: string | null;
  /** Who said that they cannot, the last one first. */
  declined: SaidNo[];
  /** Who added it by hand; null for what the bookings plan. */
  addedBy: string | null;
  /** Minutes the whole place takes: what the length of any clean there follows from (OPS-13). */
  wholeMinutes: number;
  address: Record<string, string>;
  lat: string | null;
  lng: string | null;
}

const degrees = (v: string | null): number | null => {
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};
/** A clean as the planner sees it: where, from when, by when, and how long it takes. */
export const cleaningJob = (t: TaskRow): CleaningJob => ({
  id: t.id,
  date: t.date,
  propertyId: t.propertyId,
  unitId: t.unitId,
  windowFrom: t.windowFrom,
  windowTo: t.windowTo,
  minutes: cleanMinutes(t.type, t.wholeMinutes),
  town: t.address["city"]?.trim() || null,
  lat: degrees(t.lat),
  lng: degrees(t.lng),
  declined: t.declined.map((d) => d.by),
});

/** When a stay starts and ends on its days, "HH:MM": the house times unless the guest agreed others. */
export interface StayTimes {
  checkIn: string;
  checkOut: string;
  house: { checkIn: string; checkOut: string };
  agreed: { checkIn: string | null; checkOut: string | null };
}

/** A note as it stands: what its undo puts back. */
export type NoteRow = typeof s.note.$inferSelect;
export interface NoteView {
  id: string;
  body: string;
  pinned: boolean;
  readers: NoteReaders;
  /** Whoever wrote it; null once they are gone. */
  author: string | null;
  createdAt: string;
}

/** The house times of a property without a policy yet, the same as the policy table's defaults. */
export const HOUSE_TIMES = { checkIn: "15:00", checkOut: "11:00" } as const;

/** Who said no to a clean, by name; nothing is looked up where nobody did. */
const SAID_NO = sql`(select coalesce(jsonb_agg(jsonb_build_object('by', x.n->>'by', 'name', du.name, 'at', x.n->>'at', 'why', x.n->>'why') order by x.n->>'at' desc), '[]'::jsonb)
  from jsonb_array_elements(t.declined) as x(n) left join "user" du on du.id = (x.n->>'by')::uuid)`;
/** What was said by everybody but one person: they say something else now. */
const saidByOthers = (who: SQL) =>
  sql`(select coalesce(jsonb_agg(x.n order by x.n->>'at'), '[]'::jsonb) from jsonb_array_elements(turnover_task.declined) as x(n) where x.n->>'by' <> ${who}::text)`;

/**
 * Who sleeps next, from the day of the clean on, in the unit `u` of a task `t`: in this very room, in
 * the only one there is, or in the same rooms sold through another listing (spec 06 §6.2a). An owner
 * and a guest of a linked site come as well. Of a hotel room nobody was given yet nothing is said.
 */
const NEXT_STAY = sql`(select b.id, x.comes, b.agreed_checkin, ${ARRIVAL_HOUR} as expected
  from (
    select br.id as room, br.booking_id, br.checkin_date as comes from booking_room br
      where br.assigned_unit_id = t.unit_id and br.checkin_date >= t.date
    union all
    select br.id, br.booking_id, br.checkin_date from booking n join booking_room br on br.booking_id = n.id
      where u.is_system_managed and n.property_id = t.property_id and n.arrival_date >= t.date and br.assigned_unit_id is null
    union all
    select br.id, br.booking_id, br.checkin_date from booking_room br where br.booking_id = t.arriving_booking_id and br.checkin_date >= t.date
    union all
    select br.id, br.booking_id, br.checkin_date from room_type own
      join room_type_part p on (p.whole_id = own.id and own.count_of_rooms = 1) or (p.part_id = own.id and p.units >= own.count_of_rooms)
      join room_type r on r.id = case when p.whole_id = own.id then p.part_id else p.whole_id end
      join booking n on n.property_id = r.property_id and n.arrival_date >= t.date
      join booking_room br on br.booking_id = n.id and br.room_type_id = r.id
      where own.id = u.room_type_id
    union all
    select null, null, k.date_from from unit_block k left join calendar_link_entry e on e.block_id = k.id
      where k.property_id = t.property_id and k.cancelled_at is null and k.date_from >= t.date and (k.unit_id = t.unit_id or (k.unit_id is null and u.is_system_managed))
        and (k.reason in ('owner_stay', 'staff') or (e.kind = 'stay' and e.outcome = 'adds'))
  ) x left join booking b on b.id = x.booking_id
  where b.status is distinct from 'cancelled' and not exists (select 1 from stay_state ss where ss.booking_room_id = x.room and ss.state = 'no_show')
  order by x.comes, b.id = t.arriving_booking_id desc nulls last limit 1)`;

/** Turnover, crews, blocks, maintenance, notes and access credentials (spec 08 §8.4, §8.6–8.8). */
export class DrizzleOperationsRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- hours of a stay ---------------------------------------------------------------

  /** The property's own check-in and check-out times, and those agreed with the guest of a booking. */
  async stayTimes(propertyId: string, bookingId?: string | null): Promise<StayTimes> {
    const [r] = await rawRows<{
      house_in: string | null;
      house_out: string | null;
      agreed_in: string | null;
      agreed_out: string | null;
    }>(
      this.tx,
      sql`select pol.check_in_time as house_in, pol.check_out_time as house_out, b.agreed_checkin as agreed_in, b.agreed_checkout as agreed_out
        from property p
        left join lateral (select check_in_time, check_out_time from policy where property_id = p.id order by id limit 1) pol on true
        left join booking b on b.id = ${bookingId ?? null}::uuid and b.property_id = p.id
        where p.id = ${propertyId}`,
    );
    const house = {
      checkIn: (r?.house_in ?? HOUSE_TIMES.checkIn).slice(0, 5),
      checkOut: (r?.house_out ?? HOUSE_TIMES.checkOut).slice(0, 5),
    };
    return {
      checkIn: r?.agreed_in ?? house.checkIn,
      checkOut: r?.agreed_out ?? house.checkOut,
      house,
      agreed: { checkIn: r?.agreed_in ?? null, checkOut: r?.agreed_out ?? null },
    };
  }

  /**
   * Agree an hour with one guest (spec 09 §9.2a). `null` goes back to the house time, a value left
   * out stays as it is. Returns what was agreed before, for the undo and the audit log.
   */
  async setAgreedTimes(
    bookingId: string,
    t: { checkIn?: string | null | undefined; checkOut?: string | null | undefined },
  ): Promise<{ checkIn: string | null; checkOut: string | null }> {
    const [was] = await rawRows<{ i: string | null; o: string | null }>(
      this.tx,
      sql`select agreed_checkin as i, agreed_checkout as o from booking where id = ${bookingId} for update`,
    );
    await this.tx.execute(sql`
      update booking set
        agreed_checkin = ${t.checkIn === undefined ? sql`agreed_checkin` : sql`${t.checkIn}::text`},
        agreed_checkout = ${t.checkOut === undefined ? sql`agreed_checkout` : sql`${t.checkOut}::text`},
        updated_at = now()
      where id = ${bookingId}`);
    return { checkIn: was?.i ?? null, checkOut: was?.o ?? null };
  }

  // ---- planning (OPS-1, OPS-3) ---------------------------------------------------

  /**
   * The stays that make cleaning work for a property, by the room the guest has or the only one
   * there is: not one whose guest never came, which leaves nothing to clean. An owner's own stay,
   * and somebody of the team sleeping there, leave as much to do as a guest. As `elsewhere` come
   * those of other listings of the same rooms (spec 06 §6.2a), whose guests may walk in the day
   * ours leave.
   */
  async staysForProperty(propertyId: string, from: string, to: string): Promise<Stay[]> {
    const shared = await loadSharing(this.tx, propertyId);
    const near = uuids([
      ...new Set([propertyId, ...(shared?.members ?? []).map((m) => m.propertyId)]),
    ]);
    const rows = await rawRows<
      Omit<Stay, "unitId"> & { unitId: string | null; propertyId: string; roomTypeId: string }
    >(
      this.tx,
      sql`with stay as (
          select b.id, br.assigned_unit_id as unit_id, coalesce(br.here_since, br.checkin_date) as "from", br.checkout_date as "to", b.status, b.property_id, br.room_type_id,
              case when coalesce(br.here_since, br.checkin_date) = b.arrival_date then b.agreed_checkin end as comes, case when br.checkout_date = b.departure_date then b.agreed_checkout end as goes
            from booking b join booking_room br on br.booking_id = b.id
            where b.property_id = any(${near}) and br.checkout_date >= ${from} and br.checkin_date <= ${to}
              and not exists (select 1 from stay_state ss where ss.booking_room_id = br.id and ss.state = 'no_show')
          union all
          -- a guest who was moved leaves here on the day of the move
          select b.id, m.unit_id, e."from", e."to", b.status, e.property_id, e.room_type_id, case when e."from" = b.arrival_date then b.agreed_checkin end, null
            from ${SPENT_ELSEWHERE} e join booking_room br on br.id = e.booking_room_id join booking b on b.id = br.booking_id
              left join lateral (select x.from_unit_id as unit_id from stay_move x
                where x.booking_room_id = br.id and x.from_room_type_id = e.room_type_id order by x.moved_at desc limit 1) m on true
            where e.property_id = any(${near}) and e."to" >= ${from} and e."from" <= ${to}
          union all
          -- a guest of a linked site (spec 06 §6.7a) leaves as much to do; while two want the room, the one here is planned for
          select null, coalesce(k.unit_id, only_one.id), k.date_from, k.date_to, 'new', k.property_id, k.room_type_id, null, null
            from unit_block k left join calendar_link_entry e on e.block_id = k.id
              left join lateral (select min(u.id::text)::uuid as id from unit u where u.room_type_id = k.room_type_id and u.archived_at is null having count(*) = 1) only_one on true
            where k.property_id = any(${near}) and (k.reason in ('owner_stay', 'staff') or (e.kind = 'stay' and e.outcome = 'adds'))
              and k.cancelled_at is null and k.date_to >= ${from} and k.date_from <= ${to})
        select stay.id as "bookingId", coalesce(stay.unit_id, su.id) as "unitId", stay."from"::text as "arrivalDate", stay."to"::text as "departureDate", stay.status,
          stay.comes as "checkInTime", stay.goes as "checkOutTime", stay.property_id as "propertyId", stay.room_type_id as "roomTypeId"
        from stay left join lateral (select u.id from unit u where u.property_id = stay.property_id and u.is_system_managed and u.archived_at is null limit 1) su on true`,
    );
    const counts = new Map((shared?.members ?? []).map((m) => [m.id, m.count]));
    return rows.flatMap(({ propertyId: at, roomTypeId, unitId, ...stay }) => {
      const takes = counts.has(roomTypeId) ? [...takenBy(shared!.parts, roomTypeId)] : [];
      const rooms = takes.length
        ? {
            uses: takes.map(([type]) => type),
            fills: takes.filter(([type, n]) => n >= (counts.get(type) ?? 0)).map(([type]) => type),
          }
        : {};
      if (at !== propertyId)
        return takes.length ? [{ ...stay, ...rooms, unitId: unitId ?? "", elsewhere: true }] : [];
      return unitId ? [{ ...stay, ...rooms, unitId }] : [];
    });
  }

  /** Who is in one room from a day on, with the hours they come and leave: for ringing the bell. */
  async guestsIn(propertyId: string, unitId: string, from: string): Promise<GuestsThere[]> {
    const until = LocalDate.parse(from).plusDays(60).toString();
    const { house } = await this.stayTimes(propertyId);
    return (await this.staysForProperty(propertyId, from, until))
      .filter((x) => x.unitId === unitId && x.status !== "cancelled")
      .map((x) => ({
        arrivalDate: x.arrivalDate,
        departureDate: x.departureDate,
        checkIn: x.checkInTime ?? house.checkIn,
        checkOut: x.checkOutTime ?? house.checkOut,
      }));
  }

  /** What the bookings planned before: a clean added by hand is no business of the planner. */
  async existingTasks(propertyId: string, from: string, to: string): Promise<ExistingTask[]> {
    const rows = await this.tx
      .select()
      .from(s.turnoverTask)
      .where(
        and(
          eq(s.turnoverTask.propertyId, propertyId),
          isNull(s.turnoverTask.addedBy),
          sql`${s.turnoverTask.date} between ${from} and ${to}`,
        ),
      );
    return rows.map((r) => ({
      id: r.id,
      unitId: r.unitId,
      date: r.date,
      type: r.type as ExistingTask["type"],
      windowFrom: r.windowFrom,
      windowTo: r.windowTo,
      isSameDay: r.isSameDay,
      departingBookingId: r.departingBookingId,
      arrivingBookingId: r.arrivingBookingId,
      state: r.state as TaskState,
      assigneeId: r.assigneeId,
      skipped: r.skippedBy !== null,
    }));
  }

  /**
   * Plan and reconcile the property's tasks over a window, around the property's own hours and
   * habits; returns what changed for notifications.
   */
  async replan(
    propertyId: string,
    from: string,
    to: string,
    opts: Parameters<typeof planTurnovers>[1] = {},
  ): Promise<{
    created: number;
    cancelled: number;
    changed: Array<{ id: string; assigneeId: string | null; change: string }>;
  }> {
    const stays = await this.staysForProperty(propertyId, from, to);
    const { house } = await this.stayTimes(propertyId);
    const cleaning = new DrizzleCleaningRepository(this.tx, this.orgId);
    const { every } = await cleaning.habitsOf(propertyId);
    const planned = planTurnovers(stays, {
      checkInTime: house.checkIn,
      checkOutTime: house.checkOut,
      midStayCadenceNights: every,
      ...opts,
    }).filter((t) => t.date >= from && t.date <= to);
    const existing = await this.existingTasks(propertyId, from, to);
    const r = reconcileTasks(existing, planned);
    for (const t of r.cancel)
      await this.tx
        .update(s.turnoverTask)
        .set({
          state: "cancelled",
          cancelledAt: sql`now()`,
          lastChange: "booking changed: task no longer needed",
          updatedAt: sql`now()`,
        })
        .where(eq(s.turnoverTask.id, t.id));
    const changed: Array<{ id: string; assigneeId: string | null; change: string }> = [];
    for (const { task, next } of r.changed) {
      const change = `window ${task.windowFrom}-${task.windowTo} → ${next.windowFrom}-${next.windowTo}${next.isSameDay !== task.isSameDay ? (next.isSameDay ? "; now a same-day changeover" : "; no longer same-day") : ""}`;
      await this.tx
        .update(s.turnoverTask)
        .set({
          windowFrom: next.windowFrom,
          windowTo: next.windowTo,
          isSameDay: next.isSameDay,
          type: next.type,
          departingBookingId: next.departingBookingId,
          arrivingBookingId: next.arrivingBookingId,
          lastChange: change,
          updatedAt: sql`now()`,
        })
        .where(eq(s.turnoverTask.id, task.id));
      changed.push({ id: task.id, assigneeId: task.assigneeId, change });
    }
    const regular = r.create.length > 0 ? await cleaning.regularOf(propertyId) : null;
    const created = await this.insertTasks(propertyId, r.create, regular);
    if (r.cancel.length + changed.length + (regular ? created : 0) > 0)
      await askNews(this.tx, this.orgId);
    return { created, cancelled: r.cancel.length, changed };
  }

  /**
   * The cleans from the plan, each with whoever cleans there regularly (CLN-2); none where somebody
   * has added the same by hand. A place that has just come with a year of bookings has a hundred.
   */
  private async insertTasks(
    propertyId: string,
    tasks: readonly PlannedTask[],
    regular: { id: string; crewId: string | null } | null,
  ): Promise<number> {
    const theirs = regular && {
      ...{ state: "assigned", assigneeId: regular.id, crewId: regular.crewId },
    };
    let created = 0;
    for (const some of chunks(tasks)) {
      const rows = await this.tx
        .insert(s.turnoverTask)
        .values(
          some.map((t) => ({
            id: Id.next(),
            orgId: this.orgId,
            propertyId,
            unitId: t.unitId,
            date: t.date,
            type: t.type,
            windowFrom: t.windowFrom,
            windowTo: t.windowTo,
            isSameDay: t.isSameDay,
            departingBookingId: t.departingBookingId,
            arrivingBookingId: t.arrivingBookingId,
            ...(isClean(t) ? theirs : {}),
          })),
        )
        .onConflictDoNothing()
        .returning({ id: s.turnoverTask.id });
      created += rows.length;
    }
    return created;
  }

  // ---- by hand (OPS-12) -----------------------------------------------------------------

  /**
   * A clean somebody adds. Null when the room has one of that kind that day, or is no room of that
   * place. The planner never moves or removes it.
   */
  async addClean(c: {
    propertyId: string;
    unitId: string;
    date: string;
    type: TaskType;
    from: string;
    to: string;
    notes: string | null;
    assigneeId: string | null;
    crewId: string | null;
  }): Promise<string | null> {
    const [r] = await rawRows<{ id: string }>(
      this.tx,
      sql`insert into turnover_task (id, org_id, property_id, unit_id, date, type, window_from, window_to, state, added_by, assignee_id, assigned_by, crew_id, notes)
        select ${Id.next()}::uuid, ${this.orgId}::uuid, u.property_id, u.id, ${c.date}::date, ${c.type}, ${c.from}, ${c.to}, ${c.assigneeId === null ? "planned" : "assigned"},
          ${ASKED_BY}, ${c.assigneeId}::uuid, ${c.assigneeId === null ? sql`null` : ASKED_BY}, ${c.crewId}::uuid, ${c.notes}
        from unit u where u.id = ${c.unitId} and u.property_id = ${c.propertyId} and u.archived_at is null
        on conflict do nothing returning id`,
    );
    if (r && c.assigneeId !== null) await askNews(this.tx, this.orgId);
    return r?.id ?? null;
  }
  /** "No clean needed": gone from the board, and not planned again. Null once it has begun. */
  async skipClean(id: string): Promise<{ propertyId: string; assigneeId: string | null } | null> {
    const [r] = await rawRows<{ propertyId: string; assigneeId: string | null }>(
      this.tx,
      sql`update turnover_task set state = 'cancelled', skipped_by = ${ASKED_BY}, assigned_by = ${ASKED_BY}, cancelled_at = now(), escalated_level = null, updated_at = now()
        where id = ${id} and org_id = ${this.orgId} and state in ('planned', 'assigned', 'accepted')
        returning property_id as "propertyId", assignee_id as "assigneeId"`,
    );
    if (r?.assigneeId) await askNews(this.tx, this.orgId);
    return r ?? null;
  }
  /** It is needed after all, with whoever had it. Null when another one took its place. */
  async unskipClean(id: string): Promise<{ propertyId: string; assigneeId: string | null } | null> {
    const [r] = await rawRows<{ propertyId: string; assigneeId: string | null }>(
      this.tx,
      sql`update turnover_task t set state = case when t.assignee_id is null then 'planned' else 'assigned' end, skipped_by = null, assigned_by = ${ASKED_BY}, cancelled_at = null, updated_at = now()
        where t.id = ${id} and t.org_id = ${this.orgId} and t.state = 'cancelled' and t.skipped_by is not null
          and not exists (select 1 from turnover_task o where o.unit_id = t.unit_id and o.date = t.date and o.state <> 'cancelled'
            and (o.type = t.type or (o.type in ('changeover', 'departure') and t.type in ('changeover', 'departure'))))
        returning t.property_id as "propertyId", t.assignee_id as "assigneeId"`,
    );
    if (r?.assigneeId) await askNews(this.tx, this.orgId);
    return r ?? null;
  }
  /** The clean after a stay that somebody said is not needed in a room that day, if any. */
  async skippedTurnover(unitId: string, date: string): Promise<string | null> {
    const [r] = await rawRows<{ id: string }>(
      this.tx,
      sql`select id from turnover_task where unit_id = ${unitId} and org_id = ${this.orgId} and date = ${date} and state = 'cancelled' and skipped_by is not null
        and type in ('changeover', 'departure') order by updated_at desc limit 1`,
    );
    return r?.id ?? null;
  }

  // ---- board and cleaner reads ------------------------------------------------------

  private taskSelect() {
    return sql`select t.id, t.property_id as "propertyId", p.title as "propertyTitle", p.timezone, t.unit_id as "unitId", u.name as "unitName", t.date::text, t.type, t.window_from as "windowFrom", t.window_to as "windowTo",
      t.is_same_day as "isSameDay", t.state, t.assignee_id as "assigneeId", usr.name as "assigneeName", t.crew_id as "crewId", t.departing_booking_id as "departingBookingId", t.arriving_booking_id as "arrivingBookingId",
      nx.comes::text as "nextArrival", case when t.type <> 'mid_stay' then nx.expected end as "expectedAt",
      coalesce(nx.agreed_checkin, (select pol.check_in_time from policy pol where pol.property_id = t.property_id order by pol.id limit 1), ${HOUSE_TIMES.checkIn}) as "arrivalTime",
      coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'about', case when n.subject_id = nx.id then 'next' else 'last' end) order by n.created_at, n.id)
        from note n where n.subject_type = 'booking' and n.visibility = 'cleaners' and n.subject_id in (case when t.type <> 'mid_stay' then nx.id end, t.departing_booking_id)), '[]') as told,
      t.escalated_level as "escalatedLevel", t.last_change as "lastChange", t.progress, ${cleanPhotos(sql`ph.task_id = t.id`)} as photos, t.notes, ${SAID_NO} as declined, t.added_by as "addedBy", ${WHOLE_MINUTES} as "wholeMinutes", p.address, spot.lat, spot.lng
      from turnover_task t join property p on p.id = t.property_id join organization o on o.id = t.org_id join unit u on u.id = t.unit_id left join "user" usr on usr.id = t.assignee_id
        left join booking_engine_settings spot on spot.property_id = t.property_id
        left join lateral ${NEXT_STAY} nx on true`;
  }
  async tasksOn(
    date: string,
    opts: { propertyId?: string; assigneeId?: string; includeCancelled?: boolean } = {},
  ): Promise<TaskRow[]> {
    return rawRows<TaskRow>(
      this.tx,
      sql`${this.taskSelect()} where t.date = ${date} ${opts.propertyId ? sql`and t.property_id = ${opts.propertyId}` : sql``} ${opts.assigneeId ? sql`and t.assignee_id = ${opts.assigneeId}` : sql``} ${opts.includeCancelled ? sql`` : sql`and t.state <> 'cancelled'`}
        order by t.is_same_day desc, t.window_to, t.id`,
    );
  }
  /** Tasks from `from` to `to` inclusive, by day then deadline: the multi-day turnover board. */
  async tasksBetween(
    from: string,
    to: string,
    opts: { assigneeId?: string } = {},
  ): Promise<TaskRow[]> {
    return rawRows<TaskRow>(
      this.tx,
      sql`${this.taskSelect()} where t.date between ${from}::date and ${to}::date and t.state <> 'cancelled' ${opts.assigneeId ? sql`and t.assignee_id = ${opts.assigneeId}` : sql``}
        order by t.date, t.is_same_day desc, t.window_to, t.id`,
    );
  }
  async tasksForBooking(bookingId: string): Promise<TaskRow[]> {
    return rawRows<TaskRow>(
      this.tx,
      sql`${this.taskSelect()} where (t.departing_booking_id = ${bookingId} or t.arriving_booking_id = ${bookingId}) and t.state <> 'cancelled' order by t.date`,
    );
  }
  async task(id: string): Promise<TaskRow | null> {
    const [r] = await rawRows<TaskRow>(this.tx, sql`${this.taskSelect()} where t.id = ${id}`);
    return r ?? null;
  }
  /**
   * What happened, for the page of one clean. Whoever only says "finished" was there and had said
   * yes: what they did not say themselves is left out, and so is the yes of somebody before them.
   */
  async cleanStory(id: string): Promise<CleanStory | null> {
    const [r] = await rawRows<CleanStory>(
      this.tx,
      sql`select case when t.state not in ('planned', 'assigned') and t.accepted_at is distinct from t.started_at then ${isoAt(sql`t.accepted_at`)} end as "acceptedAt",
          case when t.started_at is distinct from t.done_at then ${isoAt(sql`t.started_at`)} end as "startedAt",
          ${isoAt(sql`t.done_at`)} as "doneAt", case when t.done_by is distinct from t.assignee_id then d.name end as "doneBy",
          ${isoAt(sql`t.inspected_at`)} as "inspectedAt", ${isoAt(sql`t.cancelled_at`)} as "cancelledAt", t.skipped_by is not null as skipped, k.name as "skippedBy"
        from turnover_task t left join "user" d on d.id = t.done_by left join "user" k on k.id = t.skipped_by where t.id = ${id}`,
    );
    return r ?? null;
  }
  /** What whoever cleans should know about this one clean. */
  async noteOnClean(id: string, note: string | null): Promise<void> {
    await this.tx
      .update(s.turnoverTask)
      .set({ notes: note, updatedAt: sql`now()` })
      .where(and(eq(s.turnoverTask.id, id), eq(s.turnoverTask.orgId, this.orgId)));
  }
  /** Same-day changeovers still without a cleaner, from the day before `today` on. */
  async openSameDayTasks(today: string): Promise<
    Array<
      ExistingTask & {
        timezone: string;
        propertyId: string;
        propertyTitle: string;
        unitName: string;
        escalatedLevel: string | null;
      }
    >
  > {
    const rows = await rawRows<{
      id: string;
      unit_id: string;
      date: string;
      type: string;
      window_from: string;
      window_to: string;
      is_same_day: boolean;
      departing_booking_id: string | null;
      arriving_booking_id: string | null;
      state: string;
      assignee_id: string | null;
      timezone: string;
      property_id: string;
      title: string;
      unit_name: string;
      escalated_level: string | null;
    }>(
      this.tx,
      sql`select t.id, t.unit_id, t.date::text, t.type, t.window_from, t.window_to, t.is_same_day, t.departing_booking_id, t.arriving_booking_id, t.state, t.assignee_id, p.timezone, t.property_id, p.title, u.name as unit_name, t.escalated_level
        from turnover_task t join property p on p.id = t.property_id join unit u on u.id = t.unit_id where t.is_same_day and t.assignee_id is null and t.state in ('planned','assigned') and t.date >= ${today}::date - 1`,
    );
    return rows.map((r) => ({
      id: r.id,
      unitId: r.unit_id,
      date: r.date,
      type: r.type as ExistingTask["type"],
      windowFrom: r.window_from,
      windowTo: r.window_to,
      isSameDay: r.is_same_day,
      departingBookingId: r.departing_booking_id,
      arrivingBookingId: r.arriving_booking_id,
      state: r.state as TaskState,
      assigneeId: r.assignee_id,
      timezone: r.timezone,
      propertyId: r.property_id,
      propertyTitle: r.title,
      unitName: r.unit_name,
      escalatedLevel: r.escalated_level,
    }));
  }
  async markEscalated(id: string, level: string): Promise<void> {
    await this.tx
      .update(s.turnoverTask)
      .set({ escalatedLevel: level, updatedAt: sql`now()` })
      .where(eq(s.turnoverTask.id, id));
    await askNews(this.tx, this.orgId);
  }

  // ---- assignment and state (OPS-2, spec 08 §8.7) -----------------------------------

  async assign(id: string, assigneeId: string | null, crewId: string | null): Promise<void> {
    const [cur] = await this.tx
      .select({ state: s.turnoverTask.state })
      .from(s.turnoverTask)
      .where(eq(s.turnoverTask.id, id))
      .limit(1);
    if (!cur) throw new RangeError("task not found");
    const next = transitionTask(cur.state as TaskState, assigneeId ? "assigned" : "planned");
    if (!next.ok) throw next.error;
    await this.tx
      .update(s.turnoverTask)
      .set({
        assigneeId,
        assignedBy: ASKED_BY,
        crewId,
        state: next.value,
        escalatedLevel: null,
        updatedAt: sql`now()`,
      })
      .where(eq(s.turnoverTask.id, id));
    await askNews(this.tx, this.orgId);
  }
  /**
   * Give one clean to somebody else, or to nobody, and say who had it. Null, and nothing changed,
   * when it is gone, already begun, or accepted and would be left with nobody.
   */
  async reassign(
    id: string,
    assigneeId: string | null,
    crewId: string | null,
  ): Promise<{ was: string | null } | null> {
    const [cur] = await this.tx
      .select({ state: s.turnoverTask.state, assigneeId: s.turnoverTask.assigneeId })
      .from(s.turnoverTask)
      .where(and(eq(s.turnoverTask.id, id), eq(s.turnoverTask.orgId, this.orgId)))
      .limit(1)
      .for("update");
    if (!cur) return null;
    if (cur.assigneeId === assigneeId) return { was: cur.assigneeId };
    if (!transitionTask(cur.state as TaskState, assigneeId ? "assigned" : "planned").ok)
      return null;
    await this.assign(id, assigneeId, crewId);
    return { was: cur.assigneeId };
  }
  /**
   * Give cleans that have nobody to people, many at once. One that somebody else filled in the
   * meantime is left alone. Returns the ones that were given.
   */
  async assignOpen(
    picks: ReadonlyArray<{ taskId: string; cleanerId: string; crewId: string | null }>,
  ): Promise<string[]> {
    if (picks.length === 0) return [];
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update turnover_task t set assignee_id = x.cleaner, assigned_by = ${ASKED_BY}, crew_id = x.crew, state = 'assigned', escalated_level = null, updated_at = now()
        from jsonb_to_recordset(${JSON.stringify(
          picks.map((x) => ({ task: x.taskId, cleaner: x.cleanerId, crew: x.crewId })),
        )}::jsonb) as x(task uuid, cleaner uuid, crew uuid)
        where t.id = x.task and t.org_id = ${this.orgId} and t.assignee_id is null and t.state = 'planned'
        returning t.id`,
    );
    if (rows.length > 0) await askNews(this.tx, this.orgId);
    return rows.map((r) => r.id);
  }

  /**
   * The undo of an assignment: back to nobody, but only while the clean is still that person's and
   * they have not said yes to it. Returns the ones that were taken back.
   */
  async takeBack(picks: ReadonlyArray<{ taskId: string; cleanerId: string }>): Promise<string[]> {
    if (picks.length === 0) return [];
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update turnover_task t set assignee_id = null, assigned_by = ${ASKED_BY}, crew_id = null, state = 'planned', updated_at = now()
        from jsonb_to_recordset(${JSON.stringify(
          picks.map((x) => ({ task: x.taskId, cleaner: x.cleanerId })),
        )}::jsonb) as x(task uuid, cleaner uuid)
        where t.id = x.task and t.org_id = ${this.orgId} and t.assignee_id = x.cleaner and t.state = 'assigned'
        returning t.id`,
    );
    if (rows.length > 0) await askNews(this.tx, this.orgId);
    return rows.map((r) => r.id);
  }

  /**
   * "I can't do it" (CLN-5): nobody's again from now on, with who said so and why. Only by whoever
   * has it, and until its day is over at the place; false when nothing was changed.
   */
  async decline(
    id: string,
    o: { userId: string; why: string | null; nowIso: string },
  ): Promise<boolean> {
    const said = sql`jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('by', ${o.userId}::text, 'at', ${o.nowIso}::text, 'why', ${o.why}::text)))`;
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update turnover_task set state = 'planned', assignee_id = null, assigned_by = ${ACTING_USER}, crew_id = null, accepted_at = null, started_at = null, escalated_level = null,
          declined = ${saidByOthers(sql`${o.userId}`)} || ${said}, updated_at = now()
        from property p where p.id = turnover_task.property_id and turnover_task.id = ${id} and turnover_task.org_id = ${this.orgId} and turnover_task.assignee_id = ${o.userId}
          and turnover_task.state in ('assigned', 'accepted', 'on_site') and turnover_task.date >= ${todayThere(o.nowIso)}
        returning turnover_task.id`,
    );
    if (rows.length > 0) await askNews(this.tx, this.orgId);
    return rows.length > 0;
  }

  /** How often each person has had each unit since a day: the best guess of who does it next (OPS-9). */
  async cleaningHistory(since: string): Promise<CleanedBefore[]> {
    return rawRows<{ cleanerId: string; unitId: string; propertyId: string; times: number }>(
      this.tx,
      sql`select assignee_id as "cleanerId", unit_id as "unitId", property_id as "propertyId", count(*)::int as times
        from turnover_task where org_id = ${this.orgId} and assignee_id is not null and state <> 'cancelled' and date >= ${since}
        group by 1, 2, 3 order by 1, 2, 3`,
    );
  }

  async setState(
    id: string,
    to: TaskState,
    patch: Partial<{
      progress: TaskRow["progress"];
      notes: string;
      durationActualMinutes: number;
    }> = {},
  ): Promise<TaskState> {
    const [cur] = await this.tx
      .select({ state: s.turnoverTask.state })
      .from(s.turnoverTask)
      .where(eq(s.turnoverTask.id, id))
      .limit(1);
    if (!cur) throw new RangeError("task not found");
    const next = transitionTask(cur.state as TaskState, to);
    if (!next.ok) throw next.error;
    const stamps: Record<string, unknown> = {
      // whoever says yes takes back that they could not
      accepted: { acceptedAt: sql`now()`, declined: saidByOthers(sql`assignee_id`) },
      // back from "done" as well: pressed by mistake, and begun when it was begun
      on_site: { startedAt: sql`coalesce(started_at, now())`, doneAt: null, doneBy: null },
      done: { doneAt: sql`now()`, doneBy: ACTING_USER },
      inspected: { inspectedAt: sql`now()` },
      cancelled: { cancelledAt: sql`now()` },
    };
    await this.tx
      .update(s.turnoverTask)
      .set({
        state: next.value,
        ...patch,
        ...((stamps[to] as object | undefined) ?? {}),
        updatedAt: sql`now()`,
      })
      .where(eq(s.turnoverTask.id, id));
    // opened again, it is not ready after all: what said so goes at once
    if (to === "done" || to === "cancelled" || cur.state === "done")
      await askNews(this.tx, this.orgId);
    return next.value;
  }
  async saveProgress(id: string, progress: TaskRow["progress"]): Promise<void> {
    await this.tx
      .update(s.turnoverTask)
      .set({ progress, updatedAt: sql`now()` })
      .where(eq(s.turnoverTask.id, id));
  }
  async setUnitStatus(unitId: string, status: string): Promise<void> {
    await this.tx.update(s.unit).set({ status }).where(eq(s.unit.id, unitId));
  }
  /**
   * What housekeeping finds. A room that is out of order stays so: a guest who leaves it, or a
   * clean in it, must not put it back on sale.
   */
  async roomIs(unitId: string, status: "clean" | "dirty" | "inspected"): Promise<void> {
    await this.tx
      .update(s.unit)
      .set({ status })
      .where(
        and(eq(s.unit.id, unitId), notInArray(s.unit.status, ["out_of_order", "out_of_service"])),
      );
  }

  // ---- crews and checklists ---------------------------------------------------------

  async insertCrew(c: {
    id: string;
    name: string;
    serviceArea?: string;
    lat?: string;
    lng?: string;
  }): Promise<void> {
    await this.tx.insert(s.crew).values({
      id: c.id,
      orgId: this.orgId,
      name: c.name,
      serviceArea: c.serviceArea ?? null,
      lat: c.lat ?? null,
      lng: c.lng ?? null,
    });
  }
  async renameCrew(id: string, name: string): Promise<void> {
    await this.tx.update(s.crew).set({ name }).where(eq(s.crew.id, id));
  }
  /** A crew that is no more, or is again: its people and their cleans stay as they are. */
  async putCrewAway(id: string, away: boolean): Promise<void> {
    await this.tx
      .update(s.crew)
      .set({ archivedAt: away ? sql`now()` : null })
      .where(eq(s.crew.id, id));
  }
  async dropCrewMember(crewId: string, userId: string): Promise<void> {
    await this.tx
      .delete(s.crewMember)
      .where(and(eq(s.crewMember.crewId, crewId), eq(s.crewMember.userId, userId)));
  }
  /** The towns this crew works in, as words; null for anywhere. */
  async setCrewArea(id: string, serviceArea: string | null): Promise<void> {
    await this.tx.update(s.crew).set({ serviceArea }).where(eq(s.crew.id, id));
  }
  /** The towns of the organization's places, as their addresses say them. */
  async towns(): Promise<string[]> {
    const rows = await rawRows<{ town: string }>(
      this.tx,
      sql`select distinct trim(address->>'city') as town from property
        where org_id = ${this.orgId} and archived_at is null and coalesce(trim(address->>'city'), '') <> '' order by 1`,
    );
    return rows.map((r) => r.town);
  }
  async addCrewMember(crewId: string, userId: string, role = "cleaner"): Promise<void> {
    await this.tx
      .insert(s.crewMember)
      .values({ orgId: this.orgId, crewId, userId, role })
      .onConflictDoNothing();
  }
  async listCrews(): Promise<
    Array<{
      id: string;
      name: string;
      serviceArea: string | null;
      lat: string | null;
      lng: string | null;
      members: Array<{ userId: string; name: string; role: string }>;
    }>
  > {
    const crews = await this.tx
      .select()
      .from(s.crew)
      .where(isNull(s.crew.archivedAt))
      .orderBy(asc(s.crew.name));
    const members = await rawRows<{ crew_id: string; user_id: string; name: string; role: string }>(
      this.tx,
      sql`select m.crew_id, m.user_id, u.name, m.role from crew_member m join "user" u on u.id = m.user_id`,
    );
    return crews.map((c) => ({
      id: c.id,
      name: c.name,
      serviceArea: c.serviceArea,
      lat: c.lat,
      lng: c.lng,
      members: members
        .filter((m) => m.crew_id === c.id)
        .map((m) => ({ userId: m.user_id, name: m.name, role: m.role })),
    }));
  }
  /** Everybody whose role lets them finish a clean: those who can be in a crew. */
  async whoMayClean(): Promise<Array<{ id: string; name: string }>> {
    return rawRows(
      this.tx,
      sql`select distinct u.id, u.name from "grant" g join "user" u on u.id = g.subject_id
        where g.org_id = ${this.orgId} and ${LETS_CLEAN} order by u.name, u.id`,
    );
  }
  /** Everybody who cleans, in a crew or not: whose job it is, and who does it regularly somewhere. */
  async cleaners(): Promise<Array<{ id: string; name: string }>> {
    return rawRows(
      this.tx,
      sql`select distinct u.id, u.name from "grant" g join "user" u on u.id = g.subject_id
        where g.org_id = ${this.orgId} and ${LETS_CLEAN} and (g.role_key = 'cleaner'
          or exists (select 1 from organization o where o.id = g.org_id and o.settings->'cleaning'->>'who' = u.id::text)
          or exists (select 1 from property p where p.org_id = g.org_id and p.archived_at is null and p.settings->'cleaning'->>'who' = u.id::text))
        order by u.name, u.id`,
    );
  }

  // ---- blocks (spec 08 §8.11 owner stays, §8.8 maintenance) ----------------------------

  async insertBlock(b: {
    id: string;
    propertyId: string;
    roomTypeId: string;
    unitId: string | null;
    dateFrom: string;
    dateTo: string;
    reason: string;
    reducesAvailability: boolean;
    note?: string;
    ownerId?: string;
    maintenanceIssueId?: string;
    calendarLinkId?: string;
    createdBy?: string;
  }): Promise<void> {
    await this.tx.insert(s.unitBlock).values({
      id: b.id,
      orgId: this.orgId,
      propertyId: b.propertyId,
      roomTypeId: b.roomTypeId,
      unitId: b.unitId,
      dateFrom: b.dateFrom,
      dateTo: b.dateTo,
      reason: b.reason,
      reducesAvailability: b.reducesAvailability,
      note: b.note ?? null,
      ownerId: b.ownerId ?? null,
      maintenanceIssueId: b.maintenanceIssueId ?? null,
      calendarLinkId: b.calendarLinkId ?? null,
      createdBy: b.createdBy ?? null,
    });
    if (b.ownerId) await askNews(this.tx, this.orgId);
  }
  async cancelBlock(
    id: string,
  ): Promise<{ propertyId: string; roomTypeId: string; dateFrom: string; dateTo: string } | null> {
    const [b] = await this.tx.select().from(s.unitBlock).where(eq(s.unitBlock.id, id)).limit(1);
    if (!b) return null;
    await this.tx
      .update(s.unitBlock)
      .set({ cancelledAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(s.unitBlock.id, id));
    return {
      propertyId: b.propertyId,
      roomTypeId: b.roomTypeId,
      dateFrom: b.dateFrom,
      dateTo: b.dateTo,
    };
  }
  /** The way back from `cancelBlock`: the block stands again, with the nights it had. */
  async reopenBlock(id: string): Promise<void> {
    await this.tx
      .update(s.unitBlock)
      .set({ cancelledAt: null, updatedAt: sql`now()` })
      .where(eq(s.unitBlock.id, id));
  }
  /**
   * The end of a block: one that has not begun goes away, one under way keeps the nights behind it.
   * The nights that can be sold again, or null when there were none left.
   */
  async endBlock(
    id: string,
    today: string,
  ): Promise<{ propertyId: string; roomTypeId: string; dateFrom: string; dateTo: string } | null> {
    const [b] = await rawRows<{
      propertyId: string;
      roomTypeId: string;
      dateFrom: string;
      dateTo: string;
    }>(
      this.tx,
      sql`select property_id as "propertyId", room_type_id as "roomTypeId", date_from::text as "dateFrom", date_to::text as "dateTo" from unit_block
        where id = ${id} and org_id = ${this.orgId} and cancelled_at is null and date_to > ${today}::date for update`,
    );
    if (!b) return null;
    const begun = b.dateFrom < today;
    await this.tx.execute(
      begun
        ? sql`update unit_block set date_to = ${today}::date, updated_at = now() where id = ${id}`
        : sql`update unit_block set cancelled_at = now(), updated_at = now() where id = ${id}`,
    );
    return { ...b, dateFrom: begun ? today : b.dateFrom };
  }
  async listBlocks(propertyId?: string): Promise<
    Array<{
      id: string;
      propertyId: string;
      propertyTitle: string;
      roomTypeId: string;
      unitId: string | null;
      unitName: string | null;
      dateFrom: string;
      dateTo: string;
      reason: string;
      reducesAvailability: boolean;
      note: string | null;
      /** The linked calendar that closed them (spec 06 §6.7a): they open by themselves, never by hand. */
      linkId: string | null;
    }>
  > {
    return rawRows(
      this.tx,
      sql`select b.id, b.property_id as "propertyId", p.title as "propertyTitle", b.room_type_id as "roomTypeId", b.unit_id as "unitId", u.name as "unitName", b.date_from::text as "dateFrom", b.date_to::text as "dateTo", b.reason, b.reduces_availability as "reducesAvailability", b.note, b.calendar_link_id as "linkId"
      from unit_block b join property p on p.id = b.property_id left join unit u on u.id = b.unit_id where b.cancelled_at is null ${propertyId ? sql`and b.property_id = ${propertyId}` : sql``} and b.date_to >= ${dayThere(sql`now()`)} - 30 order by b.date_from`,
    );
  }
  // ---- maintenance (spec 08 §8.8) ------------------------------------------------------

  async insertIssue(i: {
    id: string;
    propertyId: string;
    unitId: string | null;
    taskId?: string;
    reportedBy?: string;
    reportedVia: string;
    severity: string;
    category: string;
    description: string;
    blocksAvailability?: boolean;
    /** The stay and the message it was reported in (spec 09 §9.2a). */
    bookingId?: string | null;
    threadId?: string | null;
    messageId?: string | null;
  }): Promise<void> {
    await this.tx.insert(s.maintenanceIssue).values({
      id: i.id,
      orgId: this.orgId,
      propertyId: i.propertyId,
      unitId: i.unitId,
      taskId: i.taskId ?? null,
      reportedBy: i.reportedBy ?? null,
      reportedVia: i.reportedVia,
      severity: i.severity,
      category: i.category,
      description: i.description,
      blocksAvailability: i.blocksAvailability ?? false,
      bookingId: i.bookingId ?? null,
      threadId: i.threadId ?? null,
      messageId: i.messageId ?? null,
    });
    if (i.reportedVia !== "staff") await askNews(this.tx, this.orgId);
  }
  /** What was found broken at these cleans, in the words of whoever found it, the first one first. */
  async problemsAt(
    cleans: ReadonlyArray<Pick<TaskRow, "id" | "propertyId">>,
  ): Promise<Array<{ taskId: string; id: string; description: string; state: string }>> {
    if (cleans.length === 0) return [];
    return rawRows(
      this.tx,
      sql`select i.task_id as "taskId", i.id, i.description, i.state from maintenance_issue i
        where i.property_id = any(${uuids(cleans.map((c) => c.propertyId))}) and i.task_id = any(${uuids(cleans.map((c) => c.id))})
        order by i.created_at, i.id`,
    );
  }
  /** Issues guests reported in one conversation, the newest first (spec 09 §9.2a). */
  async issuesForThread(threadId: string): Promise<
    Array<{
      id: string;
      messageId: string | null;
      category: string;
      severity: string;
      description: string;
      state: string;
      assigneeName: string | null;
      createdAt: string;
      closedAt: string | null;
    }>
  > {
    return rawRows(
      this.tx,
      sql`select i.id, i.message_id as "messageId", i.category, i.severity, i.description, i.state, u.name as "assigneeName", i.created_at::text as "createdAt", i.closed_at::text as "closedAt"
        from maintenance_issue i left join "user" u on u.id = i.assignee_id where i.thread_id = ${threadId} order by i.created_at desc`,
    );
  }
  async recentIssues(limit = 20): Promise<RecentIssue[]> {
    return rawRows<RecentIssue>(
      this.tx,
      sql`select i.id, i.description, p.title as "propertyTitle", u.name as "unitName", i.category, i.state, ${dayThere(sql`i.created_at`)}::text as "createdOn", usr.name as "assigneeName", i.reported_via as "reportedVia"
        from maintenance_issue i join property p on p.id = i.property_id left join unit u on u.id = i.unit_id left join "user" usr on usr.id = i.assignee_id
        where i.state <> 'closed' or i.closed_at > now() - interval '7 days'
        order by i.state = 'closed', i.created_at desc limit ${limit}`,
    );
  }
  // ---- notes -------------------------------------------------------------------------

  async addNote(n: {
    subjectType: string;
    subjectId: string;
    body: string;
    authorId: string;
    pinned?: boolean;
    /** Who reads it; the team only unless it says otherwise. */
    readers?: NoteReaders;
  }): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.note).values({
      id,
      orgId: this.orgId,
      subjectType: n.subjectType,
      subjectId: n.subjectId,
      body: n.body,
      authorId: n.authorId,
      pinned: n.pinned ?? false,
      visibility: n.readers ?? "staff",
    });
    return id;
  }
  /** Takes a note away and gives it back as it was, for the undo; null when there is none. */
  async removeNote(subjectType: string, subjectId: string, id: string): Promise<NoteRow | null> {
    const [gone] = await this.tx
      .delete(s.note)
      .where(
        and(
          eq(s.note.id, id),
          eq(s.note.subjectType, subjectType),
          eq(s.note.subjectId, subjectId),
        ),
      )
      .returning();
    return gone ?? null;
  }
  /** The same note again, by whoever wrote it and from when they did. */
  async putNoteBack(note: NoteRow): Promise<void> {
    await this.tx.insert(s.note).values(note).onConflictDoNothing();
  }
  /** Pinned ones first, then the newest. */
  async notesFor(subjectType: string, subjectId: string): Promise<NoteView[]> {
    return rawRows<NoteView>(
      this.tx,
      sql`select n.id, n.body, n.pinned, n.visibility as readers, w.name as author, n.created_at::text as "createdAt"
        from note n left join "user" w on w.id = n.author_id
        where n.subject_type = ${subjectType} and n.subject_id = ${subjectId}
        order by n.pinned desc, n.created_at desc, n.id`,
    );
  }

  async unitIds(propertyId: string): Promise<
    Array<{
      id: string;
      name: string;
      roomTypeId: string;
      status: string;
      attributes: Record<string, unknown>;
    }>
  > {
    const rows = await this.tx
      .select()
      .from(s.unit)
      .where(and(eq(s.unit.propertyId, propertyId), isNull(s.unit.archivedAt)))
      .orderBy(asc(s.unit.name));
    return rows.map((u) => ({
      id: u.id,
      name: u.name,
      roomTypeId: u.roomTypeId,
      status: u.status,
      attributes: u.attributes as Record<string, unknown>,
    }));
  }
  async cancelTasksForBooking(bookingId: string): Promise<number> {
    const r = await this.tx
      .update(s.turnoverTask)
      .set({
        state: "cancelled",
        cancelledAt: sql`now()`,
        lastChange: "booking cancelled",
        updatedAt: sql`now()`,
      })
      .where(
        and(
          sql`(${s.turnoverTask.departingBookingId} = ${bookingId} or ${s.turnoverTask.arrivingBookingId} = ${bookingId})`,
          inArray(s.turnoverTask.state, ["planned", "assigned", "accepted"]),
        ),
      );
    return Number((r as { rowCount?: number }).rowCount ?? 0);
  }
}
