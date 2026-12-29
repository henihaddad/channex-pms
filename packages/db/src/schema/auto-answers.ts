import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { AnswerOutcome, AskedFor, Reason } from "@pms/core";
import { organization, property } from "./identity.js";
import { message, messageThread } from "./messaging.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });

/**
 * What became of each time a guest waited, where a place answers by itself (spec 09 §9.2b): one row
 * for everything they wrote since our last answer. It says why something was left to a person, and
 * never what the guest wrote: that stays in the sealed message.
 */
export const autoAnswer = pgTable(
  "auto_answer",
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
    /** The last thing they wrote. When they write more before anybody answered, the row goes along. */
    messageId: uuid("message_id")
      .notNull()
      .references(() => message.id, { onDelete: "cascade" }),
    state: text("state").notNull().$type<AnswerOutcome>(),
    /** What left it to a person, the heaviest first. */
    reasons: jsonb("reasons").notNull().default([]).$type<Reason[]>(),
    asks: jsonb("asks").notNull().default([]).$type<AskedFor[]>(),
    language: text("language"),
    /** The words nobody was sure of, sealed. */
    unsureEnc: text("unsure_enc"),
    /** When it goes out, as long as it waits. */
    dueAt: ts("due_at"),
    /** Since when it waits, or is a person's: from then on the team may have to hear of it (NOTIFY-10). */
    decidedAt: ts("decided_at"),
    sentMessageId: uuid("sent_message_id").references(() => message.id, { onDelete: "set null" }),
    /** Somebody said that this answer was wrong. */
    wrongAt: ts("wrong_at"),
    wrongBy: uuid("wrong_by"),
    /** Who answered before it, or held it back; null where nobody had to. */
    settledBy: uuid("settled_by"),
    settledAt: ts("settled_at"),
    createdAt: ts("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("auto_answer_message_idx").on(t.messageId),
    index("auto_answer_thread_idx").on(t.threadId, t.createdAt),
    index("auto_answer_org_idx").on(t.orgId, t.createdAt),
    index("auto_answer_property_idx").on(t.propertyId),
    index("auto_answer_due_idx")
      .on(t.dueAt)
      .where(sql`state = 'waiting'`),
    index("auto_answer_sent_idx")
      .on(t.sentMessageId)
      .where(sql`sent_message_id is not null`),
    check(
      "auto_answer_state",
      sql`state in ('waiting', 'sent', 'left', 'closed', 'passed', 'stopped')`,
    ),
    check(
      "auto_answer_shape",
      sql`(state = 'waiting') = (due_at is not null) and (state = 'left') = (reasons <> '[]'::jsonb) and (state = 'sent' or (sent_message_id is null and wrong_at is null))`,
    ),
  ],
);
