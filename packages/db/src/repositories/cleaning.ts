import { sql, type SQL } from "drizzle-orm";
import {
  checklistFor,
  cleaningHabits,
  Id,
  parseCleaningHabits,
  USUAL_CLEANING,
  type Checklist,
  type ChecklistItem,
  type CleaningHabits,
} from "@pms/core";
import { SYSTEM_ROLES, SYSTEM_ROLE_TABLE } from "@pms/authz";
import { todayThere } from "../moments.js";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { askNews } from "./outbox.js";

/** Minutes the whole place takes, for a query with its `property p` and `organization o`. */
export const WHOLE_MINUTES = sql`coalesce((p.settings->'cleaning'->>'minutes')::int, (o.settings->'cleaning'->>'minutes')::int, ${USUAL_CLEANING.minutes}::int)`;

const MAY_CLEAN = SYSTEM_ROLES.filter((r) => SYSTEM_ROLE_TABLE[r].allow.has("turnover:complete"));
/** An access `g` that lets a person of the team finish a clean today. */
export const LETS_CLEAN = sql`(g.subject_type = 'user' and g.revoked_at is null and (g.expires_at is null or g.expires_at > now())
  and g.role_key in (${sql.join(
    MAY_CLEAN.map((r) => sql`${r}`),
    sql`, `,
  )}))`;

/**
 * Who cleans a place regularly (CLN-2), for a query with its `property p` and `organization o`: what
 * the place says itself, else what holds for all of them. Only while that person is on the team.
 */
const REGULAR = sql`(select g.subject_id from "grant" g where g.org_id = p.org_id and ${LETS_CLEAN}
  and g.subject_id = (case when jsonb_exists(p.settings->'cleaning', 'who') then p.settings->'cleaning'->>'who' else o.settings->'cleaning'->>'who' end)::uuid limit 1)`;
/** The crew somebody is in, if any. */
const crewOf = (who: SQL) =>
  sql`(select m.crew_id from crew_member m join crew cr on cr.id = m.crew_id and cr.archived_at is null where m.user_id = ${who} order by cr.name desc limit 1)`;

/** What a change of who cleans regularly did: the cleans that changed hands, and those agreed before. */
export interface FollowedRegular {
  moved: number;
  stay: number;
}

/** Who cleaned a place regularly before something was changed. */
export interface CleanedRegularly {
  propertyId: string;
  who: string | null;
}

