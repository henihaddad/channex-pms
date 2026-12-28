import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { organization, property } from "./identity.js";
import { ratePlan, roomType } from "./inventory.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/** Persist first, process second. Always (spec 03 §3.4, HOOK-1). */
export const inboundWebhook = pgTable(
  "inbound_webhook",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    event: text("event").notNull(),
    payload: jsonb("payload").notNull(),
    dedupeKey: text("dedupe_key").notNull().unique(),
    state: text("state").notNull().default("received"), // received|processed|failed|dead
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    receivedAt: ts("received_at").notNull().default(now()),
    processedAt: ts("processed_at"),
  },
  (t) => [
    index("inbound_webhook_state_idx").on(t.state, t.receivedAt),
    // notices from before 0040, kept whole then and holding what they say about a guest
    index("inbound_webhook_open_idx")
      .on(t.orgId)
      .where(sql`${t.payload} ? 'property_id'`),
  ],
);

/**
 * Who booked, as they booked: a row per booking, so every stay keeps the address that works for it.
 * Rows of one person point at one of them, which stands for the person; taking the pointer away takes
 * the join back (spec 03 §3.5a). What says who they are is sealed and found by fingerprints.
 */
export const guest = pgTable(
  "guest",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    nameEnc: text("name_enc").notNull(),
    surnameEnc: text("surname_enc").notNull(),
    emailEnc: text("email_enc"),
    phoneEnc: text("phone_enc"),
    country: text("country"),
    language: text("language"),
    /** The row that stands for the person; null when this one does. Never more than one step. */
    sameAs: uuid("same_as").references((): AnyPgColumn => guest.id),
    emailKey: text("email_key"),
    phoneKey: text("phone_key"),
    nameKey: text("name_key"),
    /** The rules the keys were made by; 0 for a row from before there were any. */
    keysVersion: smallint("keys_version").notNull().default(0),
    /** The address, or the number, is the channel's and lent for one stay. */
    emailLent: boolean("email_lent").notNull().default(false),
    phoneLent: boolean("phone_lent").notNull().default(false),
    /** When they agreed to get news, and when they last said that they do not want any. */
    newsAt: ts("news_at"),
    noNewsAt: ts("no_news_at"),
    /** Not to be hosted again: since when, who said so, and why (sealed). */
    barredAt: ts("barred_at"),
    barredBy: uuid("barred_by"),
    barredWhyEnc: text("barred_why_enc"),
    /** Written until 0044; emptied at night and dropped with a later release. */
    dedupeHash: text("dedupe_hash"),
    createdAt: ts("created_at").notNull().default(now()),
    erasedAt: ts("erased_at"),
  },
  (t) => [
    index("guest_same_as_idx")
      .on(t.sameAs)
      .where(sql`same_as is not null`),
    index("guest_email_key_idx")
      .on(t.orgId, t.emailKey)
      .where(sql`email_key is not null`),
    index("guest_phone_key_idx")
      .on(t.orgId, t.phoneKey)
      .where(sql`phone_key is not null`),
    index("guest_name_key_idx")
      .on(t.orgId, t.nameKey)
      .where(sql`name_key is not null`),
    index("guest_barred_idx")
      .on(t.orgId)
      .where(sql`barred_at is not null`),
    index("guest_org_idx").on(t.orgId, t.keysVersion),
  ],
);

/** Two guests somebody looked at and said they are not one: never joined or asked about again. */
export const guestApart = pgTable(
  "guest_apart",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    /** The smaller id of the two. */
    guestId: uuid("guest_id")
      .notNull()
      .references(() => guest.id, { onDelete: "cascade" }),
    otherId: uuid("other_id")
      .notNull()
      .references(() => guest.id, { onDelete: "cascade" }),
    saidBy: uuid("said_by"),
    saidAt: ts("said_at").notNull().default(now()),
  },
  (t) => [
    primaryKey({ columns: [t.guestId, t.otherId] }),
    index("guest_apart_other_idx").on(t.otherId),
    index("guest_apart_org_idx").on(t.orgId),
  ],
);

