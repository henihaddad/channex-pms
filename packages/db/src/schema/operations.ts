import { sql } from "drizzle-orm";
import type { PaymentState } from "@pms/core";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { organization, property, user } from "./identity.js";
import { roomType } from "./inventory.js";
import { unit } from "./inventory-m2.js";
import { booking, bookingRoom } from "./reservations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/** A clean as its cleaner knows it. */
export interface ToldClean {
  who: string;
  date: string;
  from: string;
  to: string;
  sameDay: boolean;
}

/** Somebody who cannot do a clean they were given (spec 08 CLN-5): they are not asked again by itself. */
export interface DeclinedClean {
  by: string;
  at: string;
  why?: string;
}

/** Blocks: maintenance, owner stays, staff, renovation (spec 03 §3.6). Owner stays feed the statement. */
export const unitBlock = pgTable(
  "unit_block",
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
    unitId: uuid("unit_id").references(() => unit.id),
    dateFrom: date("date_from", { mode: "string" }).notNull(),
    /** Exclusive. */
    dateTo: date("date_to", { mode: "string" }).notNull(),
    reason: text("reason").notNull(), // maintenance|owner_stay|staff|renovation|calendar_link
    reducesAvailability: boolean("reduces_availability").notNull().default(true),
    note: text("note"),
    ownerId: uuid("owner_id"),
    maintenanceIssueId: uuid("maintenance_issue_id"),
    /** Closed by another site's calendar (spec 06 §6.7a), not by a person here. */
    calendarLinkId: uuid("calendar_link_id"),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
    /** Also when it ends early, is taken back or comes back: the figures of the place follow it. */
    updatedAt: ts("updated_at").notNull().default(now()),
    cancelledAt: ts("cancelled_at"),
  },
  (t) => [
    index("unit_block_property_dates_idx").on(t.propertyId, t.dateFrom, t.dateTo),
    index("unit_block_owner_idx")
      .on(t.orgId, t.createdAt)
      .where(sql`owner_id is not null`),
  ],
);

export const crew = pgTable(
  "crew",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    name: text("name").notNull(),
    serviceArea: text("service_area"),
    skills: jsonb("skills").notNull().default([]).$type<string[]>(),
    /** Base position for routing suggestions. */
    lat: text("lat"),
    lng: text("lng"),
    createdAt: ts("created_at").notNull().default(now()),
    archivedAt: ts("archived_at"),
  },
  (t) => [index("crew_org_idx").on(t.orgId)],
);

export const crewMember = pgTable(
  "crew_member",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    crewId: uuid("crew_id")
      .notNull()
      .references(() => crew.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    role: text("role").notNull().default("cleaner"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    primaryKey({ columns: [t.crewId, t.userId] }),
    index("crew_member_user_idx").on(t.userId),
  ],
);

/** What is ticked off in a clean of one kind: everywhere, or in addition at one place (OPS-14). */
export const checklist = pgTable(
  "checklist",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id").references(() => property.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    taskType: text("task_type").notNull().default("changeover"),
    items: jsonb("items")
      .notNull()
      .$type<Array<{ key: string; label: string; requiresPhoto: boolean }>>(),
    createdAt: ts("created_at").notNull().default(now()),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    // one list per kind of clean, and one more per place that needs something of its own
    uniqueIndex("checklist_kind_idx")
      .on(t.orgId, t.taskType)
      .where(sql`archived_at is null and property_id is null`),
    uniqueIndex("checklist_place_kind_idx")
      .on(t.propertyId, t.taskType)
      .where(sql`archived_at is null and property_id is not null`),
  ],
);

