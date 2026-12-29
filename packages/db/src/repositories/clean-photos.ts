import { eq, sql, type SQL } from "drizzle-orm";
import * as s from "../schema/index.js";
import { isoAt, rawRows, type Tx } from "../tenant.js";

/** A photo of a clean (spec 08 OPS-8), without the picture itself. */
export interface CleanPhoto {
  id: string;
  /** The step of the list it proves. */
  itemKey: string | null;
  /** The problem it shows. With neither of the two it shows how the home was left. */
  issueId: string | null;
  takenAt: string;
}
/** Everything there is of some, the first one taken first; `where` speaks about the photo `ph`. */
export const cleanPhotos = (where: SQL): SQL =>
  sql`(select coalesce(jsonb_agg(jsonb_build_object('id', ph.id, 'itemKey', ph.item_key, 'issueId', ph.issue_id, 'takenAt', ${isoAt(sql`ph.taken_at`)}) order by ph.taken_at, ph.id), '[]'::jsonb) from clean_photo ph where ${where})`;

export interface NewCleanPhoto extends CleanPhoto {
  taskId: string;
  bytes: Uint8Array;
  sha256: string;
  takenBy: string;
}
/** A photo with the picture, and who has to do with it. */
export interface ShownPhoto {
  bytes: Uint8Array;
  issueId: string | null;
  takenBy: string | null;
  /** Whoever has the clean now, and whoever has the repair. */
  cleanerId: string | null;
  repairerId: string | null;
}

export class DrizzleCleanPhotoRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /**
   * The id it is kept under. A phone that heard no answer sends the same one again, and somebody
   * picks the same one twice: it is there once. Null for an id that is not theirs to use.
   */
  async add({ takenAt, ...p }: NewCleanPhoto): Promise<string | null> {
    const [kept] = await this.tx
      .insert(s.cleanPhoto)
      .values({ ...p, takenAt, orgId: this.orgId, size: p.bytes.length })
      .onConflictDoNothing()
      .returning({ id: s.cleanPhoto.id });
    if (kept) return kept.id;
    const [known] = await rawRows<{ id: string }>(
      this.tx,
      sql`select id from clean_photo where task_id = ${p.taskId} and (id = ${p.id} or (sha256 = ${p.sha256}
        and item_key is not distinct from ${p.itemKey} and issue_id is not distinct from ${p.issueId}::uuid)) limit 1`,
    );
    return known?.id ?? null;
  }

  async find(id: string): Promise<ShownPhoto | null> {
    const [r] = await this.tx
      .select({
        bytes: s.cleanPhoto.bytes,
        issueId: s.cleanPhoto.issueId,
        takenBy: s.cleanPhoto.takenBy,
        cleanerId: s.turnoverTask.assigneeId,
        repairerId: s.maintenanceIssue.assigneeId,
      })
      .from(s.cleanPhoto)
      .innerJoin(s.turnoverTask, eq(s.turnoverTask.id, s.cleanPhoto.taskId))
      .leftJoin(s.maintenanceIssue, eq(s.maintenanceIssue.id, s.cleanPhoto.issueId))
      .where(eq(s.cleanPhoto.id, id))
      .limit(1);
    return r ?? null;
  }

  async remove(taskId: string, id: string): Promise<void> {
    await this.tx.execute(sql`delete from clean_photo where id = ${id} and task_id = ${taskId}`);
  }
}
