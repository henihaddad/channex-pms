import { sql } from "drizzle-orm";
import { bigint, date, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organization, property } from "./identity.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * What somebody did with an opportunity (spec 11 §11.8). The list itself is computed from
 * the calendar each time it is read; only decisions are stored, one row for each.
 */
export const opportunityAction = pgTable(
  "opportunity_action",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    /** `Opportunity.key`: the same thing keeps the same key, so a decision about it holds. */
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    listing: text("listing").notNull(),
    state: text("state").notNull(), // applied|snoozed|dismissed
    /** Stay off the list until this day; a dismissed one stays off for good. */
    until: date("until", { mode: "string" }),
    valueMinor: bigint("value_minor", { mode: "number" }),
    currency: text("currency").notNull(),
    detail: jsonb("detail").notNull().default({}).$type<Record<string, string | number>>(),
    /** The room nights nobody could have booked before: bookings on them since are its result. */
    frees: jsonb("frees").$type<{ roomTypeId: string; dates: string[] } | null>(),
    /** The bulk operation that made the fix; it holds the inverse, and knows when it was undone. */
    operationId: uuid("operation_id"),
    actedBy: uuid("acted_by"),
    actedAt: ts("acted_at").notNull().default(now()),
  },
  (t) => [
    index("opportunity_action_key_idx").on(t.orgId, t.key, t.actedAt),
    index("opportunity_action_property_idx").on(t.propertyId),
  ],
);
