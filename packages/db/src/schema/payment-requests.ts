import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { paymentSchedule } from "./booking-engine.js";
import { organization, property } from "./identity.js";
import { booking } from "./reservations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/** A link that a guest pays by (spec 10 §10.4c). What it asks for follows the bill until it is paid. */
export const paymentRequest = pgTable(
  "payment_request",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    /** `balance`: whatever is open when it is paid. `part`: this much, never more than is open. */
    kind: text("kind").notNull(),
    /** What it is for, in the host's words. Without it the page has words of its own. */
    label: text("label"),
    amountMinor: bigint("amount_minor", { mode: "number" }),
    currency: text("currency").notNull(),
    state: text("state").notNull().default("open"), // open|paid|withdrawn
    tokenHash: text("token_hash").notNull().unique(),
    /** The token itself, sealed: the link can be copied and sent again. */
    tokenEnc: text("token_enc").notNull(),
    /** The instalment it collects, when a payment rule asked and not a person. */
    scheduleId: uuid("schedule_id").references(() => paymentSchedule.id),
    /** Whether the guest is reminded once when it is not paid. */
    remind: boolean("remind").notNull().default(true),
    sentAt: ts("sent_at"),
    seenAt: ts("seen_at"),
    remindedAt: ts("reminded_at"),
    /** When a person of the team was told that it is not paid. */
    toldAt: ts("told_at"),
    paidAt: ts("paid_at"),
    paidMinor: bigint("paid_minor", { mode: "number" }),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    index("payment_request_booking_idx").on(t.bookingId),
    index("payment_request_property_idx").on(t.propertyId),
    index("payment_request_waiting_idx")
      .on(t.orgId, t.sentAt)
      .where(sql`${t.state} = 'open'`),
    // one balance link per stay, and one per instalment, however often it is asked for
    uniqueIndex("payment_request_balance_uq")
      .on(t.bookingId)
      .where(sql`${t.state} = 'open' and ${t.kind} = 'balance'`),
    uniqueIndex("payment_request_schedule_uq")
      .on(t.scheduleId)
      .where(sql`${t.state} <> 'withdrawn'`),
  ],
);

/**
 * One try to pay a link. An older one stays, because a hosted checkout that was opened before the
 * bill changed can still be paid, and money that came in is never lost.
 */
export const paymentAttempt = pgTable(
  "payment_attempt",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    requestId: uuid("request_id")
      .notNull()
      .references(() => paymentRequest.id),
    number: integer("number").notNull(),
    /** The payment service's own reference, once it has one. */
    intentId: text("intent_id"),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    /** A fingerprint of the card's token, so that a double click is one try; never a card number. */
    method: text("method").notNull().default(""),
    state: text("state").notNull().default("open"), // open|paid|failed
    reason: text("reason"),
    startedAt: ts("started_at").notNull(),
    /** When to ask the service again whether it was paid after all. */
    checkAt: ts("check_at"),
    paymentId: uuid("payment_id"),
  },
  (t) => [
    uniqueIndex("payment_attempt_number_uq").on(t.requestId, t.number),
    index("payment_attempt_check_idx")
      .on(t.checkAt)
      .where(sql`${t.state} = 'open'`),
  ],
);
