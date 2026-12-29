import { sql } from "drizzle-orm";
import type {
  AssistantFeature,
  AssistantProvider,
  AssistantTone,
  MessageAssist,
  StoredTriage,
} from "@pms/core";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, property, user } from "./identity.js";
import { booking, guest } from "./reservations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/** One conversation with one guest on one channel (spec 09 §9.1). Bodies live on `message`. */
export const messageThread = pgTable(
  "message_thread",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    /** Channex thread id, or `booking:<channex booking id>` until the provider opens one. */
    providerThreadId: text("provider_thread_id").notNull(),
    provider: text("provider").notNull(), // booking_com|airbnb|expedia|direct|…
    bookingId: uuid("booking_id").references(() => booking.id),
    guestId: uuid("guest_id").references(() => guest.id),
    kind: text("kind").notNull().default("booking"), // booking|inquiry
    state: text("state").notNull().default("open"), // open|closed|no_reply_needed
    stateReason: text("state_reason"),
    guestNameEnc: text("guest_name_enc"),
    guestLanguage: text("guest_language"),
    unreadCount: integer("unread_count").notNull().default(0),
    lastMessageAt: ts("last_message_at"),
    lastInboundAt: ts("last_inbound_at"),
    lastOutboundAt: ts("last_outbound_at"),
    firstResponseDueAt: ts("first_response_due_at"),
    /** Set when the SLA clock stops; a later inbound restarts it (KPI source). */
    firstResponseAt: ts("first_response_at"),
    assigneeId: uuid("assignee_id").references(() => user.id),
    snoozedUntil: ts("snoozed_until"),
    tags: jsonb("tags").notNull().default([]).$type<string[]>(),
    /** AUTO-3: a guest replied after the last automated message; cleared when a human answers or closes. */
    automationHandover: boolean("automation_handover").notNull().default(false),
    /** What the guest's unanswered messages ask for (spec 09 §9.2a): kinds and times, never their words. */
    triage: jsonb("triage").$type<StoredTriage | null>(),
    /** False when the guest only said thank you: the thread is open and nobody owes it an answer. */
    answerNeeded: boolean("answer_needed").notNull().default(true),
    /** People answer here: nothing goes out by itself, whatever the place allows (spec 09 §9.2b). */
    byHand: boolean("by_hand").notNull().default(false),
    providerUpdatedAt: ts("provider_updated_at"),
    /** The guest was forgotten: what the channel repeats of it is not taken in again. */
    erasedAt: ts("erased_at"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    uniqueIndex("message_thread_provider_idx").on(t.propertyId, t.providerThreadId),
    index("message_thread_inbox_idx").on(t.orgId, t.state, t.lastInboundAt),
    index("message_thread_booking_idx").on(t.bookingId),
    index("message_thread_guest_idx").on(t.guestId),
    index("message_thread_due_idx")
      .on(t.firstResponseDueAt)
      .where(sql`first_response_due_at is not null`),
  ],
);

/**
 * Guest messages and internal notes share the timeline but not the shape (MSG-6):
 * a `note` row has no direction and no delivery state, enforced by a CHECK in
 * migration 0011, so nothing that delivers can even select it.
 */
export const message = pgTable(
  "message",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => messageThread.id),
    kind: text("kind").notNull(), // guest_message|note
    direction: text("direction"), // inbound|outbound (guest messages only)
    authorType: text("author_type").notNull(), // guest|staff|system|automation
    authorId: uuid("author_id"),
    bodyEnc: text("body_enc").notNull(),
    providerMessageId: text("provider_message_id"),
    /** queued|sent|failed|received, scheduled (waits for `scheduled_for`), held (the guest wrote first) */
    deliveryState: text("delivery_state"),
    deliveryError: text("delivery_error"),
    attempts: integer("attempts").notNull().default(0),
    /** Somebody is handing it to the channel right now; whoever comes by meanwhile leaves it alone. */
    sendingSince: ts("sending_since"),
    templateId: uuid("template_id"),
    automationRuleId: uuid("automation_rule_id"),
    automationRuleVersion: integer("automation_rule_version"),
    automationRuleName: text("automation_rule_name"),
    /** Send later (spec 09 §9.3): the worker queues the message once this has passed. */
    scheduledFor: ts("scheduled_for"),
    /** Keep a scheduled message back when the guest writes before it goes. */
    holdIfReply: boolean("hold_if_reply").notNull().default(false),
    /** How the words came about: from the guide, a rule, a model or a translation. */
    assist: jsonb("assist").$type<MessageAssist | null>(),
    /** What the sender typed, sealed, when the guest got a translation of it. */
    originalEnc: text("original_enc"),
    /** A guest's message in a colleague's language, sealed, so nobody has to ask a model twice. */
    translationEnc: text("translation_enc"),
    translationLang: text("translation_lang"),
    sentAt: ts("sent_at").notNull(),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    uniqueIndex("message_provider_idx").on(t.threadId, t.providerMessageId),
    index("message_thread_time_idx").on(t.threadId, t.sentAt),
    index("message_delivery_idx").on(t.orgId, t.deliveryState),
    index("message_scheduled_idx")
      .on(t.scheduledFor)
      .where(sql`delivery_state = 'scheduled'`),
  ],
);

