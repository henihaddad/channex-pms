import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, property } from "./identity.js";
import { message, messageThread } from "./messaging.js";
import { maintenanceIssue } from "./operations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * How the inbox autopilot behaves (spec 09 §9.11). The row without a property is the
 * portfolio's; a property with a row of its own follows that one instead, all of it.
 */
export const autopilotSettings = pgTable(
  "autopilot_settings",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id").references(() => property.id),
    mode: text("mode").notNull().default("off"), // off|draft|send
    /** Topics it may send without a person (`AutopilotTopic`). */
    topics: jsonb("topics").notNull().$type<string[]>(),
    /** Property-local `HH:MM` hours in which it sends on its own; both null is day and night. */
    onlyFrom: text("only_from"),
    onlyTo: text("only_to"),
    waitMinutes: integer("wait_minutes").notNull().default(2),
    openIssues: boolean("open_issues").notNull().default(true),
    acknowledge: boolean("acknowledge").notNull().default(true),
    otherLanguage: boolean("other_language").notNull().default(false),
    signature: text("signature").notNull().default(""),
    updatedBy: uuid("updated_by"),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [unique("autopilot_settings_scope").on(t.orgId, t.propertyId).nullsNotDistinct()],
);

/**
 * What the autopilot made of a guest's message, and what became of it: one row for each
 * message it looked at. The guest's words and the answer are sealed; what is in the clear
 * says which topic and which reason, never who or what exactly.
 */
export const autopilotDecision = pgTable(
  "autopilot_decision",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => messageThread.id),
    /** The newest message it read. */
    messageId: uuid("message_id")
      .notNull()
      .references(() => message.id),
    action: text("action").notNull(), // answer|hold|close
    /**
     * waiting: goes out at `send_after`. ready: a draft for a person. held: a person has to
     * answer. sent, closed: done on its own. used: a person sent the draft. stopped: a person
     * said no. passed: something else happened first (a newer message, a reply).
     */
    state: text("state").notNull(),
    /** The first reason, `HoldKind`, for the counts. */
    reason: text("reason"),
    topics: jsonb("topics").notNull().default([]).$type<string[]>(),
    /** Questions no guide answers: the list a host fills in once. */
    missing: jsonb("missing").notNull().default([]).$type<string[]>(),
    language: text("language"),
    partial: boolean("partial").notNull().default(false),
    /** `{ reasons, readings, parts }` with the guest's own words. */
    detailEnc: text("detail_enc").notNull(),
    draftEnc: text("draft_enc"),
    sendAfter: ts("send_after"),
    sentMessageId: uuid("sent_message_id").references(() => message.id),
    issueId: uuid("issue_id").references(() => maintenanceIssue.id),
    /** A person changed the draft before sending it. */
    edited: boolean("edited"),
    verdict: text("verdict"), // right|wrong
    settledBy: uuid("settled_by"),
    settledAt: ts("settled_at"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    uniqueIndex("autopilot_decision_message_idx").on(t.messageId),
    index("autopilot_decision_thread_idx").on(t.threadId, t.createdAt),
    index("autopilot_decision_org_idx").on(t.orgId, t.createdAt),
    index("autopilot_decision_due_idx")
      .on(t.orgId, t.sendAfter)
      .where(sql`state = 'waiting'`),
    index("autopilot_decision_property_idx").on(t.propertyId),
  ],
);