/** Planned from the bookings (spec 03 §3.6, OPS-1), or added by a person (OPS-12). */
export const turnoverTask = pgTable(
  "turnover_task",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id),
    date: date("date", { mode: "string" }).notNull(),
    type: text("type").notNull(),
    windowFrom: text("window_from").notNull(),
    windowTo: text("window_to").notNull(),
    isSameDay: boolean("is_same_day").notNull().default(false),
    departingBookingId: uuid("departing_booking_id"),
    arrivingBookingId: uuid("arriving_booking_id"),
    state: text("state").notNull().default("planned"),
    /** The person or API key that added it; null for what the bookings plan, and only that is planned again. */
    addedBy: uuid("added_by"),
    /** The person or API key that said no clean is needed here: it is not planned again for the same guest. */
    skippedBy: uuid("skipped_by"),
    assigneeId: uuid("assignee_id"),
    /**
     * The person or API key that gave it last, or took it away: people are not told of what they did
     * themselves. Null where it came or went by itself, with who cleans there regularly.
     */
    assignedBy: uuid("assigned_by"),
    /** What the person was last told about this clean (spec 09 §9.11); null when nobody was. */
    told: jsonb("told").$type<ToldClean | null>(),
    /** Who said that they cannot, the first one first. */
    declined: jsonb("declined").notNull().default([]).$type<DeclinedClean[]>(),
    crewId: uuid("crew_id"),
    /** Not used any more: the order of a day is worked out when it is read (OPS-2). */
    sequence: integer("sequence"),
    travelMinutesEstimate: integer("travel_minutes_estimate"),
    checklistId: uuid("checklist_id"),
    progress: jsonb("progress")
      .notNull()
      .default([])
      .$type<Array<{ key: string; done: boolean; photoRef?: string }>>(),
    /** Not used any more: it said that there was a photo; the photos are in `clean_photo` (OPS-8). */
    photos: jsonb("photos")
      .notNull()
      .default([])
      .$type<Array<{ ref: string; takenAt: string; lat?: number; lng?: number }>>(),
    notes: text("notes"),
    durationActualMinutes: integer("duration_actual_minutes"),
    escalatedLevel: text("escalated_level"),
    lastChange: text("last_change"),
    acceptedAt: ts("accepted_at"),
    startedAt: ts("started_at"),
    doneAt: ts("done_at"),
    doneBy: uuid("done_by"),
    inspectedAt: ts("inspected_at"),
    cancelledAt: ts("cancelled_at"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    // a cancelled one stays for the record and does not stand in the way of the next (OPS-11)
    uniqueIndex("turnover_task_key_idx")
      .on(t.unitId, t.date, t.type)
      .where(sql`state <> 'cancelled'`),
    index("turnover_task_property_date_idx").on(t.propertyId, t.date),
    index("turnover_task_assignee_idx").on(t.assigneeId, t.date),
    index("turnover_task_org_date_idx").on(t.orgId, t.date),
  ],
);

export const maintenanceIssue = pgTable(
  "maintenance_issue",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    unitId: uuid("unit_id").references(() => unit.id),
    taskId: uuid("task_id"),
    reportedBy: uuid("reported_by"),
    reportedVia: text("reported_via").notNull().default("staff"), // staff|cleaner|guest|owner
    severity: text("severity").notNull().default("normal"), // low|normal|high|urgent
    category: text("category").notNull().default("general"),
    description: text("description").notNull(),
    /** Never used: the photos are in `clean_photo` (OPS-8). */
    photos: jsonb("photos").notNull().default([]).$type<string[]>(),
    state: text("state").notNull().default("open"), // open|assigned|in_progress|closed
    blocksAvailability: boolean("blocks_availability").notNull().default(false),
    assigneeId: uuid("assignee_id"),
    assignedBy: uuid("assigned_by"),
    /** Who was told that it is theirs (spec 09 §9.11). */
    toldAssigneeId: uuid("told_assignee_id"),
    vendor: text("vendor"),
    /** What was done about it, in the words of whoever did it. */
    outcome: text("outcome"),
    costMinor: bigint("cost_minor", { mode: "number" }),
    rebillToOwner: boolean("rebill_to_owner").notNull().default(false),
    ownerExpenseId: uuid("owner_expense_id"),
    /** The stay and the conversation it was reported in, so the guest hears when it is fixed. */
    bookingId: uuid("booking_id").references(() => booking.id),
    threadId: uuid("thread_id"),
    messageId: uuid("message_id"),
    createdAt: ts("created_at").notNull().default(now()),
    closedAt: ts("closed_at"),
    closedBy: uuid("closed_by"),
  },
  (t) => [
    index("maintenance_issue_property_idx").on(t.propertyId, t.state),
    index("maintenance_issue_thread_idx").on(t.threadId),
    index("maintenance_issue_assignee_idx")
      .on(t.assigneeId)
      .where(sql`assignee_id is not null`),
    index("maintenance_issue_org_idx").on(t.orgId, t.createdAt),
  ],
);

