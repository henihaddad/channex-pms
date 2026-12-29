import { sql } from "drizzle-orm";
import type {
  AttemptSource,
  AttemptState,
  BookedExtra,
  CancellationPolicy,
  DepositHow,
  DepositState,
  DepositTerms,
  PaymentMethod,
  PaymentRule,
  PlanPart,
  StayDiscount,
  StayFee,
  StayTerms,
  TaxRules,
} from "@pms/core";
import {
  boolean,
  check,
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
import { payment } from "./operations.js";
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
    /** BE-6: what it became; a second click finds the booking already made. */
    bookingId: uuid("booking_id"),
    /** Abandonment recovery (spec 10 §10.5): one mail per abandoned checkout, never more. */
    recoveryMailedAt: ts("recovery_mailed_at"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    index("booking_hold_room_type_idx").on(t.roomTypeId, t.state, t.expiresAt),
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
    state: text("state").notNull().default("scheduled"), // scheduled|paid|cancelled
    /** How often the card they left was refused, why, and when it was tried last. */
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    triedAt: ts("tried_at"),
    paymentId: uuid("payment_id"),
    linkTokenHash: text("link_token_hash").unique(),
    linkTokenEnc: text("link_token_enc"),
    /** Who tried the card by hand last, and saw what came of it; null when the worker did. */
    triedBy: uuid("tried_by"),
    /** When the guest was last asked, and how many times. */
    askedAt: ts("asked_at"),
    asks: integer("asks").notNull().default(0),
    /** The message that asked last, where it went into a channel's conversation. */
    askedIn: uuid("asked_in"),
    /** The day and the amount they were told their card would be charged on and with. */
    toldFor: date("told_for", { mode: "string" }),
    toldMinor: integer("told_minor"),
    createdAt: ts("created_at").notNull().default(now()),
    settledAt: ts("settled_at"),
  },
  (t) => [
    index("payment_schedule_due_idx").on(t.state, t.dueOn),
    index("payment_schedule_booking_idx").on(t.bookingId),
    index("payment_schedule_refused_idx")
      .on(t.orgId, t.triedAt)
      .where(sql`attempts > 0`),
    // one open instalment per rule and day; the paid ones stay as they are when the plan moves on
    uniqueIndex("payment_schedule_open_rule_idx")
      .on(t.bookingId, t.ruleId, t.dueOn)
      .where(sql`state = 'scheduled'`),
  ],
);

/**
 * The damage deposit of a booking (spec 08 §8.9b): the guest's money the whole time, so it is no
 * payment of the stay. What is kept of it for damage becomes one (`payment_id`).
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
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    opensDaysBefore: integer("opens_days_before").notNull(),
    returnDaysAfter: integer("return_days_after").notNull(),
    state: text("state").notNull().default("asked").$type<DepositState>(),
    /** None until it is left. */
    how: text("how").$type<DepositHow>(),
    /** How the host got one that did not come through the card processor. */
    method: text("method").$type<PaymentMethod>(),
    /** What the processor calls the payment, or the hold, it stands on. */
    providerRef: text("provider_ref"),
    heldAt: ts("held_at"),
    /** The last day we count on the bank to keep the hold. */
    holdsUntil: date("holds_until", { mode: "string" }),
    /** The day it goes back, where that is not so many days after the guest leaves. */
    returnOn: date("return_on", { mode: "string" }),
    /** What the damage costs, and what of it the deposit covers. */
    damageMinor: integer("damage_minor").notNull().default(0),
    keptMinor: integer("kept_minor").notNull().default(0),
    /** What was kept, as money the host has taken. */
    paymentId: uuid("payment_id").references(() => payment.id),
    /** Why something was kept, or why nobody waits for it; the guest reads the first. */
    reason: text("reason"),
    /** Why the card on file was refused, or why the processor would not give it back. */
    lastError: text("last_error"),
    /** What the processor calls the refund, by which one the bank sends back is found. */
    refundRef: text("refund_ref"),
    /** Whoever decided; none when it went back by itself. */
    settledBy: uuid("settled_by"),
    /** While it is being settled, when the processor was asked; then, when it was over. */
    settledAt: ts("settled_at"),
    linkTokenHash: text("link_token_hash").unique(),
    linkTokenEnc: text("link_token_enc"),
    askedAt: ts("asked_at"),
    asks: integer("asks").notNull().default(0),
    askedIn: uuid("asked_in"),
    /** Whoever asked for it; none when it came with the payment plan of the booking. */
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    check("deposit_amount", sql`amount_minor > 0`),
    check(
      "deposit_state",
      sql`state in ('asked', 'held', 'settling', 'returned', 'kept', 'part_kept', 'waived', 'lapsed')`,
    ),
    check("deposit_how", sql`how in ('hold', 'charge', 'hand')`),
    // whatever is with us or with the bank says since when and how it came
    check(
      "deposit_held",
      sql`state not in ('held', 'settling') or (how is not null and held_at is not null)`,
    ),
    check(
      "deposit_settled",
      sql`kept_minor between 0 and amount_minor and damage_minor >= kept_minor and (damage_minor = 0 or state in ('settling', 'kept', 'part_kept', 'lapsed'))`,
    ),
    check(
      "deposit_days",
      sql`opens_days_before between 0 and 365 and return_days_after between 0 and 60`,
    ),
    // a guest is never asked for two at once
    uniqueIndex("deposit_asked_idx")
      .on(t.bookingId)
      .where(sql`state = 'asked'`),
    index("deposit_open_idx")
      .on(t.state)
      .where(sql`state in ('asked', 'held', 'settling')`),
    index("deposit_booking_idx").on(t.bookingId),
    index("deposit_payment_idx").on(t.paymentId),
    index("deposit_org_idx").on(t.orgId),
  ],
);