/** A projection of its ordered revisions (spec 03 §3.5). */
export const booking = pgTable(
  "booking",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    channexBookingId: text("channex_booking_id").notNull().unique(),
    otaReservationCode: text("ota_reservation_code"),
    otaName: text("ota_name"),
    channelConnectionId: uuid("channel_connection_id"),
    status: text("status").notNull(), // new|modified|cancelled
    arrivalDate: date("arrival_date", { mode: "string" }).notNull(),
    departureDate: date("departure_date", { mode: "string" }).notNull(),
    currency: text("currency").notNull(),
    totalAmountMinor: bigint("total_amount_minor", { mode: "number" }).notNull(),
    otaCommissionMinor: bigint("ota_commission_minor", { mode: "number" }),
    /** Channex `payment_collect` / `payment_type`: who collects the money and how (null: unstated). */
    paymentCollect: text("payment_collect"),
    paymentType: text("payment_type"),
    guestId: uuid("guest_id").references(() => guest.id),
    /** When they are expected, "HH:MM": said last by the channel, by the guest or by staff (BK-12). */
    arrivalHour: text("arrival_hour"),
    /** What the guest asked for when booking: sealed JSON, a wish per line. */
    wishesEnc: text("wishes_enc"),
    /** Where they live and the company they travel for: sealed JSON. Every stay has its own invoice. */
    addressEnc: text("address_enc"),
    mappingState: text("mapping_state").notNull().default("mapped"), // mapped|unmapped_room|unmapped_rate
    opsState: text("ops_state").notNull().default("expected"),
    lastRevisionId: uuid("last_revision_id"),
    lastRevisionInsertedAt: text("last_revision_inserted_at"),
    lastSystemId: text("last_system_id"),
    ackedAt: ts("acked_at"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    index("booking_property_arrival_idx").on(t.propertyId, t.arrivalDate),
    index("booking_mapping_idx").on(t.orgId, t.mappingState),
    index("booking_guest_idx").on(t.guestId),
  ],
);

/** Append-only; system_id is Channex's idempotency key (INV-4, BK-2, BK-4). */
export const bookingRevision = pgTable(
  "booking_revision",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    channexRevisionId: text("channex_revision_id").notNull().unique(),
    systemId: text("system_id").notNull().unique(),
    revisionType: text("revision_type").notNull(), // new|modified|cancelled
    /** Only rows from before 0040 have it, until the night job has made them like the others. */
    rawPayload: jsonb("raw_payload"),
    /** The channel's message as it came, without the card: sealed, for a dispute. Null for our own. */
    rawSealed: text("raw_sealed"),
    /** What was read from it, without the guest (`StoredRevision`): the name must be forgettable. */
    normalised: jsonb("normalised").notNull(),
    diffFromPrevious: jsonb("diff_from_previous"),
    insertedAt: text("inserted_at").notNull(),
    receivedAt: ts("received_at").notNull().default(now()),
    appliedAt: ts("applied_at"),
    ackedAt: ts("acked_at"),
  },
  (t) => [
    index("booking_revision_booking_idx").on(t.bookingId, t.insertedAt),
    index("booking_revision_unacked_idx").on(t.orgId, t.ackedAt),
    index("booking_revision_open_idx")
      .on(t.orgId, t.id)
      .where(sql`${t.rawPayload} is not null`),
  ],
);

/** What the channel booked, for a stay a person put somewhere else. */
export interface StayPlacement {
  /** Null when the channel booked something we have no room type for. */
  channelRoomTypeId: string | null;
  channelRatePlanId?: string | null;
  channelPropertyId: string;
  by: string | null;
  at: string;
}

export const bookingRoom = pgTable(
  "booking_room",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    /** Where the guest stays. */
    roomTypeId: uuid("room_type_id").references(() => roomType.id),
    ratePlanId: uuid("rate_plan_id").references(() => ratePlan.id),
    /**
     * Set when a person put the stay here (BK-9): they mapped a room the channel sent unmapped, or
     * moved the guest to another place. It holds until the channel itself books something else.
     */
    placement: jsonb("placement").$type<StayPlacement | null>(),
    /**
     * The first night here for a guest who was moved in the middle of a stay (spec 08 §8.4b); the
     * nights before it stay where they were slept, in `booking_room_day`. Null for everybody else.
     */
    hereSince: date("here_since", { mode: "string" }),
    checkinDate: date("checkin_date", { mode: "string" }).notNull(),
    checkoutDate: date("checkout_date", { mode: "string" }).notNull(),
    occupancy: jsonb("occupancy")
      .notNull()
      .$type<{ adults: number; children: number; infants: number; ages?: number[] }>(),
    guestNames: jsonb("guest_names").notNull().$type<Array<{ name: string; surname: string }>>(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    assignedUnitId: uuid("assigned_unit_id"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    index("booking_room_booking_idx").on(t.bookingId),
    index("booking_room_here_since_idx")
      .on(t.id)
      .where(sql`here_since is not null`),
  ],
);

/**
 * Every time a person moved a stay to another room type or listing (spec 08 §8.4b): the timeline
 * tells it, and "Move back" returns to `from`.
 */
export const stayMove = pgTable(
  "stay_move",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    /** Not a foreign key: a room the channel cancels goes, what happened to it stays. */
    bookingRoomId: uuid("booking_room_id").notNull(),
    fromRoomTypeId: uuid("from_room_type_id")
      .notNull()
      .references(() => roomType.id),
    fromRatePlanId: uuid("from_rate_plan_id"),
    fromUnitId: uuid("from_unit_id"),
    toRoomTypeId: uuid("to_room_type_id")
      .notNull()
      .references(() => roomType.id),
    /** The nights left closed behind the guest, because something is broken there. */
    blockId: uuid("block_id"),
    movedBy: uuid("moved_by"),
    movedAt: ts("moved_at").notNull().default(now()),
  },
  (t) => [
    index("stay_move_booking_idx").on(t.bookingId, t.movedAt),
    index("stay_move_org_idx").on(t.orgId),
    index("stay_move_from_idx").on(t.fromRoomTypeId),
    index("stay_move_to_idx").on(t.toRoomTypeId),
  ],
);