/**
 * The model an organization connected for its inbox (spec 09 §9.3a): its own key, sealed, what it may
 * be asked, and who accepted that guests' words go there. No row, no model.
 */
export const assistantConnection = pgTable("assistant_connection", {
  orgId: uuid("org_id")
    .primaryKey()
    .references(() => organization.id),
  provider: text("provider").notNull().$type<AssistantProvider>(), // claude|compatible
  /** Where a model on the operator's own server answers; null for Claude. */
  baseUrl: text("base_url"),
  model: text("model").notNull(),
  modelName: text("model_name").notNull(),
  keyEnc: text("key_enc"),
  /** Enough of the key to recognise it in a list: the last four characters. */
  keyHint: text("key_hint"),
  features: jsonb("features").notNull().default([]).$type<AssistantFeature[]>(),
  tone: text("tone").notNull().default("friendly").$type<AssistantTone>(),
  instructions: text("instructions"),
  acceptedBy: uuid("accepted_by")
    .notNull()
    .references(() => user.id),
  acceptedAt: ts("accepted_at").notNull(),
  lastOkAt: ts("last_ok_at"),
  lastError: text("last_error"),
  lastErrorAt: ts("last_error_at"),
  updatedAt: ts("updated_at").notNull().default(now()),
});

/** What someone has typed and not sent, sealed: it survives a closed tab and warns colleagues. */
export const messageDraft = pgTable(
  "message_draft",
  {
    threadId: uuid("thread_id")
      .notNull()
      .references(() => messageThread.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bodyEnc: text("body_enc").notNull(),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.userId] })],
);

export const attachment = pgTable(
  "attachment",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => messageThread.id),
    /** Null only for what came in before files knew their message, until a poll finds it (MSG-30). */
    messageId: uuid("message_id").references(() => message.id),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull().default(0),
    /** Object-store key; inline `data:` until the storage port lands. */
    storageRef: text("storage_ref").notNull(),
    /** What the channel manager calls it: the file stays there. */
    providerRef: text("provider_ref"),
    /** `lost`: a complete read of the conversation no longer showed its message. */
    scanState: text("scan_state").notNull().default("pending"), // pending|clean|blocked|lost
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    index("attachment_thread_idx").on(t.threadId),
    index("attachment_message_idx").on(t.messageId),
    index("attachment_loose_idx")
      .on(t.threadId)
      .where(sql`message_id is null and scan_state = 'pending'`),
  ],
);

/** Saved replies, one row per language under the same name (spec 09 §9.3); not PII. */
export const messageTemplate = pgTable(
  "message_template",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    name: text("name").notNull(),
    category: text("category").notNull().default("general"),
    locale: text("locale").notNull().default("en"),
    channelScope: jsonb("channel_scope").$type<string[] | null>(),
    body: text("body").notNull(),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    uniqueIndex("message_template_name_idx")
      .on(t.orgId, t.name, t.locale)
      .where(sql`${t.archivedAt} is null`),
  ],
);

/**
 * The automatic messages of the guest journey (spec 09 §9.5), each with its own words. Every change
 * bumps `version`; runs record the version they used (AUTO-4).
 */
export const automationRule = pgTable(
  "automation_rule",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    name: text("name").notNull(),
    version: integer("version").notNull().default(1),
    trigger: text("trigger").notNull(),
    offsetDays: integer("offset_days"),
    atLocalTime: text("at_local_time"),
    conditions: jsonb("conditions").notNull().default({}).$type<Record<string, unknown>>(),
    /** What it says, per language; `main_locale` is for guests whose language is not there. */
    texts: jsonb("texts").notNull().default({}).$type<Record<string, string>>(),
    mainLocale: text("main_locale").notNull().default("en"),
    quietFrom: text("quiet_from"),
    quietTo: text("quiet_to"),
    enabled: boolean("enabled").notNull().default(false),
    /** Moments before this one are left alone (AUTO-10): it was switched on, or moved, later. */
    since: ts("since"),
    /** The ready-made message it was added from, so the page stops offering that one. */
    madeFrom: text("made_from"),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
    archivedAt: ts("archived_at"),
  },
  (t) => [index("automation_rule_org_idx").on(t.orgId, t.enabled)],
);

/**
 * One row per message, guest and moment: it makes sure nobody gets it twice, and says why it did
 * not go out. `held` waits for something and is looked at again; `executed_at` is the last look.
 */
