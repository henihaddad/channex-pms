import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organization } from "./identity.js";
import { payment } from "./operations.js";
import { booking } from "./reservations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * A damage deposit (spec 08 §8.9b): the guest's money, so never a payment for the stay. Only what
 * is kept for damage becomes one. One at a time is asked for; money that comes in for one nobody
 * wants any more is still written down here, and goes back.
 */
export const deposit = pgTable(
  "deposit",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    opensDaysBefore: integer("opens_days_before").notNull(),
    returnDaysAfter: integer("return_days_after").notNull(),
    state: text("state").notNull().default("asked"), // asked|held|settling|returned|kept|part_kept|waived|lapsed
    /** How it was left; null until it is. */
    how: text("how"), // hold|charge|cash
    providerRef: text("provider_ref"),
    heldAt: ts("held_at"),
    /** Goes back by itself on this day unless somebody keeps some. */
    returnOn: date("return_on", { mode: "string" }),
    /** What was, or while it is settling will be, taken out of it. */
    keptMinor: bigint("kept_minor", { mode: "number" }).notNull().default(0),
    /** What the damage costs: more than was kept when the deposit was not enough. */
    damageMinor: bigint("damage_minor", { mode: "number" }).notNull().default(0),
    reason: text("reason"),
    /** Why the last try to give it back or take it failed; it is tried again. */
    lastError: text("last_error"),
    settledBy: text("settled_by"),
    settledAt: ts("settled_at"),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    index("deposit_booking_idx").on(t.bookingId, t.createdAt),
    uniqueIndex("deposit_asked_idx")
      .on(t.bookingId)
      .where(sql`state = 'asked'`),
    index("deposit_return_idx")
      .on(t.returnOn)
      .where(sql`state in ('held', 'settling')`),
    index("deposit_org_idx").on(t.orgId),
  ],
);

/**
 * One try at taking money from a guest (spec 10 §10.4d). It is written before the card processor
 * is asked and carries the key of that one try, so a closed tab, a crash or a second press never
 * loses a payment and never takes it twice: whoever comes next asks the processor what became of it.
 */
export const paymentAttempt = pgTable(
  "payment_attempt",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    purpose: text("purpose").notNull().default("stay"), // stay|deposit
    depositId: uuid("deposit_id").references(() => deposit.id),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    provider: text("provider").notNull(),
    /** The processor's name for it, once it has one. */
    intentRef: text("intent_ref"),
    /** Where the guest goes on: the processor's page, or a check by their bank. */
    nextAction: text("next_action"),
    state: text("state").notNull().default("open"), // open|paid|failed|dropped
    failure: text("failure"),
    source: text("source").notNull(), // guest|auto|staff
    /** The guest said yes to keeping the card for the rest of what they owe. */
    keepCard: boolean("keep_card").notNull().default(false),
    paymentId: uuid("payment_id").references(() => payment.id),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
    settledAt: ts("settled_at"),
  },
  (t) => [
    index("payment_attempt_booking_idx").on(t.bookingId, t.createdAt),
    index("payment_attempt_open_idx")
      .on(t.createdAt)
      .where(sql`state = 'open'`),
    index("payment_attempt_deposit_idx").on(t.depositId),
    index("payment_attempt_payment_idx").on(t.paymentId),
    index("payment_attempt_org_idx").on(t.orgId),
  ],
);

/** Each time a guest was asked to pay or told that their card will be charged (spec 10 §10.4d). */
export const paymentRequest = pgTable(
  "payment_request",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    kind: text("kind").notNull().default("ask"), // ask|notice|deposit
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    messageId: uuid("message_id"),
    /** A person's id; null when it went out by itself. */
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    index("payment_request_booking_idx").on(t.bookingId, t.createdAt),
    index("payment_request_org_idx").on(t.orgId),
  ],
);