/**
 * One try to pay (spec 10 §10.4d), written down before the processor is asked: what became of it
 * can be looked up whatever happened to the answer, to the guest or to our own server.
 */
export const paymentAttempt = pgTable(
  "payment_attempt",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    /** What it pays: a checkout, an amount a booking is asked for, or its deposit. One of them. */
    holdId: uuid("hold_id").references(() => bookingHold.id),
    scheduleId: uuid("schedule_id").references(() => paymentSchedule.id),
    depositId: uuid("deposit_id").references(() => deposit.id),
    /** The booking it went to; for a checkout, once there is one. */
    bookingId: uuid("booking_id").references(() => booking.id),
    /** Nought: a card is kept, and nothing is taken. */
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    /** Which processor was asked: another one cannot say what became of it. */
    provider: text("provider").notNull(),
    /** What the processor calls it; none while its answer has not come. */
    intentRef: text("intent_ref"),
    state: text("state").notNull().default("open").$type<AttemptState>(),
    /** Why it was refused, as the processor put it (`cardRefusal` reads it). */
    failure: text("failure"),
    /** For one that went back: what the processor calls the refund. */
    refundRef: text("refund_ref"),
    source: text("source").notNull().$type<AttemptSource>(),
    /** The guest's own yes to keeping the card for what is still to come (PAY-8). */
    keepCard: boolean("keep_card").notNull().default(false),
    paymentId: uuid("payment_id").references(() => payment.id),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
    settledAt: ts("settled_at"),
  },
  (t) => [
    check("payment_attempt_for_one", sql`num_nonnulls(hold_id, schedule_id, deposit_id) = 1`),
    check("payment_attempt_amount", sql`amount_minor >= 0`),
    // nobody pays for the same thing twice at once
    uniqueIndex("payment_attempt_open_hold_idx")
      .on(t.holdId)
      .where(sql`state = 'open' and hold_id is not null`),
    uniqueIndex("payment_attempt_open_schedule_idx")
      .on(t.scheduleId)
      .where(sql`state = 'open' and schedule_id is not null`),
    uniqueIndex("payment_attempt_open_deposit_idx")
      .on(t.depositId)
      .where(sql`state = 'open' and deposit_id is not null`),
    index("payment_attempt_unsettled_idx")
      .on(t.createdAt)
      .where(sql`state in ('open', 'left', 'returning')`),
    index("payment_attempt_hold_idx")
      .on(t.holdId, t.createdAt)
      .where(sql`hold_id is not null`),
    index("payment_attempt_schedule_idx")
      .on(t.scheduleId, t.createdAt)
      .where(sql`schedule_id is not null`),
    index("payment_attempt_deposit_idx")
      .on(t.depositId, t.createdAt)
      .where(sql`deposit_id is not null`),
    index("payment_attempt_booking_idx").on(t.bookingId),
    index("payment_attempt_payment_idx").on(t.paymentId),
    index("payment_attempt_org_idx").on(t.orgId, t.createdAt),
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
  /** Written by nobody any more: the booking says when they are expected (`arrival_hour`). */
  arrivalTime: text("arrival_time"),
  idDocumentRef: text("id_document_ref"),
  /** Written by nobody any more; the night job seals what is still here. */
  preferences: text("preferences"),
  /** What the guest wrote on the form, sealed. */
  preferencesEnc: text("preferences_enc"),
  guests: jsonb("guests").notNull().default([]).$type<Array<{ name: string; surname: string }>>(),
  completedAt: ts("completed_at"),
  updatedAt: ts("updated_at").notNull().default(now()),
});