/** How places are cleaned, and what is ticked off there (spec 08 §8.6, OPS-13, OPS-14). */
export class DrizzleCleaningRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** What holds for all places, and every place with what it says of its own. */
  async habits(): Promise<{
    all: CleaningHabits;
    places: Array<{ propertyId: string; title: string; own: Partial<CleaningHabits> }>;
  }> {
    const [org] = await rawRows<{ said: unknown }>(
      this.tx,
      sql`select settings->'cleaning' as said from organization where id = ${this.orgId}`,
    );
    const places = await rawRows<{ propertyId: string; title: string; said: unknown }>(
      this.tx,
      sql`select id as "propertyId", title, settings->'cleaning' as said from property
        where org_id = ${this.orgId} and archived_at is null order by title, id`,
    );
    return {
      all: cleaningHabits(org?.said),
      places: places.map(({ said, ...p }) => ({ ...p, own: parseCleaningHabits(said) })),
    };
  }
  async habitsOf(propertyId: string): Promise<CleaningHabits> {
    const [r] = await rawRows<{ everywhere: unknown; here: unknown }>(
      this.tx,
      sql`select o.settings->'cleaning' as everywhere, p.settings->'cleaning' as here
        from property p join organization o on o.id = p.org_id where p.id = ${propertyId}`,
    );
    return cleaningHabits(r?.everywhere, r?.here);
  }
  /** Say how all places are cleaned (null), or what is different at one. Nothing said: as elsewhere. */
  async setHabits(propertyId: string | null, said: Partial<CleaningHabits>): Promise<void> {
    const value = JSON.stringify(parseCleaningHabits(said));
    await this.tx.execute(
      propertyId === null
        ? sql`update organization set settings = jsonb_set(settings, '{cleaning}', ${value}::jsonb), updated_at = now() where id = ${this.orgId}`
        : sql`update property set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{cleaning}', ${value}::jsonb), updated_at = now() where id = ${propertyId} and org_id = ${this.orgId}`,
    );
  }

  /** Who cleans a place regularly, and in which crew they are. */
  async regularOf(propertyId: string): Promise<{ id: string; crewId: string | null } | null> {
    const [r] = await rawRows<{ id: string; crewId: string | null }>(
      this.tx,
      sql`select r.who as id, ${crewOf(sql`r.who`)} as "crewId"
        from property p join organization o on o.id = p.org_id cross join lateral (select ${REGULAR} as who) r
        where p.id = ${propertyId} and r.who is not null`,
    );
    return r ?? null;
  }
  /** Who cleans regularly, place by place: everywhere, or at one of them. */
  async regulars(propertyId: string | null = null): Promise<CleanedRegularly[]> {
    return rawRows(
      this.tx,
      sql`select p.id as "propertyId", ${REGULAR} as who from property p join organization o on o.id = p.org_id
        where p.org_id = ${this.orgId} and p.archived_at is null and (${propertyId}::uuid is null or p.id = ${propertyId}::uuid)`,
    );
  }
  /**
   * Where somebody else cleans regularly than before (CLN-2), the cleans to come follow: those that
   * nobody has, and those the one before had by themselves and without a yes. What a person gave out,
   * or somebody said yes to, stays with whoever has it.
   */
  async followRegular(
    before: readonly CleanedRegularly[],
    nowIso: string,
  ): Promise<FollowedRegular> {
    if (before.length === 0) return { moved: 0, stay: 0 };
    const nobodys = sql`(t.state = 'planned' and t.assignee_id is null)`;
    const itself = (was: SQL) =>
      sql`(t.state = 'assigned' and t.assigned_by is null and t.assignee_id = ${was})`;
    const [r] = await rawRows<FollowedRegular>(
      this.tx,
      sql`with place as (
          select p.id, x.who as was, r.who, ${crewOf(sql`r.who`)} as crew, ${todayThere(nowIso)} as today
          from jsonb_to_recordset(${JSON.stringify(before)}::jsonb) as x("propertyId" uuid, who uuid)
            join property p on p.id = x."propertyId" and p.org_id = ${this.orgId} join organization o on o.id = p.org_id
            cross join lateral (select ${REGULAR} as who) r
          where r.who is distinct from x.who
        ), next as (
          select t.id, pl.was, pl.crew, case when not jsonb_path_exists(t.declined, '$[*] ? (@.by == $who)', jsonb_build_object('who', pl.who)) then pl.who end as who
          from place pl join turnover_task t on t.property_id = pl.id
          where t.date >= pl.today and t.type not in ('inspection', 'linen') and (${nobodys} or ${itself(sql`pl.was`)})
        ), moved as (
          update turnover_task t set assignee_id = n.who, crew_id = case when n.who is not null then n.crew end, assigned_by = null,
            state = case when n.who is null then 'planned' else 'assigned' end, escalated_level = null, updated_at = now()
          from next n where t.id = n.id and t.assignee_id is distinct from n.who and (${nobodys} or ${itself(sql`n.was`)})
          returning t.id
        )
        select (select count(*)::int from moved) as moved,
          (select count(*)::int from place pl join turnover_task t on t.property_id = pl.id and t.assignee_id = pl.was and t.date >= pl.today
            where t.type not in ('inspection', 'linen') and t.state in ('assigned', 'accepted') and not ${itself(sql`pl.was`)}) as stay`,
    );
    if (r!.moved > 0) await askNews(this.tx, this.orgId);
    return r!;
  }
  /** One person cleans regularly at all places, also at those that come later, or at just these. */
  async cleansAt(userId: string, at: "all" | readonly string[]): Promise<void> {
    const who = sql`jsonb_build_object('who', ${userId}::text)`;
    await this.tx.execute(
      at === "all"
        ? sql`update organization set settings = jsonb_set(settings, '{cleaning}', coalesce(settings->'cleaning', '{}'::jsonb) || ${who}), updated_at = now() where id = ${this.orgId}`
        : sql`update organization set settings = settings #- '{cleaning,who}', updated_at = now() where id = ${this.orgId} and settings->'cleaning'->>'who' = ${userId}`,
    );
    const here = at === "all" ? [] : at;
    await this.tx.execute(
      sql`update property set settings = settings #- '{cleaning,who}', updated_at = now()
        where org_id = ${this.orgId} and not id = any(${uuids(here)}) and ${at === "all" ? sql`jsonb_exists(settings->'cleaning', 'who')` : sql`settings->'cleaning'->>'who' = ${userId}`}`,
    );
    if (here.length > 0)
      await this.tx.execute(
        sql`update property set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{cleaning}', coalesce(settings->'cleaning', '{}'::jsonb) || ${who}), updated_at = now()
          where org_id = ${this.orgId} and id = any(${uuids(here)}) and settings->'cleaning'->>'who' is distinct from ${userId}`,
      );
  }
  /** Somebody does not clean here any more: where they did regularly, nobody does until a person is named. */
  async noLongerRegular(userId: string): Promise<void> {
    await this.tx.execute(
      sql`update property set settings = jsonb_set(settings, '{cleaning,who}', 'null'::jsonb), updated_at = now()
        where org_id = ${this.orgId} and settings->'cleaning'->>'who' = ${userId}`,
    );
    await this.tx.execute(
      sql`update organization set settings = settings #- '{cleaning,who}', updated_at = now()
        where id = ${this.orgId} and settings->'cleaning'->>'who' = ${userId}`,
    );
  }

  /** Every list: those for all places, and what single places need besides. */
  async checklists(): Promise<Checklist[]> {
    return rawRows(
      this.tx,
      sql`select c.task_type as "taskType", c.property_id as "propertyId", c.items from checklist c
        left join property p on p.id = c.property_id
        where c.org_id = ${this.orgId} and c.archived_at is null and (c.property_id is null or p.archived_at is null)
        order by p.title nulls first, c.task_type`,
    );
  }
  async checklistFor(taskType: string, propertyId: string): Promise<ChecklistItem[]> {
    return checklistFor(await this.checklists(), taskType, propertyId);
  }
  /** The list of one kind of clean, everywhere (null) or at one place, as it is from now on; an empty one is none. */
  async saveChecklist(c: {
    taskType: string;
    propertyId: string | null;
    items: readonly ChecklistItem[];
  }): Promise<void> {
    const here = sql`org_id = ${this.orgId} and archived_at is null and task_type = ${c.taskType} and property_id is not distinct from ${c.propertyId}::uuid`;
    if (c.items.length === 0) {
      await this.tx.execute(sql`update checklist set archived_at = now() where ${here}`);
      return;
    }
    const items = JSON.stringify(c.items);
    const was = await rawRows<{ id: string }>(
      this.tx,
      sql`update checklist set items = ${items}::jsonb where ${here} returning id`,
    );
    if (was.length === 0)
      await this.tx
        .execute(sql`insert into checklist (id, org_id, property_id, name, task_type, items)
        values (${Id.next()}, ${this.orgId}, ${c.propertyId}::uuid, ${c.taskType}, ${c.taskType}, ${items}::jsonb)
        on conflict do nothing`);
  }
}
