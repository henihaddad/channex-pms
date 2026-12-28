import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, property } from "./identity.js";
import { roomType, ratePlan } from "./inventory.js";
import { booking } from "./reservations.js";
import { stayQuote } from "./stay-quotes.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/** Per-property engine configuration (spec 10 §10.3–10.5). */
export const bookingEngineSettings = pgTable("booking_engine_settings", {
  propertyId: uuid("property_id")
    .primaryKey()
    .references(() => property.id),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organization.id),
  enabled: boolean("enabled").notNull().default(false),
  /** The `direct` ChannelConnection (spec 10 §10.1). */
  connectionId: uuid("connection_id"),
  guarantee: jsonb("guarantee")
    .notNull()
    .default({ kind: "pay_at_property" })
    .$type<Record<string, unknown>>(),
  taxes: jsonb("taxes")
    .notNull()
    .default({ vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null })
    .$type<Record<string, unknown>>(),
  theme: jsonb("theme").notNull().default({}).$type<Record<string, string>>(),
  description: text("description"),
  attributes: jsonb("attributes").notNull().default([]).$type<string[]>(),
  lat: text("lat"),
  lng: text("lng"),
  accessRevealHours: integer("access_reveal_hours").notNull().default(24),
  analyticsSnippet: text("analytics_snippet"),
  abandonmentEmails: boolean("abandonment_emails").notNull().default(false),
  /** Arrival instructions and house manual shown in the guest portal (spec 10 §10.6). */
  houseManual: text("house_manual"),
  updatedAt: ts("updated_at").notNull().default(now()),
});

/** BE-5: a hold counts against availability until it converts, is released or expires. */
export const bookingHold = pgTable(
  "booking_hold",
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
    rooms: integer("rooms").notNull().default(1),
    adults: integer("adults").notNull(),
    children: integer("children").notNull().default(0),
    childAges: jsonb("child_ages").notNull().default([]).$type<number[]>(),
    quote: jsonb("quote").notNull().$type<Record<string, unknown>>(),
    promoCode: text("promo_code"),
    extras: jsonb("extras").notNull().default([]).$type<Array<{ id: string; quantity: number }>>(),
    locale: text("locale").notNull().default("en"),
    /** Guest details, sealed once entered (abandonment recovery reads them only with consent). */
    guestEnc: text("guest_enc"),
    consentMarketing: boolean("consent_marketing").notNull().default(false),
    state: text("state").notNull().default("held"), // held|converted|expired|released
    expiresAt: ts("expires_at").notNull(),
    /** BE-6: the confirm button's key; a second click finds the booking already made. */
    idempotencyKey: text("idempotency_key"),
    bookingId: uuid("booking_id"),
    paymentIntentId: text("payment_intent_id"),
    /** When the guest last went to pay, and when to ask the service what became of it. */
    paymentStartedAt: ts("payment_started_at"),
    paymentCheckAt: ts("payment_check_at"),
    /** The offer it keeps the nights for, or that is being paid (spec 10 §10.5b). */
    stayQuoteId: uuid("stay_quote_id").references(() => stayQuote.id),
    /** Abandonment recovery (spec 10 §10.5): one mail per abandoned checkout, never more. */
    recoveryMailedAt: ts("recovery_mailed_at"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    index("booking_hold_room_type_idx").on(t.roomTypeId, t.state, t.expiresAt),
    uniqueIndex("booking_hold_idempotency_idx").on(t.orgId, t.idempotencyKey),
    index("booking_hold_payment_check_idx")
      .on(t.paymentCheckAt)
      .where(sql`${t.paymentCheckAt} is not null`),
    // an offer has one hold at a time: an older one is given up when its price changes
    uniqueIndex("booking_hold_stay_quote_uq")
      .on(t.stayQuoteId)
      .where(sql`${t.state} = 'held'`),
  ],
);

export const promoCode = pgTable(
  "promo_code",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id").references(() => property.id),
    code: text("code").notNull(),
    kind: text("kind").notNull(), // percent|amount
    value: integer("value").notNull(),
    validFrom: date("valid_from", { mode: "string" }),
    validTo: date("valid_to", { mode: "string" }),
    stayFrom: date("stay_from", { mode: "string" }),
    stayTo: date("stay_to", { mode: "string" }),
    minNights: integer("min_nights"),
    maxUses: integer("max_uses"),
    uses: integer("uses").notNull().default(0),
    singleUse: boolean("single_use").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [uniqueIndex("promo_code_org_code_idx").on(t.orgId, t.code)],
);

export const extra = pgTable(
  "extra",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    name: text("name").notNull(),
    description: text("description"),
    priceMinor: integer("price_minor").notNull(),
    per: text("per").notNull().default("stay"), // stay|night|person
    active: boolean("active").notNull().default(true),
    /** Ordered from the guest page, it waits for the host's yes (a transfer needs a driver). */
    needsConfirmation: boolean("needs_confirmation").notNull().default(false),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [index("extra_property_idx").on(t.propertyId, t.active)],
);

