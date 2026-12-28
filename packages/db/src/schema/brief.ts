import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "./identity.js";

/**
 * Who wants the morning brief by e-mail, and when (spec 11 §11.2a). One row per person and
 * organization: somebody who works for two of them may want one of each.
 */
export const morningBrief = pgTable(
  "morning_brief",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    enabled: boolean("enabled").notNull().default(true),
    /** The hour on the reader's own clock. */
    hour: integer("hour").notNull(),
    /** ISO weekdays, Monday = 1 … Sunday = 7. */
    weekdays: jsonb("weekdays").notNull().$type<number[]>(),
    timezone: text("timezone").notNull(),
    /** The last day one was made for, sent or found empty: the same morning is never made twice. */
    madeFor: date("made_for", { mode: "string" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);
