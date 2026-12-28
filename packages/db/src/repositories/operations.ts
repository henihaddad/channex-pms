import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  Id,
  maskCredential,
  planTurnovers,
  reconcileTasks,
  takenBy,
  transitionTask,
  type CredentialType,
  type CredentialWindow,
  type ExistingTask,
  type PlannedTask,
  type Stay,
  type TaskState,
} from "@pms/core";
import * as s from "../schema/index.js";
import type { NoteReaders } from "../schema/operations.js";
import { rawRows, type Tx } from "../tenant.js";
import { comesSql } from "./absent.js";
import { loadSharing } from "./inventory.js";
import { SPENT_ELSEWHERE } from "./moves.js";
import { ARRIVAL_HOUR } from "./told.js";

/** An issue as the operations board lists it: open ones first, then those closed this week. */
export interface RecentIssue {
  id: string;
  description: string;
  propertyTitle: string;
  unitName: string | null;
  category: string;
  state: string;
  createdAt: string;
  assigneeName: string | null;
  reportedVia: string;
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
  sequence: number | null;
  departingBookingId: string | null;
  arrivingBookingId: string | null;
  arrivalTime: string | null;
  /** When the guests who come next said they arrive, "HH:MM". */
  expectedAt: string | null;
  /** After a departure: the day the next guests come, so everybody sees how long this clean can wait. */
  nextArrival: string | null;
  /** What the team told the cleaners about the two stays it is between (OPS-9). */
  told: Array<{ id: string; body: string; about: "next" | "last" }>;
  escalatedLevel: string | null;
  lastChange: string | null;
  progress: Array<{ key: string; done: boolean; photoRef?: string }>;
  photos: Array<{ ref: string; takenAt: string }>;
  notes: string | null;
  checklistId: string | null;
  address: Record<string, string>;
  lat: string | null;
  lng: string | null;
}

/**
 * The day somebody sleeps in the unit again after the guests of a departure clean, for a task `t` of
 * a unit `u`. The same rooms sold through another listing count as well (spec 06 §6.2a). Nothing is
 * said about a room of a hotel that no arriving guest was given yet.
 */
const NEXT_ARRIVAL = sql`(select least(
    (select b.arrival_date from booking b join booking_room br on br.booking_id = b.id
      where b.property_id = t.property_id and b.arrival_date >= t.date and b.status <> 'cancelled' and ${comesSql()} and b.id is distinct from t.departing_booking_id
        and coalesce(br.assigned_unit_id, case when u.is_system_managed then u.id end) = t.unit_id
      order by b.arrival_date limit 1),
    (select min(b.arrival_date) from room_type_part x
      join room_type r on r.id = case when x.whole_id = u.room_type_id then x.part_id else x.whole_id end
      join booking b on b.property_id = r.property_id and b.arrival_date >= t.date and b.status <> 'cancelled' and b.id is distinct from t.departing_booking_id
      join booking_room br on br.booking_id = b.id and br.room_type_id = r.id and ${comesSql()}
      where u.room_type_id in (x.whole_id, x.part_id)))::text where t.type = 'departure')`;

/** Room `br` of booking `b` for the cleaning plan: nobody has to clean up after a guest who never came. */
const STAY_STATUS = sql`case when ${comesSql()} then b.status else 'no_show' end`;

