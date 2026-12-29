import { sql } from "drizzle-orm";
import type {
  BookedExtra,
  CancellationPolicy,
  DepositTerms,
  PaymentRule,
  PlanPart,
  StayDiscount,
  StayFee,
  StayTerms,
  TaxRules,
} from "@pms/core";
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
    pets: integer("pets").notNull().default(0),
    quote: jsonb("quote").notNull().$type<Record<string, unknown>>(),
    /** What the quote was worked out from; the booking is made on these terms, not on newer ones. */
    terms: jsonb("terms").$type<StayTerms>(),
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
    /** Abandonment recovery (spec 10 §10.5): one mail per abandoned checkout, never more. */
    recoveryMailedAt: ts("recovery_mailed_at"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    index("booking_hold_room_type_idx").on(t.roomTypeId, t.state, t.expiresAt),
    uniqueIndex("booking_hold_idempotency_idx").on(t.orgId, t.idempotencyKey),
    index("booking_hold_booking_idx")
      .on(t.bookingId)
      .where(sql`booking_id is not null`),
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
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [index("extra_property_idx").on(t.propertyId, t.active)],
);

/**
 * What a booking sold here was sold on (spec 10 §10.2b): the property's fees, taxes and cancellation
 * policy as they were that day, the extras, the pets and the discount. Its charges are worked out from this
 * again whenever the stay changes, so next month's cleaning fee never reprices a sold stay.
 */
export const bookingTerms = pgTable("booking_terms", {
  bookingId: uuid("booking_id")
    .primaryKey()
    .references(() => booking.id),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organization.id),
  pets: integer("pets").notNull().default(0),
  fees: jsonb("fees").notNull().default([]).$type<StayFee[]>(),
  /** Ids of the fees the host took off this booking. */
  waived: jsonb("waived").notNull().default([]).$type<string[]>(),
  extras: jsonb("extras").notNull().default([]).$type<BookedExtra[]>(),
  taxes: jsonb("taxes").notNull().$type<TaxRules>(),
  discount: jsonb("discount").$type<StayDiscount>(),
  /** The payments of the plan that covered the booking the day it was made (`rulesOf`). */
  rules: jsonb("rules").notNull().default([]).$type<PaymentRule[]>(),
  /** What cancelling costs, as the guest accepted it (spec 10 §10.6). */
  cancellation: jsonb("cancellation").$type<CancellationPolicy>(),
  /** Whether the guest is sent a payment link by e-mail when an amount falls due. */
  askGuest: boolean("ask_guest").notNull().default(true),
  createdAt: ts("created_at").notNull().default(now()),
  updatedAt: ts("updated_at").notNull().default(now()),
});

/**
 * How guests pay, for the listings and channels it names (spec 10 §10.4c): the payments that make
 * up the price, and the damage deposit. Exactly one plan covers a booking (`planFor`).
 */
export const paymentPlan = pgTable(
  "payment_plan",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    name: text("name").notNull(),
    /** In the order they take their share of the price. */
    parts: jsonb("parts").notNull().default([]).$type<PlanPart[]>(),
    /** Whoever books online leaves a card for what comes later. */
    keepCard: boolean("keep_card").notNull().default(true),
    deposit: jsonb("deposit").$type<DepositTerms>(),
    /** What its fixed amounts are in; null when it has only shares. */
    currency: text("currency"),
    /** Empty for every listing. */
    propertyIds: jsonb("property_ids").notNull().default([]).$type<string[]>(),
    /** Empty for every channel whose guests pay the host. */
    channels: jsonb("channels").notNull().default([]).$type<string[]>(),
    enabled: boolean("enabled").notNull().default(true),
    position: integer("position").notNull().default(0),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [index("payment_plan_org_idx").on(t.orgId, t.position)],
);

/**
 * One amount a booking is asked for: an instalment of its payment plan, or a payment a person
 * asked for. Without a card to charge, the guest pays it on a page of its own; the link's
 * token is stored as a hash to look it up and sealed to show it again.
 */
export const paymentSchedule = pgTable(
  "payment_schedule",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id").notNull(),
    kind: text("kind").notNull().default("rule"), // rule|request
    ruleId: uuid("rule_id"),
    name: text("name").notNull(),
    /** What a person wrote to the guest with their request. */
    note: text("note"),
    requestedBy: uuid("requested_by"),
    dueOn: date("due_on", { mode: "string" }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    state: text("state").notNull().default("scheduled"), // scheduled|paid|failed|cancelled
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    paymentId: uuid("payment_id"),
    linkTokenHash: text("link_token_hash").unique(),
    linkTokenEnc: text("link_token_enc"),
    /** A payment the guest started on the link and has not finished, and what it was for. */
    intentId: text("intent_id"),
    intentMinor: integer("intent_minor"),
    intentAt: ts("intent_at"),
    /** Who tried the card by hand last, and saw what came of it; null when the worker did. */
    triedBy: uuid("tried_by"),
    /** When the guest was last asked, and how many times. */
    askedAt: ts("asked_at"),
    asks: integer("asks").notNull().default(0),
    createdAt: ts("created_at").notNull().default(now()),
    settledAt: ts("settled_at"),
  },
  (t) => [
    index("payment_schedule_due_idx").on(t.state, t.dueOn),
    index("payment_schedule_booking_idx").on(t.bookingId),
    index("payment_schedule_refused_idx")
      .on(t.orgId, t.askedAt)
      .where(sql`attempts > 0`),
    // one open instalment per rule and day; the paid ones stay as they are when the plan moves on
    uniqueIndex("payment_schedule_open_rule_idx")
      .on(t.bookingId, t.ruleId, t.dueOn)
      .where(sql`state = 'scheduled'`),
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
    expiresAt: ts("expires_at").notNull(),
    lastSeenAt: ts("last_seen_at").notNull().default(now()),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [index("guest_session_booking_idx").on(t.bookingId)],
);

/** Online pre-check-in (spec 10 §10.6): feeds the front desk board. */
export const preCheckin = pgTable("pre_checkin", {
  bookingId: uuid("booking_id")
    .primaryKey()
    .references(() => booking.id),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organization.id),
  arrivalTime: text("arrival_time"),
  idDocumentRef: text("id_document_ref"),
  preferences: text("preferences"),
  guests: jsonb("guests").notNull().default([]).$type<Array<{ name: string; surname: string }>>(),
  completedAt: ts("completed_at"),
  updatedAt: ts("updated_at").notNull().default(now()),
});
