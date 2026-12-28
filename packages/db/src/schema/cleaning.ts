import { sql } from "drizzle-orm";
import {
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, property, user } from "./identity.js";
import { maintenanceIssue, turnoverTask } from "./operations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
  toDriver: (v) => Buffer.from(v),
});

/**
 * Somebody who cleans for the host and has no account (spec 08 §8.7a). Their own link is their way
 * to their jobs, so its token is found by hash and kept sealed to be shown to the host again. The
 * id stands in `turnover_task.assignee_id` like the id of a team member does.
 */
export const cleaner = pgTable(
  "cleaner",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    name: text("name").notNull(),
    email: text("email"),
    /** With its country code, digits only: what a WhatsApp link needs. */
    phone: text("phone"),
    language: text("language").notNull().default("en"),
    tokenHash: text("token_hash").notNull().unique(),
    tokenEnc: text("token_enc").notNull(),
    /** The last time the page was open in a browser, not when a link preview read it. */
    seenAt: ts("seen_at"),
    createdBy: uuid("created_by").references(() => user.id),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
    archivedAt: ts("archived_at"),
  },
  (t) => [index("cleaner_org_idx").on(t.orgId)],
);

/** How a home is cleaned: who does it unless somebody says otherwise, and how they get in. */
export const homeCleaning = pgTable(
  "home_cleaning",
  {
    propertyId: uuid("property_id")
      .primaryKey()
      .references(() => property.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    /** A team member or a cleaner with a link: new cleans of the home are theirs by themselves. */
    assigneeId: uuid("assignee_id"),
    /** Key box, code, alarm: sealed, and shown to the cleaner only around the day of a clean. */
    accessEnc: text("access_enc"),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    index("home_cleaning_org_idx").on(t.orgId),
    index("home_cleaning_assignee_idx")
      .on(t.assigneeId)
      .where(sql`${t.assigneeId} is not null`),
  ],
);

/**
 * A photo taken at a clean (OPS-8): small, made smaller on the phone that took it, and gone after
 * the time in which somebody could still complain.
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
      .references(() => turnoverTask.id),
    /** The checklist item it proves; null for a photo of the home or of a problem. */
    itemKey: text("item_key"),
    issueId: uuid("issue_id").references(() => maintenanceIssue.id),
    bytes: bytea("bytes").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    takenAt: ts("taken_at").notNull(),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    // a phone that lost its connection sends the same photo again; one photo of an open room may
    // prove two things on the list, though
    unique("clean_photo_once").on(t.taskId, t.itemKey, t.sha256).nullsNotDistinct(),
    index("clean_photo_issue_idx")
      .on(t.issueId)
      .where(sql`${t.issueId} is not null`),
    index("clean_photo_age_idx").on(t.createdAt),
  ],
);
