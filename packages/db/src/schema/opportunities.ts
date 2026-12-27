import { sql } from "drizzle-orm";
import { bigint, date, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { OpportunityFacts } from "@pms/core";
import { organization, property } from "./identity.js";
import { bulkOperation } from "./inventory-m2.js";
import { roomType } from "./inventory.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });

/**
 * What a person said about an opportunity (spec 11 §11.8): did it, or does not want to hear about
 * it. The opportunities themselves are never kept: they are found in the calendar as it is every
 * time somebody looks, so there is nothing here that could go stale.
 */
export const opportunityDecision = pgTable(
  "opportunity_decision",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    roomTypeId: uuid("room_type_id").references(() => roomType.id),
    kind: text("kind").notNull(),
    /** What it was about, for the kinds that are not about nights. */
    key: text("key").notNull(),
    /** The nights it was about; a later look leaves them out, one by one. */
    nights: date("nights", { mode: "string" })
      .array()
      .notNull()
      .default(sql`'{}'::date[]`),
    facts: jsonb("facts").notNull().$type<OpportunityFacts>(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    decision: text("decision").notNull(), // done|hidden
    /** A hidden one may come back on this day. Null: never. */
    hiddenUntil: date("hidden_until", { mode: "string" }),
    /** What the button wrote, and so what takes it back. */
    operationId: uuid("operation_id").references(() => bulkOperation.id),
    decidedBy: uuid("decided_by"),
    decidedAt: ts("decided_at")
      .notNull()
      .default(sql`now()`),
    /** Taken back: as if nobody had said anything. */
    undoneAt: ts("undone_at"),
  },
  (t) => [
    index("opportunity_decision_open_idx")
      .on(t.orgId, t.decidedAt)
      .where(sql`${t.undoneAt} is null`),
    index("opportunity_decision_property_idx").on(t.propertyId),
    index("opportunity_decision_room_type_idx").on(t.roomTypeId),
    index("opportunity_decision_operation_idx").on(t.operationId),
  ],
);
