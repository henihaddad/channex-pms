import { sql } from "drizzle-orm";
import { date, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { CellChange } from "@pms/core";
import { organization, property } from "./identity.js";
import { ratePlan } from "./inventory.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });

/**
 * What a write changed on a rate plan, and who or what wrote it (spec 06 CAL-8). One row for one
 * write, so a season's prices are one row and not ninety; a write that changed nothing leaves none.
 * Rows go after thirteen months (spec 13 §13.4).
 */
export const rateChange = pgTable(
  "rate_change",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    ratePlanId: uuid("rate_plan_id")
      .notNull()
      .references(() => ratePlan.id),
    /** Like `rate_day.source`: manual, bulk, undo, put_back, smart_pricing, derived… */
    source: text("source").notNull(),
    /** The person or the API key; empty when the product did it by itself. */
    changedBy: text("changed_by"),
    changedAt: ts("changed_at")
      .notNull()
      .default(sql`now()`),
    firstNight: date("first_night", { mode: "string" }).notNull(),
    lastNight: date("last_night", { mode: "string" }).notNull(),
    nightCount: integer("night_count").notNull(),
    /** Night → what each value was and what it became. */
    nights: jsonb("nights").notNull().$type<Record<string, CellChange>>(),
  },
  (t) => [
    index("rate_change_plan_idx").on(t.ratePlanId, t.changedAt),
    index("rate_change_age_idx").on(t.changedAt),
  ],
);
