import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { bytea } from "./bytea.js";
import { organization } from "./identity.js";
import { maintenanceIssue, turnoverTask } from "./operations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * A photo taken at a clean (spec 08 OPS-8): small, made smaller on the phone that took it, and gone
 * after the time in which somebody could still complain.
 */
export const cleanPhoto = pgTable(
  "clean_photo",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    taskId: uuid("task_id")
      .notNull()
      .references(() => turnoverTask.id, { onDelete: "cascade" }),
    /** The step of the checklist it proves; null for a photo of a problem. */
    itemKey: text("item_key"),
    issueId: uuid("issue_id").references(() => maintenanceIssue.id, { onDelete: "cascade" }),
    bytes: bytea("bytes").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    takenBy: uuid("taken_by"),
    takenAt: ts("taken_at").notNull(),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    // a phone that lost its connection sends the same photo again; one photo of an open room may
    // prove two steps, though
    unique("clean_photo_once").on(t.taskId, t.itemKey, t.issueId, t.sha256).nullsNotDistinct(),
    index("clean_photo_issue_idx")
      .on(t.issueId)
      .where(sql`${t.issueId} is not null`),
    index("clean_photo_age_idx").on(t.createdAt),
  ],
);
