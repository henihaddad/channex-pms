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
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, property, user } from "./identity.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * A phone or a browser that rings for somebody (spec 09 §9.13). What it handed over is sealed:
 * whoever has the address and the keys could ring it too.
 */
export const pushDevice = pgTable(
  "push_device",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    personKind: text("person_kind").notNull().$type<"user" | "cleaner">(),
    /** A member of the team, or somebody who cleans with a link (spec 08 §8.7a). */
    personId: uuid("person_id").notNull(),
    subscriptionEnc: text("subscription_enc").notNull(),
    endpointHash: text("endpoint_hash").notNull(),
    /** "iPhone", "Windows · Edge": how its owner recognises it. */
    label: text("label").notNull(),
    /** The hash of that browser's own cookie: signing out there silences it as well. */
    browser: text("browser"),
    /** The last time its push service took something for it. */
    lastOkAt: ts("last_ok_at"),
    /** Its owner signed out there, or its push service lost it: quiet until that browser is back. */
    silentSince: ts("silent_since"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    // whoever switched it on last has it; a host who tries a cleaner's page keeps their own
    unique("push_device_once").on(t.orgId, t.endpointHash, t.personKind),
    index("push_device_person_idx").on(t.orgId, t.personId),
    index("push_device_browser_idx")
      .on(t.browser)
      .where(sql`${t.browser} is not null`),
  ],
);

/** What a member of the team wants to be told on their phones, and when not (spec 09 §9.13). */
export const phoneSetting = pgTable(
  "phone_setting",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    bookings: boolean("bookings").notNull(),
    changes: boolean("changes").notNull(),
    messages: boolean("messages").notNull(),
    notices: boolean("notices").notNull(),
    names: boolean("names").notNull(),
    /** Both null: rings day and night. */
    quietFrom: text("quiet_from"),
    quietTo: text("quiet_to"),
    timezone: text("timezone").notNull(),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

/**
 * Something a phone may ring for: whether it still should is asked when its moment comes. It
 * names things by id and never says who a guest is or what they wrote; the words are looked up
 * and encrypted when they leave.
 */
export const phoneNotice = pgTable(
  "phone_notice",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    personId: uuid("person_id").notNull(),
    kind: text("kind").notNull().$type<"booking" | "change" | "message" | "notice">(),
    /** The same thing is told to the same person once. */
    key: text("key").notNull(),
    propertyId: uuid("property_id").references(() => property.id),
    /** Where a tap leads. A newer notice about the same page takes the place of this one. */
    path: text("path").notNull(),
    facts: jsonb("facts").notNull().$type<Record<string, unknown>>(),
    state: text("state").notNull().default("waiting").$type<"waiting" | "rung" | "dropped">(),
    /** Why it did not ring, or waits. */
    why: text("why"),
    dueAt: ts("due_at").notNull(),
    tries: integer("tries").notNull().default(0),
    createdAt: ts("created_at").notNull().default(now()),
    settledAt: ts("settled_at"),
  },
  (t) => [
    unique("phone_notice_once").on(t.orgId, t.personId, t.key),
    index("phone_notice_due_idx")
      .on(t.dueAt)
      .where(sql`${t.state} = 'waiting'`),
    index("phone_notice_person_idx").on(t.orgId, t.personId, t.createdAt),
    index("phone_notice_property_idx").on(t.propertyId),
  ],
);