/**
 * Payment rules (spec 10 §10.4): named instalments an organisation collects, scoped to
 * properties and channels. `remainder` closes a plan; ordering is by `position`.
 */
export const paymentRule = pgTable(
  "payment_rule",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    name: text("name").notNull(),
    trigger: text("trigger").notNull().default("confirmation"), // confirmation|before_arrival|after_arrival
    offsetDays: integer("offset_days").notNull().default(0),
    amountKind: text("amount_kind").notNull().default("remainder"), // percent|fixed|remainder
    /** Basis points for `percent`, minor units for `fixed`, unused for `remainder`. */
    amountValue: integer("amount_value").notNull().default(0),
    propertyIds: jsonb("property_ids").notNull().default([]).$type<string[]>(),
    channels: jsonb("channels").notNull().default([]).$type<string[]>(),
    enabled: boolean("enabled").notNull().default(true),
    position: integer("position").notNull().default(0),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [index("payment_rule_org_idx").on(t.orgId, t.position)],
);

/** One instalment a booking owes, produced by the rules when the booking is confirmed. */
export const paymentSchedule = pgTable(
  "payment_schedule",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id").notNull(),
    ruleId: uuid("rule_id"),
    name: text("name").notNull(),
    dueOn: date("due_on", { mode: "string" }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    /**
     * What the rule said when the stay was booked, so that the amount and the day can follow the
     * bill (spec 10 §10.4b). A fixed sum without a value is the amount it started with.
     */
    trigger: text("trigger").notNull().default("confirmation"),
    offsetDays: integer("offset_days").notNull().default(0),
    amountKind: text("amount_kind").notNull().default("fixed"),
    amountValue: integer("amount_value"),
    currency: text("currency").notNull(),
    state: text("state").notNull().default("scheduled"), // scheduled|paid|failed|cancelled
    attempts: integer("attempts").notNull().default(0),
    /** The day it was last tried, on the clock of the listing: once a day is enough. */
    triedOn: date("tried_on", { mode: "string" }),
    lastError: text("last_error"),
    paymentId: uuid("payment_id"),
    createdAt: ts("created_at").notNull().default(now()),
    settledAt: ts("settled_at"),
  },
  (t) => [
    index("payment_schedule_due_idx").on(t.state, t.dueOn),
    uniqueIndex("payment_schedule_booking_rule_idx").on(t.bookingId, t.ruleId, t.dueOn),
  ],
);

/** Guest portal sessions (spec 10 §10.6): scoped to one booking, short-lived, from a single-use magic link. */
export const guestSession = pgTable(
  "guest_session",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    tokenHash: text("token_hash").notNull().unique(),
    /** The token itself, sealed, on the one link of a stay that messages and the team repeat. */
    tokenEnc: text("token_enc"),
    expiresAt: ts("expires_at").notNull(),
    lastSeenAt: ts("last_seen_at").notNull().default(now()),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [index("guest_session_booking_idx").on(t.bookingId)],
);

/**
 * How far a guest is with checking in online (spec 10 §10.6a): feeds the front desk board. Who
 * comes is in `stay_person`; `guests` holds only what older forms wrote down.
 */
export const preCheckin = pgTable("pre_checkin", {
  bookingId: uuid("booking_id")
    .primaryKey()
    .references(() => booking.id),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organization.id),
  arrivalTime: text("arrival_time"),
  /** "I don't know yet" is an answer too. */
  arrivalUnknown: boolean("arrival_unknown").notNull().default(false),
  /** How many come, once the guest has said so. */
  coming: integer("coming"),
  party: text("party"), // family|group
  /** Whose questions the guests answered (`Authority`): its law says how long the answers stay. */
  authority: text("authority"),
  idDocumentRef: text("id_document_ref"),
  preferences: text("preferences"),
  guests: jsonb("guests").notNull().default([]).$type<Array<{ name: string; surname: string }>>(),
  /** Since when nothing is missing; empty again when something is. */
  completedAt: ts("completed_at"),
  /** The team let them in without the rest. */
  codeReleasedAt: ts("code_released_at"),
  codeReleasedBy: uuid("code_released_by"),
  /** Since when nothing keeps the door code back; empty while the check-in does. */
  codeFreeAt: ts("code_free_at"),
  /** When a message last took the link to the form to the guest, whoever wrote it. */
  linkSentAt: ts("link_sent_at"),
  /** When the answers about the guests were deleted, as the law wants. */
  forgottenAt: ts("forgotten_at"),
  updatedAt: ts("updated_at").notNull().default(now()),
});