/**
 * How guests get into a place, and on top of it into one of its rooms (spec 08 §8.4a): one row for
 * the place (`unit_id` null), and one for each room with a code of its own.
 */
export const wayIn = pgTable(
  "way_in",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id, { onDelete: "cascade" }),
    unitId: uuid("unit_id").references(() => unit.id, { onDelete: "cascade" }),
    way: text("way").notNull(), // fixed|per_guest|met
    opens: text("opens").notNull().default("door"), // door|key_box
    /** The code everybody types, sealed; only where it is the same for all. */
    codeEnc: text("code_enc"),
    codeMasked: text("code_masked"),
    /** For codes we make: how long they are, and who puts them on the door. */
    digits: integer("digits").notNull().default(6),
    setter: text("setter").notNull().default("office"), // office|cleaner
    /** What guests are told with it, by language: where the key box hangs, who lets them in. */
    notes: jsonb("notes").notNull().default({}).$type<Record<string, string>>(),
    mainLocale: text("main_locale").notNull().default("en"),
    /** For the host's own people alone, sealed: the code they use, the alarm. */
    staffNoteEnc: text("staff_note_enc"),
    /** Since when guests get in like this, with this code. */
    since: ts("since").notNull(),
    updatedBy: uuid("updated_by"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    index("way_in_org_idx").on(t.orgId, t.propertyId),
    uniqueIndex("way_in_place_idx")
      .on(t.propertyId)
      .where(sql`unit_id is null`),
    uniqueIndex("way_in_room_idx")
      .on(t.unitId)
      .where(sql`unit_id is not null`),
  ],
);

/** A code one stay gets in with: sealed, never logged, gone with the booking (INV-14, INV-7). */
export const accessCredential = pgTable(
  "access_credential",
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
    /** The room it opens; null for the door of the whole place. */
    unitId: uuid("unit_id").references(() => unit.id),
    opens: text("opens").notNull().default("door"), // door|key_box
    /** The place's own code, one we made for this guest, or one somebody typed for this stay. */
    madeBy: text("made_by").notNull().default("hand"), // fixed|guest|hand
    valueEnc: text("value_enc").notNull(),
    valueMasked: text("value_masked").notNull(),
    validFrom: ts("valid_from").notNull(),
    validTo: ts("valid_to").notNull(),
    providerRef: text("provider_ref"),
    deliveryState: text("delivery_state").notNull().default("pending"), // pending|scheduled|delivered
    issuedAt: ts("issued_at").notNull().default(now()),
    issuedBy: text("issued_by"),
    /** Since when the door knows it (OPS-15). No guest is told a code before that. */
    setAt: ts("set_at"),
    setBy: uuid("set_by"),
    /** The hours the lock was told; null where it was told none and just opens. */
    setFrom: ts("set_from"),
    setTo: ts("set_to"),
    revokedAt: ts("revoked_at"),
    revokeReason: text("revoke_reason"),
    /** Taken off the door after it was revoked. */
    removedAt: ts("removed_at"),
  },
  (t) => [
    index("access_credential_booking_idx").on(t.bookingId),
    index("access_credential_place_idx").on(t.propertyId, t.validTo),
    // what the lock was told no longer fits the stay, or nobody has told it anything
    index("access_credential_to_set_idx")
      .on(t.orgId, t.validFrom)
      .where(
        sql`${t.revokedAt} is null and (${t.setAt} is null or ${t.setFrom} > ${t.validFrom} or ${t.setTo} < ${t.validTo} or ${t.validFrom} - ${t.setFrom} >= interval '12 hours' or ${t.setTo} - ${t.validTo} >= interval '12 hours')`,
      ),
    index("access_credential_to_take_off_idx")
      .on(t.orgId, t.validTo)
      .where(
        sql`${t.revokedAt} is not null and ${t.setAt} is not null and ${t.removedAt} is null and ${t.madeBy} <> 'fixed'`,
      ),
  ],
);

