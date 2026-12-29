import { sql } from "drizzle-orm";
import { check, date, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { OpportunityKind } from "@pms/core";
import { organization, property } from "./identity.js";
import { bulkOperation } from "./inventory-m2.js";
import { roomType } from "./inventory.js";
import { message } from "./messaging.js";
import { booking } from "./reservations.js";

/**
 * What a person said about an opportunity (spec 11 OPP-4): did it, or does not want to hear about
 * it. The opportunities themselves are never kept: they are found in the calendar as it is every
 * time somebody looks, so there is nothing here that could go stale. What was undone on the
 * calendar counts as if nobody had said anything.
 */
export const opportunityDecision = pgTable(
  "opportunity_decision",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    /** What one press did together, and one undo takes back. */
    pressId: uuid("press_id").notNull(),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    roomTypeId: uuid("room_type_id").references(() => roomType.id),
    /** The stay of the guest who could stay on. */
    bookingId: uuid("booking_id").references(() => booking.id),
    kind: text("kind").notNull().$type<OpportunityKind>(),
    /** What it was about, for the kinds that are not about nights. */
    key: text("key").notNull(),
    /** The nights it was about; a later look leaves them out, one by one. */
    nights: date("nights", { mode: "string" })
      .array()
      .notNull()
      .default(sql`'{}'::date[]`),
    decision: text("decision").notNull().$type<"done" | "hidden">(),
    /** Something hidden may come back on this day. Null: never. */
    hiddenUntil: date("hidden_until", { mode: "string" }),
    /** What the press wrote on the calendar, and so what takes it back. */
    operationId: uuid("operation_id").references(() => bulkOperation.id),
    /** The message that asked the guest. One that is called back before it leaves takes this along. */
    messageId: uuid("message_id").references(() => message.id, { onDelete: "cascade" }),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true, mode: "string" })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("opportunity_decision_org_idx").on(t.orgId, t.decidedAt),
    index("opportunity_decision_press_idx").on(t.pressId),
    index("opportunity_decision_property_idx").on(t.propertyId),
    index("opportunity_decision_room_type_idx").on(t.roomTypeId),
    index("opportunity_decision_booking_idx")
      .on(t.bookingId)
      .where(sql`booking_id is not null`),
    index("opportunity_decision_operation_idx")
      .on(t.operationId)
      .where(sql`operation_id is not null`),
    index("opportunity_decision_message_idx")
      .on(t.messageId)
      .where(sql`message_id is not null`),
    check(
      "opportunity_decision_kind",
      sql`kind in ('gap', 'late_stay', 'closed', 'extend', 'channel_missing') and decision in ('done', 'hidden')`,
    ),
    check(
      "opportunity_decision_shape",
      sql`(decision = 'hidden' or hidden_until is null) and (kind = 'extend') = (booking_id is not null) and (kind = 'extend' and decision = 'done') = (message_id is not null)`,
    ),
  ],
);