export const automationRun = pgTable(
  "automation_run",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => automationRule.id),
    ruleVersion: integer("rule_version").notNull(),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    bookingId: uuid("booking_id").references(() => booking.id),
    threadId: uuid("thread_id").references(() => messageThread.id),
    dedupeKey: text("dedupe_key").notNull(),
    state: text("state").notNull(), // sent|held|skipped
    reason: text("reason"),
    scheduledFor: ts("scheduled_for"),
    executedAt: ts("executed_at").notNull().default(now()),
    messageId: uuid("message_id"),
  },
  (t) => [
    uniqueIndex("automation_run_dedupe_idx").on(t.orgId, t.dedupeKey),
    index("automation_run_booking_idx").on(t.bookingId),
    index("automation_run_recent_idx").on(t.orgId, t.executedAt),
    index("automation_run_held_idx")
      .on(t.orgId)
      .where(sql`${t.state} = 'held'`),
  ],
);

/** OTA reviews and our responses (spec 09 §9.7). Review text is public on the OTA; the guest name is not. */
export const review = pgTable(
  "review",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    providerReviewId: text("provider_review_id").notNull(),
    bookingId: uuid("booking_id").references(() => booking.id),
    ota: text("ota").notNull(),
    rating: integer("rating").notNull(),
    body: text("body").notNull(),
    guestNameEnc: text("guest_name_enc"),
    /** When the provider took the review in: the sync cursor. */
    insertedAt: ts("inserted_at").notNull(),
    /** When the guest wrote it: the date shown. */
    receivedAt: ts("received_at"),
    /** The OTA's reservation code, to find the stay when the booking link is missing. */
    otaReservationCode: text("ota_reservation_code"),
    canRespond: boolean("can_respond").notNull().default(true),
    /** The OTA's reply window, when it states one. */
    replyExpiresAt: ts("reply_expires_at"),
    /** Airbnb: hidden until the host reviews the guest. */
    hidden: boolean("hidden").notNull().default(false),
    responseState: text("response_state").notNull().default("pending"), // pending|queued|responded|failed|not_supported
    responseDueAt: ts("response_due_at"),
    /** Airbnb: the host's review of the guest, queued here and delivered by the worker. */
    guestReview: jsonb("guest_review"),
    guestReviewState: text("guest_review_state"), // null|queued|sent|failed
    guestReviewedAt: ts("guest_reviewed_at"),
    /** The guest was forgotten: the rating stays, and what the channel repeats is not taken in. */
    erasedAt: ts("erased_at"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    uniqueIndex("review_provider_idx").on(t.propertyId, t.providerReviewId),
    index("review_org_idx").on(t.orgId, t.responseState, t.insertedAt),
  ],
);

export const reviewResponse = pgTable(
  "review_response",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    reviewId: uuid("review_id")
      .notNull()
      .references(() => review.id),
    body: text("body").notNull(),
    authorId: uuid("author_id"),
    deliveryState: text("delivery_state").notNull().default("queued"), // queued|sent|failed
    deliveryError: text("delivery_error"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: ts("created_at").notNull().default(now()),
    sentAt: ts("sent_at"),
  },
  (t) => [index("review_response_review_idx").on(t.reviewId)],
);

/**
 * An Airbnb booking request waiting for the host (spec 09 §9.12): an inquiry, a reservation
 * request or an alteration request, mirrored from the provider's live feed. A decision is
 * final on the OTA's side; ours is recorded here with who made it.
 */
export const bookingRequest = pgTable(
  "booking_request",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    /** The live feed event id on the provider. */
    providerEventId: text("provider_event_id").notNull(),
    kind: text("kind").notNull(), // inquiry|reservation_request|alteration_request
    provider: text("provider").notNull().default("airbnb"),
    threadId: uuid("thread_id").references(() => messageThread.id),
    bookingId: uuid("booking_id").references(() => booking.id),
    /** open, deciding (our answer is on its way), or the outcome: accepted|declined|preapproved|special_offer|cancelled|resolved_elsewhere|expired */
    state: text("state").notNull().default("open"),
    /** The stay as the guest asked for it: dates, how many people, payout, listing. Who asks is not in it. */
    details: jsonb("details").notNull().default({}),
    guestNameEnc: text("guest_name_enc"),
    resolution: jsonb("resolution"),
    resolvedAt: ts("resolved_at"),
    resolvedBy: uuid("resolved_by").references(() => user.id),
    /** When the OTA stops waiting: Airbnb's own deadline, else 24 h after the guest asked (core `requestDeadline`). */
    respondBy: ts("respond_by"),
    providerInsertedAt: ts("provider_inserted_at").notNull(),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    uniqueIndex("booking_request_provider_idx").on(t.propertyId, t.providerEventId),
    index("booking_request_org_idx").on(t.orgId, t.state, t.respondBy),
    index("booking_request_open_idx")
      .on(t.respondBy)
      .where(sql`state = 'open'`),
  ],
);
