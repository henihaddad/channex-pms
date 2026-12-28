import { sql } from "drizzle-orm";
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
import { rawRows, type Tx } from "../tenant.js";

/** Minutes the whole place takes, for a query with its `property p` and `organization o`. */
export const WHOLE_MINUTES = sql`coalesce((p.settings->'cleaning'->>'minutes')::int, (o.settings->'cleaning'->>'minutes')::int, ${USUAL_CLEANING.minutes}::int)`;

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