export type NoteReaders = "staff" | "cleaners";

export const note = pgTable(
  "note",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    subjectType: text("subject_type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    body: text("body").notNull(),
    pinned: boolean("pinned").notNull().default(false),
    /** Who reads it: `staff`, or `cleaners` as well (OPS-19). */
    visibility: text("visibility").notNull().default("staff").$type<NoteReaders>(),
    authorId: uuid("author_id"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    index("note_subject_idx").on(t.subjectType, t.subjectId),
    index("note_pinned_idx")
      .on(t.orgId)
      .where(sql`pinned`),
  ],
);

/** Folio per booking, splittable (spec 08 §8.9). */
export const folio = pgTable(
  "folio",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    bookingId: uuid("booking_id").references(() => booking.id),
    label: text("label").notNull().default("Main"),
    currency: text("currency").notNull(),
    state: text("state").notNull().default("open"), // open|closed
    createdAt: ts("created_at").notNull().default(now()),
    closedAt: ts("closed_at"),
  },
  (t) => [index("folio_booking_idx").on(t.bookingId), index("folio_property_idx").on(t.propertyId)],
);

export const folioLine = pgTable(
  "folio_line",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    folioId: uuid("folio_id")
      .notNull()
      .references(() => folio.id),
    kind: text("kind").notNull(),
    description: text("description").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    /** Idempotency key for automatic postings (daily close). */
    postingKey: text("posting_key"),
    invoiceId: uuid("invoice_id"),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    index("folio_line_folio_idx").on(t.folioId),
    uniqueIndex("folio_line_posting_key_idx").on(t.postingKey),
    // lines come one after the other, so the newest lie together: what was charged since the last look
    index("folio_line_created_idx").using("brin", t.createdAt),
  ],
);

export const payment = pgTable(
  "payment",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    folioId: uuid("folio_id")
      .notNull()
      .references(() => folio.id),
    method: text("method").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    /** Money in is `captured`; money back to a card is `refunding` until the processor has done it. */
    state: text("state").notNull().default("captured").$type<PaymentState>(),
    reason: text("reason"),
    providerRef: text("provider_ref"),
    /** For money given back: the payment it came from. Its own amount is negative. */
    refundOf: uuid("refund_of").references((): AnyPgColumn => payment.id),
    /** The day it came in, or was decided to go back. */
    receivedAt: ts("received_at").notNull().default(now()),
    /** When the processor was asked for it the last time; a new time makes it a new request. */
    askedAt: ts("asked_at"),
    /** Why the processor would not give it back. */
    lastError: text("last_error"),
    createdBy: text("created_by"),
    /** Who wrote it, from the transaction itself: a guest who pays on a page, the worker, or staff. */
    actorType: text("actor_type").default(sql`nullif(current_setting('app.actor_type', true), '')`),
  },
  (t) => [
    index("payment_folio_idx").on(t.folioId),
    index("payment_received_idx").on(t.orgId, t.receivedAt),
    index("payment_refund_of_idx")
      .on(t.refundOf)
      .where(sql`refund_of is not null`),
    // what a job has to ask for again, or a person has to look at
    index("payment_going_back_idx")
      .on(t.askedAt)
      .where(sql`state in ('refunding', 'failed')`),
    check(
      "payment_going_back",
      sql`state <> 'refunding' or (amount_minor < 0 and refund_of is not null and asked_at is not null)`,
    ),
  ],
);

/** Gapless per property and year: the sequence row is locked on issue. */
export const invoiceSequence = pgTable(
  "invoice_sequence",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    year: integer("year").notNull(),
    prefix: text("prefix").notNull(),
    lastSeq: integer("last_seq").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.propertyId, t.year] })],
);

