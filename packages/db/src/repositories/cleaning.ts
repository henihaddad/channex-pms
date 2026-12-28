import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { Id, LocalDate, type Crypto, type TaskState } from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";

const ISO = (column: SQL) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/** Work that is still somebody's: neither finished nor called off. */
const OPEN = sql`('planned', 'assigned', 'accepted', 'on_site')`;

export interface CleanerRow {
  id: string;
  name: string;
  email: string | null;
  /** Digits with the country code. */
  phone: string | null;
  language: string;
  seenAt: string | null;
}

/** How many cleans somebody finished in a month ("2026-12"). */
export interface FinishedCleans {
  month: string;
  n: number;
}

export interface CleanerListRow extends CleanerRow {
  /** The homes that are theirs as a rule. */
  homes: string[];
  /** Finished this month and in the one before it, the latest first. */
  finished: FinishedCleans[];
  /** Open jobs in the two weeks from today on. */
  ahead: number;
  next: { date: string; title: string } | null;
}

/** A home as the "who cleans what" list shows it. */
export interface CleanedHome {
  propertyId: string;
  title: string;
  assigneeId: string | null;
  assigneeName: string | null;
  /** The words on how to get in; null when nobody wrote them down. */
  access: string | null;
  /** Cleans in the two weeks from today on that nobody is down for. */
  nobody: number;
}

/** One of a cleaner's jobs, with what they need to do it and nothing else. */
export interface CleanerJobRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  unitName: string;
  oneUnit: boolean;
  timezone: string;
  address: Record<string, string>;
  date: string;
  type: string;
  windowFrom: string;
  windowTo: string;
  isSameDay: boolean;
  state: TaskState;
  notes: string | null;
  progress: Array<{ key: string; done: boolean; photoRef?: string }>;
  guestsLeftAt: string | null;
  /** The next people to sleep there: how many beds to make, and by when. */
  arrival: { date: string; time: string; guests: number } | null;
}

export interface CleanPhotoRow {
  id: string;
  taskId: string;
  itemKey: string | null;
  issueId: string | null;
  takenAt: string;
}

