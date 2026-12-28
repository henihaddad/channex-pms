import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, property } from "./identity.js";
import { ratePlan, roomType } from "./inventory.js";
import { booking } from "./reservations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * A price for one guest (spec 10 §10.5b), theirs by a link until they take it or its time is up.
 * The nights it keeps free are an ordinary hold that names it (`booking_hold.stay_quote_id`).
 */
export const stayQuote = pgTable(
  "stay_quote",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    roomTypeId: uuid("room_type_id")
      .notNull()
      .references(() => roomType.id),
    ratePlanId: uuid("rate_plan_id")
      .notNull()
      .references(() => ratePlan.id),
    arrivalDate: date("arrival_date", { mode: "string" }).notNull(),
    departureDate: date("departure_date", { mode: "string" }).notNull(),
    adults: integer("adults").notNull(),
    children: integer("children").notNull().default(0),
    childAges: jsonb("child_ages").notNull().default([]).$type<number[]>(),
    /** The price as the guest reads it and as it is charged: nights, extras, taxes, what is due now. */
    quote: jsonb("quote").notNull().$type<Record<string, unknown>>(),
    /** What the booking site asks for the nights; null when it would not sell the stay. */
    listMinor: bigint("list_minor", { mode: "number" }),
    /** What the host chose, to change it later: the extras, and what is paid at once. */
    extras: jsonb("extras")
      .notNull()
      .default([])
      .$type<Array<{ id: string; quantity: number; free: boolean }>>(),
    payNow: jsonb("pay_now").notNull().$type<unknown>(),
    /** Who it is for: name, email address and telephone, sealed; erased some time after it ended. */
    guestEnc: text("guest_enc"),
    /** What the host says to them, sealed. */
    wordsEnc: text("words_enc"),
    language: text("language").notNull().default("en"),
    validUntil: ts("valid_until").notNull(),
    /** Whether the nights are kept free until then. */
    keepFree: boolean("keep_free").notNull().default(false),
    /** Whether the guest is reminded once, the day before it ends. */
    remind: boolean("remind").notNull().default(true),
    state: text("state").notNull().default("open"), // open|accepted|withdrawn
    tokenHash: text("token_hash").notNull().unique(),
    /** The token itself, sealed: the link can be copied and sent again. */
    tokenEnc: text("token_enc").notNull(),
    sentAt: ts("sent_at"),
    seenAt: ts("seen_at"),
    remindedAt: ts("reminded_at"),
    acceptedAt: ts("accepted_at"),
    bookingId: uuid("booking_id").references(() => booking.id),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    index("stay_quote_property_idx").on(t.propertyId),
    index("stay_quote_open_idx")
      .on(t.orgId, t.validUntil)
      .where(sql`${t.state} = 'open'`),
    index("stay_quote_booking_idx")
      .on(t.bookingId)
      .where(sql`${t.bookingId} is not null`),
  ],
);