export const invoice = pgTable(
  "invoice",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    folioId: uuid("folio_id")
      .notNull()
      .references(() => folio.id),
    number: text("number").notNull(),
    kind: text("kind").notNull().default("invoice"), // invoice|credit_note
    currency: text("currency").notNull(),
    totalMinor: bigint("total_minor", { mode: "number" }).notNull(),
    fxRate: text("fx_rate"),
    issuedAt: ts("issued_at").notNull().default(now()),
    issuedBy: text("issued_by"),
    creditsInvoiceId: uuid("credits_invoice_id"),
    pdfRef: text("pdf_ref"),
  },
  (t) => [uniqueIndex("invoice_number_idx").on(t.propertyId, t.number)],
);

/** Business date per property; daily close is idempotent and re-runnable (spec 08 §8.9). */
export const dailyClose = pgTable(
  "daily_close",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    businessDate: date("business_date", { mode: "string" }).notNull(),
    postedLines: integer("posted_lines").notNull().default(0),
    flaggedFolios: jsonb("flagged_folios")
      .notNull()
      .default([])
      .$type<Array<{ bookingId: string; balanceMinor: number }>>(),
    runs: integer("runs").notNull().default(1),
    closedAt: ts("closed_at").notNull().default(now()),
  },
  (t) => [primaryKey({ columns: [t.propertyId, t.businessDate] })],
);

export const savedView = pgTable("saved_view", {
  id: uuid("id").primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organization.id),
  userId: uuid("user_id").notNull(),
  surface: text("surface").notNull().default("reservations"),
  name: text("name").notNull(),
  filters: jsonb("filters").notNull().$type<Record<string, unknown>>(),
  createdAt: ts("created_at").notNull().default(now()),
});

/** RES-3: a modification badge persists until acknowledged. */
export const bookingAcknowledgement = pgTable(
  "booking_acknowledgement",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    /** The Channex revision id (what booking.last_revision_id holds). */
    revisionId: text("revision_id").notNull(),
    acknowledgedBy: uuid("acknowledged_by").notNull(),
    acknowledgedAt: ts("acknowledged_at").notNull().default(now()),
  },
  (t) => [primaryKey({ columns: [t.bookingId, t.revisionId] })],
);

/** Front desk (hotel kind): check-in/out state per booking room. */
export const stayState = pgTable(
  "stay_state",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingRoomId: uuid("booking_room_id")
      .primaryKey()
      .references(() => bookingRoom.id, { onDelete: "cascade" }),
    bookingId: uuid("booking_id").notNull(),
    state: text("state").notNull().default("expected"), // expected|checked_in|checked_out|no_show
    checkedInAt: ts("checked_in_at"),
    checkedOutAt: ts("checked_out_at"),
    noShowReason: text("no_show_reason"),
    /** What the guest was told they owe for not coming; null when the channel settles it. */
    noShowFeeMinor: bigint("no_show_fee_minor", { mode: "number" }),
    updatedBy: text("updated_by"),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [index("stay_state_booking_idx").on(t.bookingId)],
);

/**
 * What a channel was told about a booking (spec 08 §8.4): the guest never came, their card does
 * not work, cancel it because of the card. Sent by the worker, which writes down the answer.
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
    /** A no-show: whether the property charges the guest nothing for it. */
    waivedFees: boolean("waived_fees").notNull().default(false),
    state: text("state").notNull().default("sending"), // sending|accepted|refused
    error: text("error"),
    reportedBy: text("reported_by").notNull(),
    reportedAt: ts("reported_at").notNull().default(now()),
    settledAt: ts("settled_at"),
  },
  (t) => [
    index("channel_report_booking_idx").on(t.bookingId),
    index("channel_report_org_idx").on(t.orgId),
    // one report of a kind at a time; a refused one may be sent again
    uniqueIndex("channel_report_once_idx")
      .on(t.bookingId, t.kind)
      .where(sql`state <> 'refused'`),
  ],
);