/**
 * Where a guest sleeps, night by night, and what the night brings in: the basis for revenue reports
 * and owner statements (spec 03 §3.5).
 */
export const bookingRoomDay = pgTable(
  "booking_room_day",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingRoomId: uuid("booking_room_id")
      .notNull()
      .references(() => bookingRoom.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    roomTypeId: uuid("room_type_id"),
    date: date("date", { mode: "string" }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    /**
     * confirmed|cancelled|no_show. Only a confirmed night takes a room, is charged and counts: a
     * night of a room whose `stay_state` is a no-show says so here as well (spec 08 §8.10).
     */
    status: text("status").notNull().default("confirmed"),
  },
  (t) => [
    primaryKey({ columns: [t.bookingRoomId, t.date] }),
    index("booking_room_day_property_date_idx").on(t.propertyId, t.date),
  ],
);

/** Masked card metadata only (BK-7, INV-7: a check constraint rejects PAN-shaped values). */
export const paymentInstrument = pgTable("payment_instrument", {
  id: uuid("id").primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organization.id),
  bookingId: uuid("booking_id")
    .notNull()
    .references(() => booking.id),
  type: text("type").notNull().default("card"),
  cardType: text("card_type"),
  maskedNumber: text("masked_number"),
  expiry: text("expiry"),
  /** Not written since 0040: nobody was ever shown whose card it is. */
  cardholder: text("cardholder"),
  /** The card processor's names for a card the guest let us keep (spec 10 §10.4d), never a number. */
  provider: text("provider"),
  customerRef: text("customer_ref"),
  providerTokenRef: text("provider_token_ref"),
  /** When the guest said yes to keeping it for what is still to pay. */
  consentAt: ts("consent_at"),
  /** Virtual card: balance and charge window surfaced with a deadline reminder (spec 08 §8.9). */
  vccBalanceMinor: bigint("vcc_balance_minor", { mode: "number" }),
  vccEffectiveFrom: ts("vcc_effective_from"),
  vccEffectiveTo: ts("vcc_effective_to"),
  createdAt: ts("created_at").notNull().default(now()),
  /** When the guest gave this number and expiry; those from before 0043 count from `created_at`. */
  givenAt: ts("given_at"),
  purgeAfter: ts("purge_after"),
});

/**
 * What the channel that sold a booking is told about it (spec 05 BK-13): the guest never came, their
 * card does not work, or the booking ends because no other card came. It is written with the press
 * of the button and tried until the channel answers, so nothing is lost when that is busy.
 */
export const channelReport = pgTable(
  "channel_report",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    kind: text("kind").notNull(), // no_show|invalid_card|cancel_invalid_card
    /** Of a no-show: the guest is let off the fee, and the property the commission. */
    waivedFees: boolean("waived_fees"),
    state: text("state").notNull().default("waiting"), // waiting|told|refused|late|dropped
    /** Why the channel said no, in its own words. */
    answer: text("answer"),
    /** A try got no answer: the channel may know all the same. */
    unsure: boolean("unsure").notNull().default(false),
    attempts: integer("attempts").notNull().default(0),
    askedBy: text("asked_by"),
    askedAt: ts("asked_at").notNull(),
    /** The next try, while it waits. */
    tryAt: ts("try_at"),
    toldAt: ts("told_at"),
    /** Until when the guest has time to give another card. */
    otherCardBy: ts("other_card_by"),
  },
  (t) => [
    index("channel_report_booking_idx").on(t.bookingId, t.askedAt),
    uniqueIndex("channel_report_waiting_idx")
      .on(t.bookingId, t.kind)
      .where(sql`state = 'waiting'`),
    index("channel_report_due_idx")
      .on(t.tryAt)
      .where(sql`state = 'waiting'`),
    index("channel_report_org_idx").on(t.orgId, t.askedAt),
  ],
);