/** Cleaners without an account, who cleans which home, and the photos of a clean (spec 08 §8.7a). */
export class DrizzleCleaningRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  // ---- cleaners -----------------------------------------------------------------------

  async list(today: string): Promise<CleanerListRow[]> {
    const rows = await rawRows<Omit<CleanerListRow, "finished">>(
      this.tx,
      sql`select c.id, c.name, c.email, c.phone, c.language, ${ISO(sql`c.seen_at`)} as "seenAt",
          coalesce((select array_agg(p.title order by p.title) from home_cleaning h join property p on p.id = h.property_id
            where h.assignee_id = c.id and p.archived_at is null), '{}') as homes,
          (select count(*)::int from turnover_task t where t.assignee_id = c.id and t.state in ${OPEN}
            and t.date between ${today}::date and ${today}::date + 14) as ahead,
          (select json_build_object('date', t.date::text, 'title', p.title) from turnover_task t join property p on p.id = t.property_id
            where t.assignee_id = c.id and t.state in ${OPEN} and t.date >= ${today}::date order by t.date, t.window_to, t.id limit 1) as next
        from cleaner c where c.archived_at is null order by lower(c.name), c.id`,
    );
    const finished = await this.finished(
      rows.map((r) => r.id),
      today,
    );
    return rows.map((r) => ({ ...r, finished: finished.get(r.id)! }));
  }

  /** What everybody finished this month and the last: what a host pays for, and what is asked for. */
  async finished(
    assigneeIds: readonly string[],
    today: string,
  ): Promise<Map<string, FinishedCleans[]>> {
    const first = LocalDate.parse(`${today.slice(0, 7)}-01`);
    const months = [today.slice(0, 7), first.minusDays(1).toString().slice(0, 7)];
    const out = new Map(assigneeIds.map((id) => [id, months.map((month) => ({ month, n: 0 }))]));
    if (assigneeIds.length === 0) return out;
    const rows = await rawRows<{ id: string; month: string; n: number }>(
      this.tx,
      sql`select assignee_id as id, to_char(date, 'YYYY-MM') as month, count(*)::int as n from turnover_task
          where assignee_id in (${sql.join(
            assigneeIds.map((x) => sql`${x}`),
            sql`, `,
          )}) and state in ('done', 'inspected') and date >= ${`${months[1]!}-01`}::date and date <= ${today}::date
          group by 1, 2`,
    );
    for (const r of rows) {
      const m = out.get(r.id)?.find((x) => x.month === r.month);
      if (m) m.n = r.n;
    }
    return out;
  }

  async get(id: string): Promise<CleanerRow | null> {
    const [r] = await rawRows<CleanerRow>(
      this.tx,
      sql`select id, name, email, phone, language, ${ISO(sql`seen_at`)} as "seenAt" from cleaner
          where id = ${id} and archived_at is null`,
    );
    return r ?? null;
  }

  async create(c: {
    name: string;
    email: string | null;
    phone: string | null;
    language: string;
    createdBy: string | null;
  }): Promise<string> {
    const id = Id.next();
    const token = this.crypto.randomToken(32);
    await this.tx.insert(s.cleaner).values({
      ...c,
      id,
      orgId: this.orgId,
      tokenHash: this.crypto.sha256Hex(token),
      tokenEnc: await this.crypto.seal(token),
    });
    return id;
  }

  async change(
    id: string,
    patch: { name: string; email: string | null; phone: string | null; language: string },
  ): Promise<void> {
    await this.tx
      .update(s.cleaner)
      .set({ ...patch, updatedAt: sql`now()` })
      .where(and(eq(s.cleaner.id, id), isNull(s.cleaner.archivedAt)));
  }

  /** The way to their page; the same until somebody asks for a new one. */
  async token(id: string): Promise<string | null> {
    const [r] = await rawRows<{ token_enc: string }>(
      this.tx,
      sql`select token_enc from cleaner where id = ${id} and archived_at is null`,
    );
    return r ? this.crypto.open(r.token_enc) : null;
  }

  /**
   * A new address for the page: the old one stops working at once, and a phone that opened it no
   * longer rings, because it may be a stranger's.
   */
  async renewLink(id: string): Promise<void> {
    await this.silence(id);
    const token = this.crypto.randomToken(32);
    await this.tx
      .update(s.cleaner)
      .set({
        tokenHash: this.crypto.sha256Hex(token),
        tokenEnc: await this.crypto.seal(token),
        seenAt: null,
        updatedAt: sql`now()`,
      })
      .where(and(eq(s.cleaner.id, id), isNull(s.cleaner.archivedAt)));
  }

  private async silence(id: string): Promise<void> {
    await this.tx
      .delete(s.pushDevice)
      .where(and(eq(s.pushDevice.orgId, this.orgId), eq(s.pushDevice.personId, id)));
  }

  async seen(id: string, nowIso: string): Promise<void> {
    await this.tx.update(s.cleaner).set({ seenAt: nowIso }).where(eq(s.cleaner.id, id));
  }

  /**
   * Somebody who no longer cleans here: their link stops working, their open jobs are nobody's
   * again and no home is theirs any more. What they did stays theirs. Returns the open jobs.
   */
  async remove(id: string, today: string): Promise<{ id: string; date: string }[]> {
    await this.silence(id);
    await this.tx
      .update(s.cleaner)
      .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(s.cleaner.id, id));
    await this.tx
      .update(s.homeCleaning)
      .set({ assigneeId: null, updatedAt: sql`now()` })
      .where(eq(s.homeCleaning.assigneeId, id));
    return rawRows<{ id: string; date: string }>(
      this.tx,
      sql`update turnover_task set assignee_id = null, state = 'planned', accepted_at = null, started_at = null,
            escalated_level = null, updated_at = now()
          where assignee_id = ${id} and state in ${OPEN} and date >= ${today}::date
          returning id, date::text`,
    );
  }

  // ---- homes --------------------------------------------------------------------------

  async homes(today: string): Promise<CleanedHome[]> {
    const rows = await rawRows<Omit<CleanedHome, "access"> & { access_enc: string | null }>(
      this.tx,
      sql`select p.id as "propertyId", p.title, h.assignee_id as "assigneeId", coalesce(u.name, c.name) as "assigneeName", h.access_enc,
          (select count(*)::int from turnover_task t where t.property_id = p.id and t.assignee_id is null
            and t.state = 'planned' and t.date between ${today}::date and ${today}::date + 14) as nobody
        from property p left join home_cleaning h on h.property_id = p.id
        left join "user" u on u.id = h.assignee_id left join cleaner c on c.id = h.assignee_id
        where p.archived_at is null order by p.title, p.id`,
    );
    return Promise.all(
      rows.map(async ({ access_enc, ...r }) => ({
        ...r,
        access: access_enc ? await this.crypto.open(access_enc) : null,
      })),
    );
  }

  async home(propertyId: string): Promise<{ assigneeId: string | null; access: string | null }> {
    const [r] = await rawRows<{ assignee_id: string | null; access_enc: string | null }>(
      this.tx,
      sql`select assignee_id, access_enc from home_cleaning where property_id = ${propertyId}`,
    );
    return {
      assigneeId: r?.assignee_id ?? null,
      access: r?.access_enc ? await this.crypto.open(r.access_enc) : null,
    };
  }

  async saveHome(
    propertyId: string,
    home: { assigneeId: string | null; access: string | null },
  ): Promise<void> {
    const values = {
      assigneeId: home.assigneeId,
      accessEnc: home.access ? await this.crypto.seal(home.access) : null,
    };
    await this.tx
      .insert(s.homeCleaning)
      .values({ propertyId, orgId: this.orgId, ...values })
      .onConflictDoUpdate({
        target: s.homeCleaning.propertyId,
        set: { ...values, updatedAt: sql`now()` },
      });
  }

  /**
   * The cleans of a home that nobody is down for go to whoever does it as a rule. One they have
   * already said no to is not put to them again. Returns the jobs that found somebody.
   */
  async giveOpen(
    propertyId: string,
    assigneeId: string,
    from: string,
  ): Promise<{ id: string; date: string; windowFrom: string; windowTo: string }[]> {
    return rawRows<{ id: string; date: string; windowFrom: string; windowTo: string }>(
      this.tx,
      sql`update turnover_task t set assignee_id = ${assigneeId}, state = 'assigned', escalated_level = null, updated_at = now()
          where t.property_id = ${propertyId} and t.assignee_id is null and t.state = 'planned' and t.date >= ${from}::date
            and not (t.declined @> ${JSON.stringify([{ by: assigneeId }])}::jsonb)
          returning t.id, t.date::text, t.window_from as "windowFrom", t.window_to as "windowTo"`,
    );
  }

  // ---- jobs ---------------------------------------------------------------------------

  /** What a cleaner has from `from` to `to`, both included, in the order in which it has to be done. */
  async jobs(
    assigneeId: string,
    from: string,
    to: string,
    only?: string,
  ): Promise<CleanerJobRow[]> {
    return rawRows<CleanerJobRow>(
      this.tx,
      sql`select t.id, t.property_id as "propertyId", p.title as "propertyTitle", u.name as "unitName",
          (select count(*) = 1 from unit x where x.property_id = p.id and x.archived_at is null) as "oneUnit",
          p.timezone, p.address, t.date::text, t.type, t.window_from as "windowFrom", t.window_to as "windowTo",
          t.is_same_day as "isSameDay", t.state, t.notes, t.progress,
          (select ${ISO(sql`max(coalesce(ss.checked_out_at, ss.guest_left_at))`)} from booking_room br join stay_state ss on ss.booking_room_id = br.id
            where br.booking_id = t.departing_booking_id and (br.assigned_unit_id = t.unit_id or (br.assigned_unit_id is null and u.is_system_managed))) as "guestsLeftAt",
          (select json_build_object('date', br.checkin_date::text,
              'time', coalesce((select x.time from stay_extra x where x.booking_id = b.id and x.kind = 'early_check_in' and x.state = 'confirmed' and x.day = br.checkin_date limit 1),
                (select pol.check_in_time from policy pol where pol.property_id = t.property_id order by pol.id limit 1), '15:00'),
              'guests', coalesce((br.occupancy->>'adults')::int, 0) + coalesce((br.occupancy->>'children')::int, 0) + coalesce((br.occupancy->>'infants')::int, 0))
            from booking b join booking_room br on br.booking_id = b.id
            where b.status <> 'cancelled' and br.checkin_date >= t.date
              and (b.id = t.arriving_booking_id or (b.property_id = t.property_id
                and (br.assigned_unit_id = t.unit_id or (br.assigned_unit_id is null and u.is_system_managed))))
            order by br.checkin_date, (b.property_id = t.property_id) desc, b.id limit 1) as arrival
        from turnover_task t join property p on p.id = t.property_id join unit u on u.id = t.unit_id
        where t.assignee_id = ${assigneeId} and t.state <> 'cancelled' and t.date between ${from}::date and ${to}::date
          ${only ? sql`and t.id = ${only}` : sql``}
        order by t.date, t.sequence nulls last, t.is_same_day desc, t.window_to, p.title, t.id`,
    );
  }

  /** Locks a job for a step of its cleaner; null when it is not theirs (any more). */
  async lockJob(
    id: string,
    assigneeId: string,
  ): Promise<{
    state: TaskState;
    unitId: string;
    propertyId: string;
    date: string;
    type: string;
  } | null> {
    const [r] = await rawRows<{
      state: TaskState;
      unitId: string;
      propertyId: string;
      date: string;
      type: string;
    }>(
      this.tx,
      sql`select state, unit_id as "unitId", property_id as "propertyId", date::text, type from turnover_task
          where id = ${id} and assignee_id = ${assigneeId} for update`,
    );
    return r ?? null;
  }

  /** CLN-5: nobody's again, with who could not, so that the same person is not asked twice. */
  async decline(
    id: string,
    no: { by: string; name: string; at: string; why?: string },
  ): Promise<void> {
    await this.tx.execute(
      sql`update turnover_task set assignee_id = null, state = 'planned', accepted_at = null, started_at = null,
            escalated_level = null, declined = declined || ${JSON.stringify([no])}::jsonb, updated_at = now() where id = ${id}`,
    );
  }

  async saveNote(id: string, note: string | null): Promise<void> {
    await this.tx
      .update(s.turnoverTask)
      .set({ notes: note, updatedAt: sql`now()` })
      .where(eq(s.turnoverTask.id, id));
  }

  /** Problems written down at these cleans, for whoever wrote them and for the team. */
  async problems(
    taskIds: readonly string[],
  ): Promise<{ id: string; taskId: string; description: string; state: string; at: string }[]> {
    if (taskIds.length === 0) return [];
    return rawRows<{ id: string; taskId: string; description: string; state: string; at: string }>(
      this.tx,
      sql`select id, task_id as "taskId", description, state, ${ISO(sql`created_at`)} as at from maintenance_issue
          where task_id in (${sql.join(
            taskIds.map((x) => sql`${x}`),
            sql`, `,
          )}) order by created_at`,
    );
  }

  // ---- photos (OPS-8) -----------------------------------------------------------------

  /** Keeps a photo once: a phone that lost its connection sends it again. Returns its id. */
  async addPhoto(p: {
    taskId: string;
    itemKey: string | null;
    bytes: Uint8Array;
    sha256: string;
    takenAt: string;
  }): Promise<string> {
    const [r] = await this.tx
      .insert(s.cleanPhoto)
      .values({ ...p, id: Id.next(), orgId: this.orgId, size: p.bytes.length })
      .onConflictDoUpdate({
        target: [s.cleanPhoto.taskId, s.cleanPhoto.itemKey, s.cleanPhoto.sha256],
        // the same again: it keeps the id it has
        set: { itemKey: sql`excluded.item_key` },
      })
      .returning({ id: s.cleanPhoto.id });
    return r!.id;
  }

  async countPhotos(taskId: string): Promise<number> {
    const [r] = await rawRows<{ n: number }>(
      this.tx,
      sql`select count(*)::int as n from clean_photo where task_id = ${taskId}`,
    );
    return r?.n ?? 0;
  }

  async photos(taskIds: readonly string[]): Promise<CleanPhotoRow[]> {
    if (taskIds.length === 0) return [];
    return rawRows<CleanPhotoRow>(
      this.tx,
      sql`select id, task_id as "taskId", item_key as "itemKey", issue_id as "issueId", ${ISO(sql`taken_at`)} as "takenAt"
          from clean_photo where task_id in (${sql.join(
            taskIds.map((x) => sql`${x}`),
            sql`, `,
          )}) order by taken_at, id`,
    );
  }

  async photo(id: string): Promise<{
    taskId: string;
    propertyId: string;
    assigneeId: string | null;
    bytes: Uint8Array;
  } | null> {
    const [r] = await this.tx
      .select({
        taskId: s.cleanPhoto.taskId,
        propertyId: s.turnoverTask.propertyId,
        assigneeId: s.turnoverTask.assigneeId,
        bytes: s.cleanPhoto.bytes,
      })
      .from(s.cleanPhoto)
      .innerJoin(s.turnoverTask, eq(s.turnoverTask.id, s.cleanPhoto.taskId))
      .where(eq(s.cleanPhoto.id, id))
      .limit(1);
    return r ?? null;
  }

  /** The photos taken for a problem belong to it from then on. */
  async photosOfProblem(taskId: string, issueId: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.tx.execute(
      sql`update clean_photo set issue_id = ${issueId}, item_key = null where task_id = ${taskId} and issue_id is null
          and id in (${sql.join(
            ids.map((x) => sql`${x}`),
            sql`, `,
          )})`,
    );
  }
}

/** Photos nobody can need any more; those of a problem that is still open stay. */
export async function eraseOldCleanPhotos(tx: Tx, beforeIso: string): Promise<number> {
  const gone = await rawRows<{ id: string }>(
    tx,
    sql`delete from clean_photo ph where ph.created_at < ${beforeIso}
        and not exists (select 1 from maintenance_issue i where i.id = ph.issue_id and i.state <> 'closed')
        returning ph.id`,
  );
  return gone.length;
}

/** Cleaners whose link this is, found before anybody knows whose data to open. */
export async function cleanerByToken(
  tx: Tx,
  tokenHash: string,
): Promise<{ orgId: string; id: string } | null> {
  const [r] = await rawRows<{ org_id: string; id: string }>(
    tx,
    sql`select org_id, id from cleaner where token_hash = ${tokenHash} and archived_at is null`,
  );
  return r ? { orgId: r.org_id, id: r.id } : null;
}