/** Turnover, crews, blocks, maintenance, notes and access credentials (spec 08 §8.4, §8.6–8.8). */
export class DrizzleOperationsRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- planning (OPS-1, OPS-3) ---------------------------------------------------

  /**
   * The stays that make cleaning work for a property: its own, in the unit they are assigned to or
   * the only one a single listing has, and as `elsewhere` those of other listings of the same rooms
   * (spec 06 §6.2a), whose guests may walk in the day ours leave.
   */
  async staysForProperty(propertyId: string, from: string, to: string): Promise<Stay[]> {
    const shared = await loadSharing(this.tx, propertyId);
    const properties = [
      ...new Set([propertyId, ...(shared?.members ?? []).map((m) => m.propertyId)]),
    ];
    const near = sql.join(
      properties.map((id) => sql`${id}`),
      sql`, `,
    );
    const rows = await rawRows<
      Omit<Stay, "unitId"> & { unitId: string | null; propertyId: string; roomTypeId: string }
    >(
      this.tx,
      sql`with stay as (
          select b.id, br.assigned_unit_id as unit_id, coalesce(br.here_since, br.checkin_date) as "from", br.checkout_date as "to", ${STAY_STATUS} as status, b.property_id, br.room_type_id
            from booking b join booking_room br on br.booking_id = b.id
            where b.property_id in (${near}) and br.checkout_date >= ${from} and br.checkin_date <= ${to}
          union all
          -- a guest who was moved leaves here on the day of the move
          select b.id, m.unit_id, e."from", e."to", ${STAY_STATUS}, e.property_id, e.room_type_id
            from ${SPENT_ELSEWHERE} e join booking_room br on br.id = e.booking_room_id join booking b on b.id = br.booking_id
              left join lateral (select x.from_unit_id as unit_id from stay_move x
                where x.booking_room_id = br.id and x.from_room_type_id = e.room_type_id order by x.moved_at desc limit 1) m on true
            where e.property_id in (${near}) and e."to" >= ${from})
        select stay.id as "bookingId", coalesce(stay.unit_id, su.id) as "unitId", stay."from"::text as "arrivalDate", stay."to"::text as "departureDate", stay.status,
          stay.property_id as "propertyId", stay.room_type_id as "roomTypeId"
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

  async existingTasks(propertyId: string, from: string, to: string): Promise<ExistingTask[]> {
    const rows = await this.tx
      .select()
      .from(s.turnoverTask)
      .where(
        and(
          eq(s.turnoverTask.propertyId, propertyId),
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
    }));
  }

  /** Plan and reconcile the property's tasks over a window; returns what changed for notifications. */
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
    const planned = planTurnovers(stays, opts).filter((t) => t.date >= from && t.date <= to);
    const existing = await this.existingTasks(propertyId, from, to);
    const r = reconcileTasks(existing, planned);
    for (const t of r.create) await this.insertTask(propertyId, t);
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
    return { created: r.create.length, cancelled: r.cancel.length, changed };
  }

  private async insertTask(propertyId: string, t: PlannedTask): Promise<void> {
    await this.tx
      .insert(s.turnoverTask)
      .values({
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
      })
      .onConflictDoNothing();
  }

  // ---- board and cleaner reads ------------------------------------------------------

  private taskSelect() {
    return sql`select t.id, t.property_id as "propertyId", p.title as "propertyTitle", p.timezone, t.unit_id as "unitId", u.name as "unitName", t.date::text, t.type, t.window_from as "windowFrom", t.window_to as "windowTo",
      t.is_same_day as "isSameDay", t.state, t.assignee_id as "assigneeId", usr.name as "assigneeName", t.crew_id as "crewId", t.sequence, t.departing_booking_id as "departingBookingId", t.arriving_booking_id as "arrivingBookingId",
      (select coalesce(pol.check_in_time, '15:00') from policy pol where pol.property_id = t.property_id limit 1) as "arrivalTime",
      (select ${ARRIVAL_HOUR} from booking b where b.id = t.arriving_booking_id) as "expectedAt",
      coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'about', case when n.subject_id = t.arriving_booking_id then 'next' else 'last' end) order by n.created_at)
        from note n where n.subject_type = 'booking' and n.visibility = 'cleaners' and n.subject_id in (t.arriving_booking_id, t.departing_booking_id)), '[]') as told,
      ${NEXT_ARRIVAL} as "nextArrival",
      t.escalated_level as "escalatedLevel", t.last_change as "lastChange", t.progress, t.photos, t.notes, t.checklist_id as "checklistId", p.address, place.lat, place.lng
      from turnover_task t join property p on p.id = t.property_id join unit u on u.id = t.unit_id left join "user" usr on usr.id = t.assignee_id
        left join booking_engine_settings place on place.property_id = t.property_id`;
  }
  async tasksOn(
    date: string,
    opts: { propertyId?: string; assigneeId?: string; includeCancelled?: boolean } = {},
  ): Promise<TaskRow[]> {
    return rawRows<TaskRow>(
      this.tx,
      sql`${this.taskSelect()} where t.date = ${date} ${opts.propertyId ? sql`and t.property_id = ${opts.propertyId}` : sql``} ${opts.assigneeId ? sql`and t.assignee_id = ${opts.assigneeId}` : sql``} ${opts.includeCancelled ? sql`` : sql`and t.state <> 'cancelled'`}
        order by t.is_same_day desc, t.window_to, t.sequence nulls last, t.id`,
    );
  }
  /** Tasks from `from` to `to` inclusive, by day then deadline: the multi-day turnover board. */
  async tasksBetween(from: string, to: string): Promise<TaskRow[]> {
    return rawRows<TaskRow>(
      this.tx,
      sql`${this.taskSelect()} where t.date between ${from}::date and ${to}::date and t.state <> 'cancelled'
        order by t.date, t.is_same_day desc, t.window_to, t.sequence nulls last, t.id`,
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
  /** Same-day changeovers still without a cleaner, from yesterday on (`today` defaults to the database's date). */
  async openSameDayTasks(
    today?: string,
  ): Promise<
    Array<ExistingTask & { timezone: string; propertyId: string; escalatedLevel: string | null }>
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
      escalated_level: string | null;
    }>(
      this.tx,
      sql`select t.id, t.unit_id, t.date::text, t.type, t.window_from, t.window_to, t.is_same_day, t.departing_booking_id, t.arriving_booking_id, t.state, t.assignee_id, p.timezone, t.property_id, t.escalated_level
        from turnover_task t join property p on p.id = t.property_id where t.is_same_day and t.assignee_id is null and t.state in ('planned','assigned') and t.date >= ${today ? sql`${today}::date` : sql`current_date`} - 1`,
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
      escalatedLevel: r.escalated_level,
    }));
  }
  async markEscalated(id: string, level: string): Promise<void> {
    await this.tx
      .update(s.turnoverTask)
      .set({ escalatedLevel: level, updatedAt: sql`now()` })
      .where(eq(s.turnoverTask.id, id));
  }

  // ---- assignment and state (OPS-2, spec 08 §8.7) -----------------------------------

  async assign(
    id: string,
    assigneeId: string | null,
    crewId: string | null,
    sequence?: number,
    travelMinutesEstimate?: number,
  ): Promise<void> {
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
        crewId,
        state: next.value,
        sequence: sequence ?? null,
        travelMinutesEstimate: travelMinutesEstimate ?? null,
        escalatedLevel: null,
        updatedAt: sql`now()`,
      })
      .where(eq(s.turnoverTask.id, id));
  }
  async setState(
    id: string,
    to: TaskState,
    patch: Partial<{
      progress: TaskRow["progress"];
      photos: TaskRow["photos"];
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
      accepted: { acceptedAt: sql`now()` },
      on_site: { startedAt: sql`now()` },
      done: { doneAt: sql`now()` },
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
    return next.value;
  }
  async saveProgress(
    id: string,
    progress: TaskRow["progress"],
    photos: TaskRow["photos"],
  ): Promise<void> {
    await this.tx
      .update(s.turnoverTask)
      .set({ progress, photos, updatedAt: sql`now()` })
      .where(eq(s.turnoverTask.id, id));
  }
  async setUnitStatus(unitId: string, status: string): Promise<void> {
    await this.tx.update(s.unit).set({ status }).where(eq(s.unit.id, unitId));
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
  async insertChecklist(c: {
    id: string;
    name: string;
    taskType: string;
    items: Array<{ key: string; label: string; requiresPhoto: boolean }>;
  }): Promise<void> {
    await this.tx
      .insert(s.checklist)
      .values({ id: c.id, orgId: this.orgId, name: c.name, taskType: c.taskType, items: c.items });
  }
  async listChecklists(): Promise<
    Array<{
      id: string;
      name: string;
      taskType: string;
      items: Array<{ key: string; label: string; requiresPhoto: boolean }>;
    }>
  > {
    const rows = await this.tx
      .select()
      .from(s.checklist)
      .where(isNull(s.checklist.archivedAt))
      .orderBy(asc(s.checklist.name));
    return rows.map((r) => ({ id: r.id, name: r.name, taskType: r.taskType, items: r.items }));
  }
  async checklistFor(taskType: string): Promise<{
    id: string;
    items: Array<{ key: string; label: string; requiresPhoto: boolean }>;
  } | null> {
    const [r] = await this.tx
      .select()
      .from(s.checklist)
      .where(and(eq(s.checklist.taskType, taskType), isNull(s.checklist.archivedAt)))
      .limit(1);
    return r ? { id: r.id, items: r.items } : null;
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
      createdBy: b.createdBy ?? null,
    });
  }
  async cancelBlock(
    id: string,
  ): Promise<{ propertyId: string; roomTypeId: string; dateFrom: string; dateTo: string } | null> {
    const [b] = await this.tx.select().from(s.unitBlock).where(eq(s.unitBlock.id, id)).limit(1);
    if (!b) return null;
    await this.tx
      .update(s.unitBlock)
      .set({ cancelledAt: sql`now()` })
      .where(eq(s.unitBlock.id, id));
    return {
      propertyId: b.propertyId,
      roomTypeId: b.roomTypeId,
      dateFrom: b.dateFrom,
      dateTo: b.dateTo,
    };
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
    }>
  > {
    return rawRows(
      this.tx,
      sql`select b.id, b.property_id as "propertyId", p.title as "propertyTitle", b.room_type_id as "roomTypeId", b.unit_id as "unitId", u.name as "unitName", b.date_from::text as "dateFrom", b.date_to::text as "dateTo", b.reason, b.reduces_availability as "reducesAvailability", b.note
      from unit_block b join property p on p.id = b.property_id left join unit u on u.id = b.unit_id where b.cancelled_at is null ${propertyId ? sql`and b.property_id = ${propertyId}` : sql``} and b.date_to >= current_date - 30 order by b.date_from`,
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
    photos?: string[];
    blocksAvailability?: boolean;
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
      photos: i.photos ?? [],
      blocksAvailability: i.blocksAvailability ?? false,
    });
  }
  async updateIssue(
    id: string,
    patch: Partial<{
      state: string;
      assigneeId: string | null;
      vendor: string | null;
      costMinor: number | null;
      rebillToOwner: boolean;
      ownerExpenseId: string | null;
      severity: string;
    }>,
  ): Promise<void> {
    await this.tx
      .update(s.maintenanceIssue)
      .set({ ...patch, ...(patch.state === "closed" ? { closedAt: sql`now()` } : {}) })
      .where(eq(s.maintenanceIssue.id, id));
  }
  async recentIssues(limit = 20): Promise<RecentIssue[]> {
    return rawRows<RecentIssue>(
      this.tx,
      sql`select i.id, i.description, p.title as "propertyTitle", u.name as "unitName", i.category, i.state, i.created_at::text as "createdAt", usr.name as "assigneeName", i.reported_via as "reportedVia"
        from maintenance_issue i join property p on p.id = i.property_id left join unit u on u.id = i.unit_id left join "user" usr on usr.id = i.assignee_id
        where i.state <> 'closed' or i.closed_at > now() - interval '7 days'
        order by i.state = 'closed', i.created_at desc limit ${limit}`,
    );
  }
  async listIssues(
    opts: { propertyId?: string; open?: boolean; assigneeId?: string } = {},
  ): Promise<
    Array<{
      id: string;
      propertyId: string;
      propertyTitle: string;
      unitId: string | null;
      unitName: string | null;
      severity: string;
      category: string;
      description: string;
      state: string;
      blocksAvailability: boolean;
      assigneeId: string | null;
      vendor: string | null;
      costMinor: number | null;
      rebillToOwner: boolean;
      reportedVia: string;
      createdAt: string;
      photos: string[];
    }>
  > {
    return rawRows(
      this.tx,
      sql`select i.id, i.property_id as "propertyId", p.title as "propertyTitle", i.unit_id as "unitId", u.name as "unitName", i.severity, i.category, i.description, i.state, i.blocks_availability as "blocksAvailability", i.assignee_id as "assigneeId", i.vendor, i.cost_minor::float8 as "costMinor", i.rebill_to_owner as "rebillToOwner", i.reported_via as "reportedVia", i.created_at as "createdAt", i.photos
      from maintenance_issue i join property p on p.id = i.property_id left join unit u on u.id = i.unit_id
      where true ${opts.propertyId ? sql`and i.property_id = ${opts.propertyId}` : sql``} ${opts.open ? sql`and i.state <> 'closed'` : sql``} ${opts.assigneeId ? sql`and i.assignee_id = ${opts.assigneeId}` : sql``}
      order by case i.severity when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, i.created_at desc`,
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
  }): Promise<void> {
    await this.tx.insert(s.note).values({
      id: Id.next(),
      orgId: this.orgId,
      subjectType: n.subjectType,
      subjectId: n.subjectId,
      body: n.body,
      authorId: n.authorId,
      pinned: n.pinned ?? false,
      visibility: n.readers ?? "staff",
    });
  }
  /** Takes a note away; false when there is none. The activity log keeps that somebody did. */
  async removeNote(subjectType: string, subjectId: string, id: string): Promise<boolean> {
    const gone = await this.tx
      .delete(s.note)
      .where(
        and(
          eq(s.note.id, id),
          eq(s.note.subjectType, subjectType),
          eq(s.note.subjectId, subjectId),
        ),
      )
      .returning({ id: s.note.id });
    return gone.length > 0;
  }
  async notesFor(
    subjectType: string,
    subjectId: string,
  ): Promise<
    Array<{
      id: string;
      body: string;
      pinned: boolean;
      readers: NoteReaders;
      authorId: string | null;
      createdAt: string;
    }>
  > {
    const rows = await this.tx
      .select()
      .from(s.note)
      .where(and(eq(s.note.subjectType, subjectType), eq(s.note.subjectId, subjectId)))
      .orderBy(sql`${s.note.pinned} desc, ${s.note.createdAt} desc`);
    return rows.map((r) => ({
      id: r.id,
      body: r.body,
      pinned: r.pinned,
      readers: r.visibility,
      authorId: r.authorId,
      createdAt: r.createdAt,
    }));
  }

  // ---- access credentials (INV-14, INV-7) ----------------------------------------------

  async activeCredentials(bookingId: string): Promise<
    Array<{
      id: string;
      propertyId: string;
      unitId: string | null;
      type: CredentialType;
      providerRef: string | null;
      valueMasked: string;
      validFrom: string;
      validTo: string;
      /** Set for the code of a place the guest is moving out of: it stops then. */
      revokeAfter: string | null;
      deliveryState: string;
    }>
  > {
    const rows = await this.tx
      .select()
      .from(s.accessCredential)
      .where(and(eq(s.accessCredential.bookingId, bookingId), isNull(s.accessCredential.revokedAt)))
      // the one that opens the guest's door now comes first
      .orderBy(
        sql`${s.accessCredential.revokeAfter} is not null`,
        desc(s.accessCredential.issuedAt),
        s.accessCredential.id,
      );
    return rows.map((r) => ({
      id: r.id,
      propertyId: r.propertyId,
      unitId: r.unitId,
      type: r.type as CredentialType,
      providerRef: r.providerRef,
      valueMasked: r.valueMasked,
      validFrom: r.validFrom,
      validTo: r.validTo,
      revokeAfter: r.revokeAfter,
      deliveryState: r.deliveryState,
    }));
  }
  async insertCredential(c: {
    id: string;
    propertyId: string;
    bookingId: string;
    unitId: string | null;
    type: CredentialType;
    valueEnc: string;
    value: string;
    window: CredentialWindow;
    providerRef: string | null;
    issuedBy: string;
  }): Promise<void> {
    // INV-7 / PCI-3: the scanner raises rather than writes; the sealed value is opaque to the database check
    if (/\d{13,19}/.test(c.value) || /\d{13,19}/.test(c.providerRef ?? ""))
      throw new RangeError("credential value looks like a card number (INV-7)");
    await this.tx.insert(s.accessCredential).values({
      id: c.id,
      orgId: this.orgId,
      propertyId: c.propertyId,
      bookingId: c.bookingId,
      unitId: c.unitId,
      type: c.type,
      valueEnc: c.valueEnc,
      valueMasked: maskCredential(c.value),
      validFrom: c.window.validFrom,
      validTo: c.window.validTo,
      providerRef: c.providerRef,
      issuedBy: c.issuedBy,
    });
  }
  async revokeCredential(id: string, reason: string): Promise<void> {
    await this.tx
      .update(s.accessCredential)
      .set({ revokedAt: sql`now()`, revokeReason: reason })
      .where(eq(s.accessCredential.id, id));
  }
  /** The code goes on working until `at`, then `endingCredentials` hands it over to be revoked. */
  async endCredentialAt(id: string, at: string, reason: string): Promise<void> {
    await this.tx
      .update(s.accessCredential)
      .set({ revokeAfter: at, revokeReason: reason })
      .where(eq(s.accessCredential.id, id));
  }
  async endingCredentials(
    now: string,
  ): Promise<Array<{ id: string; unitRef: string; providerRef: string | null; reason: string }>> {
    return rawRows(
      this.tx,
      sql`select id, coalesce(unit_id, property_id) as "unitRef", provider_ref as "providerRef", coalesce(revoke_reason, 'over') as reason
        from access_credential where revoked_at is null and revoke_after <= ${now} order by revoke_after for update skip locked`,
    );
  }
  async credentialSecret(id: string): Promise<string | null> {
    const [r] = await this.tx
      .select({ v: s.accessCredential.valueEnc })
      .from(s.accessCredential)
      .where(eq(s.accessCredential.id, id))
      .limit(1);
    return r?.v ?? null;
  }
  /** Bookings with dates changed or cancelled since a moment, still holding an active credential (the INV-14 sweep). */
  async credentialsNeedingAction(): Promise<
    Array<{
      credentialId: string;
      bookingId: string;
      status: string;
      arrivalDate: string;
      departureDate: string;
      validFrom: string;
      validTo: string;
      propertyId: string;
      unitId: string | null;
      timezone: string;
      type: CredentialType;
    }>
  > {
    return rawRows(
      this.tx,
      sql`select c.id as "credentialId", c.booking_id as "bookingId", b.status, b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate", c.valid_from as "validFrom", c.valid_to as "validTo", c.property_id as "propertyId", c.unit_id as "unitId", p.timezone, c.type
      from access_credential c join booking b on b.id = c.booking_id join property p on p.id = b.property_id where c.revoked_at is null`,
    );
  }
  async unitIds(propertyId: string): Promise<
    Array<{
      id: string;
      name: string;
      roomTypeId: string;
      status: string;
      attributes: Record<string, unknown>;
      access: Record<string, unknown>;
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
      access: u.access as Record<string, unknown>,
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
