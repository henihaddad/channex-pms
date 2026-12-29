import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { NoticeFacts } from "@pms/core";
import { organization, property, session, user } from "./identity.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * One person told of one thing (spec 09 §9.11). It keeps ids, dates and amounts; guests' names
 * and words are looked up when it is read or sent, so they go when the guest's data goes.
 */
export const notification = pgTable(
  "notification",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    /** What it is about: a booking, a conversation, a clean. */
    subjectId: text("subject_id").notNull(),
    propertyId: uuid("property_id").references(() => property.id, { onDelete: "cascade" }),
    facts: jsonb("facts").notNull().default({}).$type<NoticeFacts>(),
    urgent: boolean("urgent").notNull().default(false),
    /** The same thing is told to the same person once. */
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: ts("created_at").notNull(),
    /** When a device or a mail is due; null once it went out, or is not wanted any more. */
    pushAt: ts("push_at"),
    pushedAt: ts("pushed_at"),
    mailAt: ts("mail_at"),
    mailedAt: ts("mailed_at"),
    tries: integer("tries").notNull().default(0),
    /** It appeared on a page somebody was using. */
    shownAt: ts("shown_at"),
    /** The list was opened since. */
    seenAt: ts("seen_at"),
    readAt: ts("read_at"),
    /** What it asked for is done: by this person, by somebody else, or by itself. */
    settledAt: ts("settled_at"),
  },
  (t) => [
    uniqueIndex("notification_once_idx").on(t.orgId, t.userId, t.dedupeKey),
    index("notification_list_idx").on(t.orgId, t.userId, t.createdAt),
    index("notification_unseen_idx")
      .on(t.orgId, t.userId)
      .where(sql`seen_at is null and settled_at is null`),
    index("notification_push_idx")
      .on(t.pushAt)
      .where(sql`push_at is not null`),
    index("notification_mail_idx")
      .on(t.mailAt)
      .where(sql`mail_at is not null`),
    index("notification_unsettled_idx")
      .on(t.orgId, t.kind, t.subjectId)
      .where(sql`settled_at is null`),
  ],
);

/** What one person wants to hear of, and when (spec 09 §9.11); no row means the usual. */
export const notificationSettings = pgTable(
  "notification_settings",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    settings: jsonb("settings").notNull().default({}).$type<Record<string, unknown>>(),
    /** When they last did something in the app: what is on their screen does not also ring. */
    activeAt: ts("active_at"),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

/** How far an organization's news has been read: everything written since is still to be told. */
export const notificationWatch = pgTable("notification_watch", {
  orgId: uuid("org_id")
    .primaryKey()
    .references(() => organization.id),
  seenTo: ts("seen_to").notNull(),
  /**
   * Booking revisions the last looks already dealt with. Every look reads two minutes back, because
   * what a slow transaction wrote shows up late; these keep a booking that was told as one of many
   * from being told again on its own.
   */
  recent: jsonb("recent").notNull().default([]).$type<Array<{ id: string; at: number }>>(),
});

/**
 * A browser or an installed app that shows notices. Global like the session it belongs to:
 * a person has one phone, whichever organization the news comes from.
 */
export const pushDevice = pgTable(
  "push_device",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Signing out of a browser silences it; null for a phone that came with a link of its person's own. */
    sessionId: uuid("session_id").references(() => session.id, { onDelete: "cascade" }),
    /** The address the browser gave, hashed to find it again and sealed to send to it. */
    endpointHash: text("endpoint_hash").notNull().unique(),
    subscriptionEnc: text("subscription_enc").notNull(),
    /** "Chrome on Android": what the settings call it. */
    name: text("name").notNull(),
    failures: integer("failures").notNull().default(0),
    createdAt: ts("created_at").notNull().default(now()),
    lastUsedAt: ts("last_used_at"),
  },
  (t) => [
    index("push_device_user_idx").on(t.userId),
    index("push_device_session_idx").on(t.sessionId),
  ],
);

/** The key this installation signs its push messages with (RFC 8292), made the first time one is needed. */
export const pushKey = pgTable("push_key", {
  id: text("id").primaryKey().default("vapid"),
  publicKey: text("public_key").notNull(),
  privateKeyEnc: text("private_key_enc").notNull(),
  createdAt: ts("created_at").notNull().default(now()),
});
