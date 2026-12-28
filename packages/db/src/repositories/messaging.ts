import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  bookingBalance,
  firstResponseDue,
  guestGuideVariables,
  Id,
  matchesView,
  HOUSE_ASKS,
  normaliseSections,
  owedMinor,
  parseHostContact,
  providerCode,
  requestDeadline,
  requestOutcome,
  slaState,
  storedTriage,
  triage,
  TRIAGE_VERSION,
  type AutomationRule,
  type AutomationTrigger,
  type BookingForAutomation,
  type Crypto,
  type InboxView,
  type MessageTemplate,
  type SlaState,
  type TemplateContext,
  type Thread,
  type GuestReview,
  type GuideSection,
  type HouseAnswers,
  type HouseAsk,
  type LiveFeedEvent,
  type MessageAssist,
  type PropertyGuide,
  type StoredTriage,
  type ThreadPage,
} from "@pms/core";
import * as s from "../schema/index.js";
import { isoAt, rawRows, type Tx } from "../tenant.js";
import { HOUSE_TIMES } from "./operations.js";
import { askNews } from "./outbox.js";
import { DrizzleTermsRepository } from "./terms.js";

export interface ThreadRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  provider: string;
  providerThreadId: string;
  kind: "booking" | "inquiry";
  state: "open" | "closed" | "no_reply_needed";
  guestName: string;
  guestLanguage: string | null;
  preview: string;
  unreadCount: number;
  lastMessageAt: string | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  firstResponseDueAt: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  snoozedUntil: string | null;
  tags: string[];
  automationHandover: boolean;
  bookingId: string | null;
  arrivalDate: string | null;
  departureDate: string | null;
  bookingStatus: string | null;
  opsState: string | null;
  /** What the guest's waiting messages ask for, how urgent it is and in which language (§9.2a). */
  triage: StoredTriage | null;
  /** False when nobody owes this conversation an answer: the guest said thank you. */
  answerNeeded: boolean;
  /** Who wrote the last line, so the list can say "You:". */
  previewBy: "guest" | "staff" | "automation" | null;
  /** When a reply that is already written goes out. */
  scheduledReplyAt: string | null;
  /** Colleagues with something typed and not sent here, newest first (spec 09 §9.4). */
  drafts: Array<{ userId: string; name: string; at: string }>;
  sla: SlaState;
}

/** Minutes an automatic answer waits, so a person who is there can answer first. */
export const AUTO_ANSWER_MINUTES = 5;
const autoAnswerMinutes = (v: unknown): number => {
  const n = typeof v === "number" || typeof v === "string" ? Math.round(Number(v)) : NaN;
  return Number.isFinite(n) ? Math.min(120, Math.max(1, n)) : AUTO_ANSWER_MINUTES;
};

export interface InboxSettings {
  houseAnswers: HouseAnswers;
  autoAnswer: { on: boolean; minutes: number };
}

export interface PropertyAnswerSettings extends InboxSettings {
  id: string;
  title: string;
  killSwitch: boolean;
  /** A published guide: without one, nothing can be answered from it. */
  guide: boolean;
}

/** What `property.settings` holds, read with care: it is JSON that older versions wrote too. */
function readInboxSettings(
  house: Record<string, unknown> | null | undefined,
  auto: { on?: unknown; minutes?: unknown } | null | undefined,
): InboxSettings {
  return {
    houseAnswers: Object.fromEntries(
      HOUSE_ASKS.flatMap((k) => {
        const v = house?.[k];
        return v === "yes" || v === "no" ? [[k, v] as const] : [];
      }),
    ),
    autoAnswer: { on: auto?.on === true, minutes: autoAnswerMinutes(auto?.minutes) },
  };
}

export interface MessageRow {
  id: string;
  kind: "guest_message" | "note";
  direction: "inbound" | "outbound" | null;
  authorType: "guest" | "staff" | "system" | "automation";
  authorId: string | null;
  authorName: string | null;
  body: string;
  deliveryState: string | null;
  deliveryError: string | null;
  providerMessageId: string | null;
  sentAt: string;
  automationRuleName: string | null;
  automationRuleVersion: number | null;
  templateId: string | null;
  /** A reply waiting for its time, or kept back because the guest wrote first. */
  scheduledFor: string | null;
  holdIfReply: boolean;
  /** How the words came about, and what the sender typed when the guest got a translation. */
  assist: MessageAssist | null;
  original: string | null;
  /** The message in a colleague's language, when a model translated it before. */
  translation: { language: string; text: string } | null;
  attachments: Array<{ id: string; filename: string; contentType: string; storageRef: string }>;
}

export interface ThreadDetail extends ThreadRow {
  messages: MessageRow[];
  booking: {
    id: string;
    otaReservationCode: string | null;
    arrivalDate: string;
    departureDate: string;
    status: string;
    opsState: string;
    currency: string;
    totalMinor: number;
    balanceMinor: number;
    roomType: string | null;
    unit: string | null;
    previousStays: number;
  } | null;
}

export interface BookingRequestRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  providerEventId: string;
  kind: "inquiry" | "reservation_request" | "alteration_request";
  provider: string;
  threadId: string | null;
  bookingId: string | null;
  state: string;
  details: LiveFeedEvent["details"];
  resolution: Record<string, unknown> | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  respondBy: string | null;
  providerInsertedAt: string;
  guestName: string | null;
}

interface RequestRaw {
  id: string;
  property_id: string;
  property_title: string;
  provider_event_id: string;
  kind: string;
  provider: string;
  thread_id: string | null;
  booking_id: string | null;
  state: string;
  details: LiveFeedEvent["details"];
  resolution: Record<string, unknown> | null;
  resolved_at: string | null;
  resolved_by: string | null;
  respond_by: string | null;
  provider_inserted_at: string;
  guest_name_enc: string | null;
}

const REQUEST_SELECT = sql`select r.id, r.property_id, p.title as property_title, r.provider_event_id, r.kind,
      r.provider, r.thread_id, r.booking_id, r.state, r.details, r.resolution,
      r.resolved_at::text as resolved_at, r.resolved_by, r.respond_by::text as respond_by,
      r.provider_inserted_at::text as provider_inserted_at, t.guest_name_enc
    from booking_request r
    join property p on p.id = r.property_id
    left join message_thread t on t.id = r.thread_id`;

export interface QueuedOutbound {
  id: string;
  threadId: string;
  providerThreadId: string;
  provider: string;
  propertyId: string;
  body: string;
  attempts: number;
  attachmentProviderRefs: string[];
  /** The stay a direct thread is about: its guest is written to by mail. */
  bookingId: string | null;
}

export interface RuleRow extends AutomationRule {
  templateName: string;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationBooking extends BookingForAutomation {
  channexBookingId: string;
  guestId: string | null;
  /** Provider timestamps of the first and latest revision: the anchors for event triggers. */
  createdAt: string;
  updatedAt: string;
  propertyTitle: string;
}

export interface ReviewRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  provider: string;
  rating: number;
  body: string;
  guestName: string;
  insertedAt: string;
  /** When the guest wrote it. */
  receivedAt: string;
  canRespond: boolean;
  /** Airbnb: hidden on the OTA until the host reviews the guest. */
  hidden: boolean;
  responseState: string;
  responseDueAt: string | null;
  response: { body: string; deliveryState: string; sentAt: string | null } | null;
  bookingId: string | null;
  /** Airbnb: our review of the guest, once written (queued|sent|failed). */
  guestReview: (GuestReview & { deliveryState: string; reviewedAt: string | null }) | null;
}

/**
 * A rule's own message (alias `m`): "thank you for booking", "we got your message". It is not an
 * answer to what the guest asked. An automatic answer from the guide is (`assist.automatic`).
 */
const NOTICE = sql`(m.author_type = 'automation' and coalesce((m.assist->>'automatic')::boolean, false) = false)`;
const NOTICE_O = sql`(o.author_type = 'automation' and coalesce((o.assist->>'automatic')::boolean, false) = false)`;

const later = (a: string | undefined, b: string): string => (a !== undefined && a > b ? a : b);
const preview = (body: string): string => (body.length > 90 ? `${body.slice(0, 90)}…` : body);

/** Threads, messages, templates, automation and reviews (spec 09). Bodies and guest names are sealed. */
export class DrizzleMessagingRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  // ---- sync (CXMSG-2, CXMSG-3) ------------------------------------------------------------

  /** Latest provider change we have seen for a property; the poll asks for everything since then. */
  async syncCursor(propertyId: string): Promise<string | null> {
    const [r] = await rawRows<{ at: string | null }>(
      this.tx,
      sql`select max(provider_updated_at)::text as at from message_thread where property_id = ${propertyId}`,
    );
    return r?.at ?? null;
  }

  /**
   * Idempotent upsert of a provider thread: unknown messages are appended (by
   * provider message id), unread and SLA fields move only on new inbound.
   * Outbound messages we queued ourselves are matched by provider id and marked sent.
   */
  async upsertFromProvider(
    propertyId: string,
    t: ThreadPage["threads"][number],
    nowIso: string,
    sla?: { firstResponseMinutes: number; resolutionHours: number },
  ): Promise<{ threadId: string; newInbound: number; created: boolean }> {
    const provider = providerCode(t.provider);
    const [booking] = t.bookingId
      ? await rawRows<{ id: string; guest_id: string | null }>(
          this.tx,
          sql`select id, guest_id from booking where property_id = ${propertyId} and channex_booking_id = ${t.bookingId}`,
        )
      : [];
    let [existing] = await rawRows<{ id: string; state: string }>(
      this.tx,
      sql`select id, state from message_thread where property_id = ${propertyId} and provider_thread_id = ${t.id}`,
    );
    if (!existing && booking) {
      // we wrote first through `booking:<id>`: from now on it is the provider's thread, and an
      // answer goes back the way the guest wrote
      const [placeholder] = await rawRows<{ id: string; state: string }>(
        this.tx,
        sql`select id, state from message_thread where property_id = ${propertyId} and provider_thread_id = ${"booking:" + t.bookingId}`,
      );
      if (placeholder) {
        await this.tx.execute(
          sql`update message_thread set provider_thread_id = ${t.id}, provider = ${provider} where id = ${placeholder.id}`,
        );
        existing = placeholder;
      }
    }
    let threadId = existing?.id;
    let created = false;
    if (!threadId) {
      threadId = Id.next();
      created = true;
      await this.tx.insert(s.messageThread).values({
        id: threadId,
        orgId: this.orgId,
        propertyId,
        providerThreadId: t.id,
        provider,
        bookingId: booking?.id ?? null,
        guestId: booking?.guest_id ?? null,
        kind: t.kind ?? (t.bookingId ? "booking" : "inquiry"),
        state: t.state === "closed" ? "closed" : "open",
        guestNameEnc: t.guestName ? await this.crypto.seal(t.guestName) : null,
        guestLanguage: t.guestLanguage ?? null,
        providerUpdatedAt: t.updatedAt ?? nowIso,
      });
    }
    // an automatic "we got your message" comes back from the provider too, and answers nobody
    const known = new Map(
      (
        await rawRows<{ pid: string; notice: boolean }>(
          this.tx,
          sql`select provider_message_id as pid, ${NOTICE} as notice from message m where m.thread_id = ${threadId} and m.provider_message_id is not null`,
        )
      ).map((r) => [r.pid, r.notice]),
    );
    let newInbound = 0;
    let lastInbound: string | undefined;
    let lastOutbound: string | undefined;
    let lastAny: string | undefined;
    for (const m of t.messages) {
      // every outbound message the provider shows us, stored already or not: a thread whose
      // reply we recorded before we tracked this still heals itself on the next poll
      if (known.has(m.id)) {
        if (m.direction === "outbound" && !known.get(m.id))
          lastOutbound = later(lastOutbound, m.sentAt);
        continue;
      }
      if (m.direction === "outbound") {
        // one of ours? match the oldest queued/sent message without a provider id and the same body
        const [ours] = await rawRows<{ id: string; notice: boolean }>(
          this.tx,
          sql`select m.id, ${NOTICE} as notice from message m where m.thread_id = ${threadId} and m.kind = 'guest_message' and m.direction = 'outbound'
              and m.delivery_state not in ('scheduled', 'held')
              and m.provider_message_id is null and m.body_enc = ${await this.crypto.seal(m.body)} order by m.sent_at asc limit 1`,
        );
        if (!ours?.notice) lastOutbound = later(lastOutbound, m.sentAt);
        if (ours) {
          await this.tx.execute(
            sql`update message set provider_message_id = ${m.id}, delivery_state = 'sent' where id = ${ours.id}`,
          );
          known.set(m.id, ours.notice);
          continue;
        }
      }
      await this.tx.insert(s.message).values({
        id: Id.next(),
        orgId: this.orgId,
        threadId,
        kind: "guest_message",
        direction: m.direction,
        authorType:
          m.direction === "inbound" ? (m.authorType === "system" ? "system" : "guest") : "staff",
        bodyEnc: await this.crypto.seal(m.body),
        providerMessageId: m.id,
        deliveryState: m.direction === "inbound" ? "received" : "sent",
        sentAt: m.sentAt || nowIso,
      });
      known.set(m.id, false);
      for (const a of m.attachments ?? [])
        await this.tx.insert(s.attachment).values({
          id: Id.next(),
          orgId: this.orgId,
          threadId,
          filename: a.filename,
          contentType: a.contentType,
          storageRef: `provider:${a.id}`,
          providerRef: a.id,
          scanState: "pending",
        });
      lastAny = later(lastAny, m.sentAt);
      if (m.direction === "inbound") {
        newInbound += 1;
        lastInbound = later(lastInbound, m.sentAt);
      }
    }
    const lastBody = t.messages.at(-1)?.body;
    if (newInbound > 0 && lastInbound) {
      const due = firstResponseDue(lastInbound, sla);
      await this.tx.execute(sql`
        update message_thread set unread_count = unread_count + ${newInbound}, last_inbound_at = ${lastInbound},
          last_message_at = greatest(coalesce(last_message_at, ${lastInbound}), ${lastInbound}),
          first_response_due_at = case when last_outbound_at is null or last_outbound_at < ${lastInbound} then ${due} else first_response_due_at end,
          first_response_at = case when last_outbound_at is null or last_outbound_at < ${lastInbound} then null else first_response_at end,
          state = case when state = 'closed' then 'open' else state end,
          snoozed_until = null, updated_at = now()
        where id = ${threadId}`);
      await this.readGuest(threadId);
      await askNews(this.tx, this.orgId);
    }
    // a reply sent on the OTA's own app comes back through the pull: it answers the guest,
    // so the thread is neither unanswered nor breaching (MSG-1)
    if (lastOutbound)
      await this.tx.execute(sql`
        update message_thread set last_outbound_at = greatest(last_outbound_at, ${lastOutbound}::timestamptz),
          first_response_at = case when first_response_at is null and last_inbound_at is not null
            and ${lastOutbound}::timestamptz >= last_inbound_at then ${lastOutbound}::timestamptz else first_response_at end,
          first_response_due_at = case when last_inbound_at is null or ${lastOutbound}::timestamptz >= last_inbound_at
            then null else first_response_due_at end
        where id = ${threadId}`);
    await this.tx.execute(sql`
      update message_thread set provider_updated_at = greatest(coalesce(provider_updated_at, ${t.updatedAt ?? nowIso}), ${t.updatedAt ?? nowIso}),
        last_message_at = greatest(last_message_at, ${lastAny ?? null}::timestamptz),
        guest_name_enc = coalesce(guest_name_enc, ${t.guestName ? await this.crypto.seal(t.guestName) : null}),
        guest_language = coalesce(guest_language, ${t.guestLanguage ?? null}),
        booking_id = coalesce(booking_id, ${booking?.id ?? null}), guest_id = coalesce(guest_id, ${booking?.guest_id ?? null}),
        state = case when ${t.state === "closed"} and state = 'open' and ${newInbound} = 0 then 'closed' else state end
      where id = ${threadId}`);
    if (lastBody !== undefined && newInbound === 0 && created)
      await this.tx.execute(
        sql`update message_thread set updated_at = now() where id = ${threadId}`,
      );
    return { threadId, newInbound, created };
  }

  // ---- inbox reads (MSG-1, spec 09 §9.1) --------------------------------------------------

  private async rows(where: ReturnType<typeof sql>, nowIso: string): Promise<ThreadRow[]> {
    const rows = await rawRows<{
      id: string;
      property_id: string;
      property_title: string;
      timezone: string;
      provider: string;
      provider_thread_id: string;
      kind: "booking" | "inquiry";
      state: ThreadRow["state"];
      guest_name_enc: string | null;
      guest_language: string | null;
      unread_count: number;
      last_message_at: string | null;
      last_inbound_at: string | null;
      last_outbound_at: string | null;
      first_response_due_at: string | null;
      assignee_id: string | null;
      assignee_name: string | null;
      snoozed_until: string | null;
      tags: string[];
      automation_handover: boolean;
      booking_id: string | null;
      arrival_date: string | null;
      departure_date: string | null;
      booking_status: string | null;
      ops_state: string | null;
      preview_enc: string | null;
      preview_by: string | null;
      triage: StoredTriage | null;
      answer_needed: boolean;
      scheduled_reply_at: string | null;
      drafts: Array<{ userId: string; name: string; at: string }> | null;
    }>(
      this.tx,
      sql`select t.id, t.property_id, p.title as property_title, p.timezone, t.provider, t.provider_thread_id, t.kind, t.state,
            t.guest_name_enc, t.guest_language, t.unread_count, t.last_message_at::text, t.last_inbound_at::text, t.last_outbound_at::text,
            t.first_response_due_at::text, t.assignee_id, u.name as assignee_name, t.snoozed_until::text, t.tags, t.automation_handover,
            t.booking_id, b.arrival_date::text, b.departure_date::text, b.status as booking_status, b.ops_state,
            t.triage, t.answer_needed, last.body_enc as preview_enc, last.author_type as preview_by,
            (select min(m.scheduled_for)::text from message m where m.thread_id = t.id and m.delivery_state = 'scheduled') as scheduled_reply_at,
            (select jsonb_agg(jsonb_build_object('userId', d.user_id, 'name', du.name, 'at', d.updated_at) order by d.updated_at desc)
               from message_draft d join "user" du on du.id = d.user_id where d.thread_id = t.id) as drafts
          from message_thread t
          join property p on p.id = t.property_id
          left join "user" u on u.id = t.assignee_id
          left join booking b on b.id = t.booking_id
          left join lateral (select m.body_enc, m.author_type from message m where m.thread_id = t.id and m.kind = 'guest_message'
            and m.delivery_state not in ('scheduled', 'held') order by m.sent_at desc, m.created_at desc limit 1) last on true
          where ${where}
          order by coalesce(t.last_inbound_at, t.last_message_at, t.created_at) desc
          limit 500`,
    );
    const out: ThreadRow[] = [];
    for (const r of rows) {
      const base = {
        id: r.id,
        propertyId: r.property_id,
        propertyTitle: r.property_title,
        timezone: r.timezone,
        provider: r.provider,
        providerThreadId: r.provider_thread_id,
        kind: r.kind,
        state: r.state,
        guestName: r.guest_name_enc ? await this.crypto.open(r.guest_name_enc) : "Guest",
        guestLanguage: r.guest_language,
        preview: r.preview_enc ? preview(await this.crypto.open(r.preview_enc)) : "",
        unreadCount: r.unread_count,
        lastMessageAt: r.last_message_at,
        lastInboundAt: r.last_inbound_at,
        lastOutboundAt: r.last_outbound_at,
        firstResponseDueAt: r.first_response_due_at,
        assigneeId: r.assignee_id,
        assigneeName: r.assignee_name,
        snoozedUntil: r.snoozed_until,
        tags: r.tags,
        automationHandover: r.automation_handover,
        bookingId: r.booking_id,
        arrivalDate: r.arrival_date,
        departureDate: r.departure_date,
        bookingStatus: r.booking_status,
        opsState: r.ops_state,
        triage: r.triage,
        answerNeeded: r.answer_needed,
        previewBy: r.preview_by as ThreadRow["previewBy"],
        scheduledReplyAt: r.scheduled_reply_at,
        drafts: r.drafts ?? [],
      };
      out.push({ ...base, sla: slaState(toThread(base), nowIso) });
    }
    return out;
  }

  async list(f: {
    view: InboxView;
    userId: string;
    nowIso: string;
    today: string;
    propertyId?: string | null;
    provider?: string | null;
    search?: string | null;
  }): Promise<ThreadRow[]> {
    const conds = [sql`true`];
    if (f.propertyId) conds.push(sql`t.property_id = ${f.propertyId}`);
    if (f.provider) conds.push(sql`t.provider = ${f.provider}`);
    if (f.view !== "closed" && f.view !== "all" && f.view !== "snoozed")
      conds.push(sql`t.state = 'open'`);
    const rows = await this.rows(sql.join(conds, sql` and `), f.nowIso);
    const tomorrow = new Date(Date.parse(`${f.today}T00:00:00Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10);
    const q = f.search?.trim().toLowerCase();
    return rows.filter((r) => {
      if (
        !matchesView(toThread(r), f.view, {
          nowIso: f.nowIso,
          userId: f.userId,
          arrivalWindow: { from: f.today, to: tomorrow },
          arrivalDate: r.arrivalDate,
          inHouse: r.opsState === "in_house",
        })
      )
        return false;
      if (!q) return true;
      return (
        r.guestName.toLowerCase().includes(q) ||
        r.preview.toLowerCase().includes(q) ||
        r.propertyTitle.toLowerCase().includes(q) ||
        r.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }

  /** MSG-2: the nav badge and the filter counts. */
  async counts(
    userId: string,
    nowIso: string,
  ): Promise<{
    open: number;
    unread: number;
    needsReply: number;
    breaching: number;
    assignedToMe: number;
  }> {
    const rows = await this.rows(sql`t.state = 'open'`, nowIso);
    const ctx = { nowIso, userId };
    return {
      open: rows.length,
      unread: rows.reduce((a, r) => a + r.unreadCount, 0),
      needsReply: rows.filter((r) => matchesView(toThread(r), "needs_reply", ctx)).length,
      breaching: rows.filter((r) => matchesView(toThread(r), "breaching_sla", ctx)).length,
      assignedToMe: rows.filter((r) => matchesView(toThread(r), "assigned_to_me", ctx)).length,
    };
  }

  async detail(threadId: string, nowIso: string): Promise<ThreadDetail | null> {
    const [row] = await this.rows(sql`t.id = ${threadId}`, nowIso);
    if (!row) return null;
    const ms = await rawRows<{
      id: string;
      kind: MessageRow["kind"];
      direction: MessageRow["direction"];
      author_type: MessageRow["authorType"];
      author_id: string | null;
      author_name: string | null;
      body_enc: string;
      delivery_state: string | null;
      delivery_error: string | null;
      provider_message_id: string | null;
      sent_at: string;
      automation_rule_name: string | null;
      automation_rule_version: number | null;
      template_id: string | null;
      scheduled_for: string | null;
      hold_if_reply: boolean;
      assist: MessageAssist | null;
      original_enc: string | null;
      translation_enc: string | null;
      translation_lang: string | null;
    }>(
      this.tx,
      sql`select m.id, m.kind, m.direction, m.author_type, m.author_id, u.name as author_name, m.body_enc, m.delivery_state, m.delivery_error,
            m.provider_message_id, m.sent_at::text, m.automation_rule_name, m.automation_rule_version, m.template_id,
            m.scheduled_for::text, m.hold_if_reply, m.assist, m.original_enc,
            m.translation_enc, m.translation_lang
          from message m left join "user" u on u.id = m.author_id where m.thread_id = ${threadId}
          order by coalesce(m.delivery_state, '') in ('scheduled', 'held') asc, m.sent_at asc, m.created_at asc`,
    );
    const atts = await rawRows<{
      id: string;
      message_id: string | null;
      filename: string;
      content_type: string;
      storage_ref: string;
    }>(
      this.tx,
      sql`select id, message_id, filename, content_type, storage_ref from attachment where thread_id = ${threadId}`,
    );
    const messages: MessageRow[] = [];
    for (const m of ms)
      messages.push({
        id: m.id,
        kind: m.kind,
        direction: m.direction,
        authorType: m.author_type,
        authorId: m.author_id,
        authorName: m.author_name,
        body: await this.crypto.open(m.body_enc),
        deliveryState: m.delivery_state,
        deliveryError: m.delivery_error,
        providerMessageId: m.provider_message_id,
        sentAt: m.sent_at,
        automationRuleName: m.automation_rule_name,
        automationRuleVersion: m.automation_rule_version,
        templateId: m.template_id,
        scheduledFor: m.scheduled_for,
        holdIfReply: m.hold_if_reply,
        assist: m.assist,
        original: m.original_enc ? await this.crypto.open(m.original_enc) : null,
        translation:
          m.translation_enc && m.translation_lang
            ? { language: m.translation_lang, text: await this.crypto.open(m.translation_enc) }
            : null,
        attachments: atts
          .filter((a) => a.message_id === m.id)
          .map((a) => ({
            id: a.id,
            filename: a.filename,
            contentType: a.content_type,
            storageRef: a.storage_ref,
          })),
      });
    let booking: ThreadDetail["booking"] = null;
    if (row.bookingId) {
      const [b] = await rawRows<{
        id: string;
        ota_reservation_code: string | null;
        arrival_date: string;
        departure_date: string;
        status: string;
        ops_state: string;
        currency: string;
        total_amount_minor: number;
        balance_minor: number | null;
        room_type: string | null;
        unit: string | null;
        previous_stays: number;
      }>(
        this.tx,
        sql`select b.id, b.ota_reservation_code, b.arrival_date::text, b.departure_date::text, b.status, b.ops_state, b.currency, b.total_amount_minor,
              (select coalesce(sum(fl.amount_minor), 0) - coalesce((select sum(p.amount_minor) from payment p join folio f2 on f2.id = p.folio_id where f2.booking_id = b.id), 0)
                 from folio_line fl join folio f on f.id = fl.folio_id where f.booking_id = b.id)::int as balance_minor,
              (select rt.title from booking_room br join room_type rt on rt.id = br.room_type_id where br.booking_id = b.id limit 1) as room_type,
              (select u.name from booking_room br join unit u on u.id = br.assigned_unit_id where br.booking_id = b.id limit 1) as unit,
              (select count(*)::int from booking b2 where b2.guest_id = b.guest_id and b2.id <> b.id and b2.status <> 'cancelled') as previous_stays
            from booking b where b.id = ${row.bookingId}`,
      );
      if (b)
        booking = {
          id: b.id,
          otaReservationCode: b.ota_reservation_code,
          arrivalDate: b.arrival_date,
          departureDate: b.departure_date,
          status: b.status,
          opsState: b.ops_state,
          currency: b.currency,
          totalMinor: Number(b.total_amount_minor),
          balanceMinor: Number(b.balance_minor ?? 0),
          roomType: b.room_type,
          unit: b.unit,
          previousStays: b.previous_stays,
        };
    }
    return { ...row, messages, booking };
  }

  async markRead(threadId: string): Promise<void> {
    await this.tx.execute(
      sql`update message_thread set unread_count = 0, updated_at = now() where id = ${threadId}`,
    );
  }

  // ---- composing (MSG-3..6) -----------------------------------------------------------------

  /** A note: no direction, no delivery state; the CHECK constraint refuses anything else. */
  async addNote(threadId: string, authorId: string, body: string, sentAt: string): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.message).values({
      id,
      orgId: this.orgId,
      threadId,
      kind: "note",
      direction: null,
      authorType: "staff",
      authorId,
      bodyEnc: await this.crypto.seal(body),
      deliveryState: null,
      sentAt,
    });
    return id;
  }

  /** Spec 10 §10.6: a message typed in the guest portal lands as an inbound message on the direct thread. */
  async addInboundGuestMessage(
    threadId: string,
    body: string,
    sentAt: string,
    sla?: { firstResponseMinutes: number; resolutionHours: number },
  ): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.message).values({
      id,
      orgId: this.orgId,
      threadId,
      kind: "guest_message",
      direction: "inbound",
      authorType: "guest",
      authorId: null,
      bodyEnc: await this.crypto.seal(body),
      providerMessageId: `portal:${id}`,
      deliveryState: "received",
      sentAt,
    });
    const due = firstResponseDue(sentAt, sla);
    await this.tx.execute(sql`
      update message_thread set unread_count = unread_count + 1, last_inbound_at = ${sentAt},
        last_message_at = greatest(coalesce(last_message_at, ${sentAt}), ${sentAt}),
        first_response_due_at = case when last_outbound_at is null or last_outbound_at < ${sentAt} then ${due} else first_response_due_at end,
        first_response_at = case when last_outbound_at is null or last_outbound_at < ${sentAt} then null else first_response_at end,
        state = case when state = 'closed' then 'open' else state end,
        snoozed_until = null, updated_at = now()
      where id = ${threadId}`);
    await this.readGuest(threadId);
    await askNews(this.tx, this.orgId);
    return id;
  }

  /**
   * Read everything the guest has written since our last answer (spec 09 §9.2a): what they ask for,
   * how urgent it is, whether it wants an answer at all. AUTO-3 follows from it: a guest who writes
   * back pauses the automatic messages, a guest who only says thank you does not. A reply waiting
   * for its time is held back when its sender asked for that.
   */
  private async readGuest(threadId: string): Promise<void> {
    const bodies = await this.unansweredBodies(threadId);
    const read = triage(bodies);
    const [was] = await rawRows<{ language: string | null }>(
      this.tx,
      sql`select triage ->> 'language' as language from message_thread where id = ${threadId}`,
    );
    await this.tx.execute(sql`
      update message_thread t set triage = ${JSON.stringify(storedTriage(read, was?.language))}::jsonb, answer_needed = ${read.answerNeeded},
        automation_handover = automation_handover or (${read.answerNeeded} and exists (
          select 1 from message m where m.thread_id = t.id and m.author_type = 'automation' and m.kind = 'guest_message'))
      where t.id = ${threadId}`);
    await this.tx.execute(sql`
      update message set delivery_state = 'held' where thread_id = ${threadId} and delivery_state = 'scheduled' and hold_if_reply`);
  }

  /** The guest's own words since the last answer, oldest first; the last twenty are plenty. */
  private async unansweredBodies(threadId: string): Promise<string[]> {
    const rows = await rawRows<{ body_enc: string }>(
      this.tx,
      sql`select x.body_enc from (
            select m.body_enc, m.sent_at, m.created_at from message m
            where m.thread_id = ${threadId} and m.kind = 'guest_message' and m.direction = 'inbound' and m.author_type = 'guest'
              and m.sent_at > coalesce((select max(o.sent_at) from message o where o.thread_id = ${threadId} and o.kind = 'guest_message' and o.direction = 'outbound'
                and o.delivery_state not in ('scheduled', 'held') and not ${NOTICE_O}), '-infinity'::timestamptz)
            order by m.sent_at desc, m.created_at desc limit 20) x
          order by x.sent_at asc, x.created_at asc`,
    );
    const out: string[] = [];
    for (const r of rows) out.push(await this.crypto.open(r.body_enc));
    return out;
  }

  /** Waiting threads read with an older word list, or never: the worker brings them up to date. */
  async refreshTriage(limit = 200): Promise<number> {
    const rows = await rawRows<{ id: string; language: string | null }>(
      this.tx,
      sql`select id, triage ->> 'language' as language from message_thread where org_id = ${this.orgId} and state = 'open' and last_inbound_at is not null
            and (last_outbound_at is null or last_outbound_at < last_inbound_at)
            and coalesce((triage->>'v')::int, 0) < ${TRIAGE_VERSION}
          order by last_inbound_at desc limit ${limit}`,
    );
    for (const r of rows) {
      const read = triage(await this.unansweredBodies(r.id));
      await this.tx.execute(sql`
        update message_thread set triage = ${JSON.stringify(storedTriage(read, r.language))}::jsonb, answer_needed = ${read.answerNeeded} where id = ${r.id}`);
    }
    return rows.length;
  }

  /** How this property answers by itself: the house answers it gave once, and automatic answers (§9.2a). */
  async inboxSettings(propertyId: string): Promise<InboxSettings> {
    const [r] = await rawRows<{
      house: Record<string, unknown> | null;
      auto: { on?: unknown; minutes?: unknown } | null;
    }>(
      this.tx,
      sql`select settings -> 'house_answers' as house, settings -> 'auto_answer' as auto from property where id = ${propertyId}`,
    );
    return readInboxSettings(r?.house, r?.auto);
  }

  /** The same for every property at once, with what an answer needs: a published guide (§9.2a). */
  async answerSettings(): Promise<PropertyAnswerSettings[]> {
    const rows = await rawRows<{
      id: string;
      title: string;
      kill: boolean | null;
      house: Record<string, unknown> | null;
      auto: { on?: unknown; minutes?: unknown } | null;
      guide: boolean;
    }>(
      this.tx,
      sql`select p.id, p.title, (p.settings ->> 'automation_kill_switch')::boolean as kill,
            p.settings -> 'house_answers' as house, p.settings -> 'auto_answer' as auto,
            exists (select 1 from property_guide g where g.property_id = p.id and g.published) as guide
          from property p where p.org_id = ${this.orgId} and p.archived_at is null order by p.title, p.id`,
    );
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      killSwitch: r.kill === true,
      guide: r.guide,
      ...readInboxSettings(r.house, r.auto),
    }));
  }

  /** One property's answers and automatic answers, given to every other property of the organization. */
  async copyAnswerSettings(fromPropertyId: string): Promise<number> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update property p set settings = coalesce(p.settings, '{}'::jsonb) || jsonb_build_object(
              'house_answers', coalesce(f.settings -> 'house_answers', '{}'::jsonb),
              'auto_answer', coalesce(f.settings -> 'auto_answer', '{"on": false}'::jsonb)), updated_at = now()
          from property f
          where f.id = ${fromPropertyId} and f.org_id = ${this.orgId} and p.org_id = f.org_id and p.id <> f.id and p.archived_at is null
          returning p.id`,
    );
    return rows.length;
  }

  /** "Pets: no", once for every guest of the property; `null` forgets it. */
  async setHouseAnswer(
    propertyId: string,
    ask: HouseAsk,
    answer: "yes" | "no" | null,
  ): Promise<void> {
    await this.tx.execute(sql`
      update property set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{house_answers}',
        ${
          answer === null
            ? sql`coalesce(settings -> 'house_answers', '{}'::jsonb) - ${ask}::text`
            : sql`coalesce(settings -> 'house_answers', '{}'::jsonb) || jsonb_build_object(${ask}::text, ${answer}::text)`
        }, true), updated_at = now()
      where id = ${propertyId}`);
  }

  async setAutoAnswer(propertyId: string, v: { on: boolean; minutes: number }): Promise<void> {
    await this.tx.execute(sql`
      update property set settings = coalesce(settings, '{}'::jsonb)
        || jsonb_build_object('auto_answer', jsonb_build_object('on', ${v.on}::boolean, 'minutes', ${autoAnswerMinutes(v.minutes)}::int)), updated_at = now()
      where id = ${propertyId}`);
  }

  /**
   * Conversations an automatic answer may look at now: the property allows it, the guest has waited
   * the agreed minutes and not half a day, nobody is writing, nothing is scheduled, and it has not
   * already answered twice today. Whether the question is one it may answer comes after.
   */
  async threadsForAutoAnswer(nowIso: string): Promise<Array<{ id: string; propertyId: string }>> {
    return rawRows<{ id: string; propertyId: string }>(
      this.tx,
      sql`select t.id, t.property_id as "propertyId" from message_thread t join property p on p.id = t.property_id
        where t.org_id = ${this.orgId} and p.archived_at is null and t.state = 'open' and t.answer_needed
          and (p.settings -> 'auto_answer' ->> 'on')::boolean is true
          and coalesce((p.settings ->> 'automation_kill_switch')::boolean, false) = false
          and (t.last_outbound_at is null or t.last_outbound_at < t.last_inbound_at)
          and t.last_inbound_at <= ${nowIso}::timestamptz - make_interval(mins => least(120, greatest(1, coalesce((p.settings -> 'auto_answer' ->> 'minutes')::int, ${AUTO_ANSWER_MINUTES}))))
          and t.last_inbound_at > ${nowIso}::timestamptz - interval '12 hours'
          and not exists (select 1 from message_draft d where d.thread_id = t.id and d.updated_at > ${nowIso}::timestamptz - interval '15 minutes')
          and not exists (select 1 from message m where m.thread_id = t.id and m.delivery_state in ('scheduled', 'held'))
          and (select count(*) from message m where m.thread_id = t.id and (m.assist ->> 'automatic')::boolean is true
                and m.sent_at > ${nowIso}::timestamptz - interval '24 hours') < 2
        order by t.last_inbound_at limit 100`,
    );
  }

  /** A person knows better than the word list, in both directions. */
  async setAnswerNeeded(threadId: string, needed: boolean): Promise<void> {
    await this.tx.execute(
      sql`update message_thread set answer_needed = ${needed}, updated_at = now() where id = ${threadId}`,
    );
  }

  // ---- drafts and presence (spec 09 §9.4) -----------------------------------------------------

  /** Keep what someone has typed; an empty text forgets it. */
  async saveDraft(threadId: string, userId: string, body: string): Promise<void> {
    if (body.trim() === "") {
      await this.tx.execute(
        sql`delete from message_draft where thread_id = ${threadId} and user_id = ${userId}`,
      );
      return;
    }
    const sealed = await this.crypto.seal(body);
    await this.tx
      .insert(s.messageDraft)
      .values({ threadId, userId, orgId: this.orgId, bodyEnc: sealed })
      .onConflictDoUpdate({
        target: [s.messageDraft.threadId, s.messageDraft.userId],
        set: { bodyEnc: sealed, updatedAt: sql`now()` },
      });
  }

  /** A guest's message as a model translated it, for everybody who reads the conversation. */
  async saveTranslation(
    threadId: string,
    messageId: string,
    translation: { language: string; text: string },
  ): Promise<void> {
    await this.tx
      .update(s.message)
      .set({
        translationEnc: await this.crypto.seal(translation.text),
        translationLang: translation.language,
      })
      .where(
        and(
          eq(s.message.id, messageId),
          eq(s.message.threadId, threadId),
          eq(s.message.direction, "inbound"),
        ),
      );
  }

  async draftOf(threadId: string, userId: string): Promise<string | null> {
    const [r] = await rawRows<{ body_enc: string }>(
      this.tx,
      sql`select body_enc from message_draft where thread_id = ${threadId} and user_id = ${userId}`,
    );
    return r ? this.crypto.open(r.body_enc) : null;
  }

  /**
   * What changed since the inbox was drawn, cheap enough to ask every few seconds: a stamp that
   * moves with any conversation, and who else is typing in the open one (spec 09 §9.4).
   */
  async pulse(
    userId: string,
    threadId: string | null,
    nowIso: string,
  ): Promise<{ stamp: string; writing: string[] }> {
    const [r] = await rawRows<{ stamp: string | null; writing: string[] | null }>(
      this.tx,
      sql`select (select max(updated_at)::text from message_thread where org_id = ${this.orgId}) as stamp,
            (select json_agg(u.name order by d.updated_at desc) from message_draft d join "user" u on u.id = d.user_id
              where d.thread_id = ${threadId}::uuid and d.user_id <> ${userId} and d.updated_at > ${nowIso}::timestamptz - interval '2 minutes') as writing`,
    );
    return { stamp: r?.stamp ?? "", writing: r?.writing ?? [] };
  }

  // ---- replies that wait for their time (spec 09 §9.3) ------------------------------------------

  /** Replies whose time has come, over every thread of the organization: queued, with today's time. */
  async releaseScheduled(nowIso: string): Promise<number> {
    const rows = await rawRows<{ id: string; thread_id: string }>(
      this.tx,
      sql`update message set delivery_state = 'queued', sent_at = ${nowIso} where org_id = ${this.orgId} and delivery_state = 'scheduled' and scheduled_for <= ${nowIso} returning id, thread_id`,
    );
    for (const r of rows) await this.answered(r.thread_id, nowIso);
    return rows.length;
  }

  /** Send a waiting or held reply now, with the words it has or new ones. */
  async sendScheduledNow(messageId: string, nowIso: string): Promise<boolean> {
    const [r] = await rawRows<{ thread_id: string }>(
      this.tx,
      sql`update message set delivery_state = 'queued', sent_at = ${nowIso} where id = ${messageId} and delivery_state in ('scheduled', 'held') returning thread_id`,
    );
    if (!r) return false;
    await this.answered(r.thread_id, nowIso);
    return true;
  }

  /** Take a waiting or held reply back. Its words are returned, so the composer can keep them. */
  async withdrawScheduled(
    messageId: string,
  ): Promise<{ threadId: string; body: string; scheduledFor: string } | null> {
    const [r] = await rawRows<{ thread_id: string; body_enc: string; at: string }>(
      this.tx,
      sql`delete from message where id = ${messageId} and delivery_state in ('scheduled', 'held') returning thread_id, coalesce(original_enc, body_enc) as body_enc, scheduled_for::text as at`,
    );
    return r
      ? { threadId: r.thread_id, body: await this.crypto.open(r.body_enc), scheduledFor: r.at }
      : null;
  }

  /** The guest has an answer: the clock stops, and a person's answer ends the hand-over. */
  private async answered(threadId: string, at: string, byStaff = true): Promise<void> {
    await this.tx.execute(sql`
      update message_thread set last_outbound_at = ${at}, last_message_at = greatest(coalesce(last_message_at, ${at}), ${at}),
        first_response_at = case when first_response_at is null and last_inbound_at is not null then ${at} else first_response_at end,
        automation_handover = case when ${byStaff} then false else automation_handover end,
        updated_at = now()
      where id = ${threadId}`);
  }

  /**
   * An outbound guest message, queued for `message.deliver` or kept until `scheduledFor`. A reply
   * by a person, or an automatic one that answers the question, stops the clock; a rule's message
   * ("we got your message") does not, or the guest would drop out of the queue unanswered.
   */
  async queueGuestMessage(
    threadId: string,
    m: {
      authorType: "staff" | "automation";
      authorId: string | null;
      body: string;
      sentAt: string;
      templateId?: string | null;
      automation?: { ruleId: string; version: number; name: string };
      scheduledFor?: string | null;
      holdIfReply?: boolean;
      assist?: MessageAssist | null;
      /** What the sender typed, when `body` is its translation. */
      original?: string | null;
    },
  ): Promise<string> {
    const id = Id.next();
    const later = m.scheduledFor ? m.scheduledFor : null;
    await this.tx.insert(s.message).values({
      id,
      orgId: this.orgId,
      threadId,
      kind: "guest_message",
      direction: "outbound",
      authorType: m.authorType,
      authorId: m.authorId,
      bodyEnc: await this.crypto.seal(m.body),
      deliveryState: later ? "scheduled" : "queued",
      scheduledFor: later,
      holdIfReply: later !== null && (m.holdIfReply ?? true),
      assist: m.assist ?? null,
      originalEnc: m.original ? await this.crypto.seal(m.original) : null,
      templateId: m.templateId ?? null,
      automationRuleId: m.automation?.ruleId ?? null,
      automationRuleVersion: m.automation?.version ?? null,
      automationRuleName: m.automation?.name ?? null,
      sentAt: m.sentAt,
    });
    if (later) return id;
    if (m.authorType === "staff" || m.assist?.automatic)
      await this.answered(threadId, m.sentAt, m.authorType === "staff");
    else
      await this.tx.execute(sql`
        update message_thread set last_message_at = greatest(coalesce(last_message_at, ${m.sentAt}), ${m.sentAt}), updated_at = now()
        where id = ${threadId}`);
    return id;
  }

  /** Only guest messages can be here: the SQL says so and `assertSendable` says so again in the job. */
  async queuedOutbound(limit = 100): Promise<QueuedOutbound[]> {
    const rows = await rawRows<{
      id: string;
      thread_id: string;
      provider_thread_id: string;
      provider: string;
      property_id: string;
      body_enc: string;
      attempts: number;
      booking_id: string | null;
      refs: string[] | null;
    }>(
      this.tx,
      sql`select m.id, m.thread_id, t.provider_thread_id, t.provider, t.property_id, m.body_enc, m.attempts, t.booking_id,
            (select array_agg(a.provider_ref) from attachment a where a.message_id = m.id and a.provider_ref is not null) as refs
          from message m join message_thread t on t.id = m.thread_id
          where m.kind = 'guest_message' and m.direction = 'outbound' and m.delivery_state = 'queued'
          order by m.sent_at asc limit ${limit}`,
    );
    const out: QueuedOutbound[] = [];
    for (const r of rows)
      out.push({
        id: r.id,
        threadId: r.thread_id,
        providerThreadId: r.provider_thread_id,
        provider: r.provider,
        propertyId: r.property_id,
        body: await this.crypto.open(r.body_enc),
        attempts: r.attempts,
        attachmentProviderRefs: r.refs ?? [],
        bookingId: r.booking_id,
      });
    return out;
  }

  async markDelivery(
    messageId: string,
    state: "queued" | "sent" | "failed",
    opts: { providerMessageId?: string; error?: string } = {},
  ): Promise<void> {
    await this.tx.execute(sql`
      update message set delivery_state = ${state}, attempts = attempts + 1,
        provider_message_id = coalesce(${opts.providerMessageId ?? null}, provider_message_id),
        delivery_error = ${opts.error ?? null}
      where id = ${messageId} and kind = 'guest_message'`);
  }

  async retry(messageId: string): Promise<void> {
    await this.tx.execute(
      sql`update message set delivery_state = 'queued', delivery_error = null where id = ${messageId} and kind = 'guest_message' and delivery_state = 'failed'`,
    );
  }

  async setState(
    threadId: string,
    state: "open" | "closed" | "no_reply_needed",
    reason: string | null,
  ): Promise<void> {
    await this.tx.execute(sql`
      update message_thread set state = ${state}, state_reason = ${reason},
        automation_handover = case when ${state !== "open"} then false else automation_handover end,
        first_response_at = case when ${state === "no_reply_needed"} and first_response_at is null then now() else first_response_at end,
        updated_at = now() where id = ${threadId}`);
  }

  async assign(threadId: string, userId: string | null): Promise<void> {
    await this.tx.execute(
      sql`update message_thread set assignee_id = ${userId}, updated_at = now() where id = ${threadId}`,
    );
  }

  async snooze(threadId: string, until: string | null): Promise<void> {
    await this.tx.execute(
      sql`update message_thread set snoozed_until = ${until}, updated_at = now() where id = ${threadId}`,
    );
  }

  async setTags(threadId: string, tags: string[]): Promise<void> {
    await this.tx.execute(
      sql`update message_thread set tags = ${JSON.stringify(tags)}::jsonb, updated_at = now() where id = ${threadId}`,
    );
  }

  async thread(threadId: string): Promise<{
    id: string;
    propertyId: string;
    providerThreadId: string;
    provider: string;
    state: string;
  } | null> {
    const [r] = await rawRows<{
      id: string;
      property_id: string;
      provider_thread_id: string;
      provider: string;
      state: string;
    }>(
      this.tx,
      sql`select id, property_id, provider_thread_id, provider, state from message_thread where id = ${threadId}`,
    );
    return r
      ? {
          id: r.id,
          propertyId: r.property_id,
          providerThreadId: r.provider_thread_id,
          provider: r.provider,
          state: r.state,
        }
      : null;
  }

  async addAttachment(a: {
    threadId: string;
    messageId: string | null;
    filename: string;
    contentType: string;
    sizeBytes: number;
    storageRef: string;
    providerRef: string | null;
  }): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.attachment).values({ id, orgId: this.orgId, ...a, scanState: "clean" });
    return id;
  }

  // ---- templates (spec 09 §9.3) --------------------------------------------------------------

  async listTemplates(): Promise<Array<MessageTemplate & { warnings: string[] }>> {
    const rows = await this.tx
      .select()
      .from(s.messageTemplate)
      .where(and(eq(s.messageTemplate.orgId, this.orgId), isNull(s.messageTemplate.archivedAt)))
      .orderBy(s.messageTemplate.category, s.messageTemplate.name, s.messageTemplate.locale);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      category: r.category,
      locale: r.locale,
      channelScope: r.channelScope ?? null,
      body: r.body,
      warnings: r.warnings,
    }));
  }

  async template(id: string): Promise<MessageTemplate | null> {
    const [r] = await this.tx
      .select()
      .from(s.messageTemplate)
      .where(and(eq(s.messageTemplate.id, id), eq(s.messageTemplate.orgId, this.orgId)));
    return r
      ? {
          id: r.id,
          name: r.name,
          category: r.category,
          locale: r.locale,
          channelScope: r.channelScope ?? null,
          body: r.body,
        }
      : null;
  }

  async saveTemplate(t: {
    id?: string | null;
    name: string;
    category: string;
    locale: string;
    channelScope: string[] | null;
    body: string;
    warnings: string[];
    createdBy: string;
  }): Promise<string> {
    const id = t.id ?? Id.next();
    await this.tx
      .insert(s.messageTemplate)
      .values({
        id,
        orgId: this.orgId,
        name: t.name,
        category: t.category,
        locale: t.locale,
        channelScope: t.channelScope,
        body: t.body,
        warnings: t.warnings,
        createdBy: t.createdBy,
      })
      .onConflictDoUpdate({
        target: s.messageTemplate.id,
        set: {
          name: t.name,
          category: t.category,
          locale: t.locale,
          channelScope: t.channelScope,
          body: t.body,
          warnings: t.warnings,
          updatedAt: sql`now()`,
          archivedAt: null,
        },
      });
    return id;
  }

  async archiveTemplate(id: string): Promise<void> {
    await this.tx.execute(
      sql`update message_template set archived_at = now() where id = ${id} and org_id = ${this.orgId}`,
    );
  }

  // ---- automation (spec 09 §9.5) -------------------------------------------------------------

  async listRules(): Promise<RuleRow[]> {
    const rows = await rawRows<{
      id: string;
      name: string;
      version: number;
      trigger: AutomationTrigger;
      offset_days: number | null;
      at_local_time: string | null;
      conditions: AutomationRule["conditions"];
      template_id: string;
      template_name: string;
      quiet_from: string | null;
      quiet_to: string | null;
      enabled: boolean;
      created_at: string;
      updated_at: string;
    }>(
      this.tx,
      sql`select r.id, r.name, r.version, r.trigger, r.offset_days, r.at_local_time, r.conditions, r.template_id, t.name as template_name,
            r.quiet_from, r.quiet_to, r.enabled, r.created_at::text, r.updated_at::text
          from automation_rule r join message_template t on t.id = r.template_id where r.org_id = ${this.orgId} order by r.created_at`,
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      version: r.version,
      trigger: r.trigger,
      ...(r.offset_days !== null ? { offsetDays: r.offset_days } : {}),
      ...(r.at_local_time ? { atLocalTime: r.at_local_time } : {}),
      conditions: r.conditions ?? {},
      templateId: r.template_id,
      templateName: r.template_name,
      ...(r.quiet_from && r.quiet_to ? { quietHours: { from: r.quiet_from, to: r.quiet_to } } : {}),
      enabled: r.enabled,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async saveRule(r: {
    id?: string | null;
    name: string;
    trigger: AutomationTrigger;
    offsetDays: number | null;
    atLocalTime: string | null;
    conditions: Record<string, unknown>;
    templateId: string;
    quietFrom: string | null;
    quietTo: string | null;
    createdBy: string;
  }): Promise<string> {
    const id = r.id ?? Id.next();
    await this.tx
      .insert(s.automationRule)
      .values({
        id,
        orgId: this.orgId,
        name: r.name,
        trigger: r.trigger,
        offsetDays: r.offsetDays,
        atLocalTime: r.atLocalTime,
        conditions: r.conditions,
        templateId: r.templateId,
        quietFrom: r.quietFrom,
        quietTo: r.quietTo,
        createdBy: r.createdBy,
      })
      .onConflictDoUpdate({
        target: s.automationRule.id,
        set: {
          name: r.name,
          trigger: r.trigger,
          offsetDays: r.offsetDays,
          atLocalTime: r.atLocalTime,
          conditions: r.conditions,
          templateId: r.templateId,
          quietFrom: r.quietFrom,
          quietTo: r.quietTo,
          version: sql`${s.automationRule.version} + 1`,
          updatedAt: sql`now()`,
        },
      });
    return id;
  }

  async setRuleEnabled(id: string, enabled: boolean): Promise<void> {
    await this.tx.execute(
      sql`update automation_rule set enabled = ${enabled}, updated_at = now() where id = ${id} and org_id = ${this.orgId}`,
    );
  }

  /** AUTO-6: the per-property kill switch lives in property settings. */
  async killSwitch(propertyId: string): Promise<boolean> {
    const [r] = await rawRows<{ on: boolean | null }>(
      this.tx,
      sql`select (settings->>'automation_kill_switch')::boolean as "on" from property where id = ${propertyId}`,
    );
    return r?.on === true;
  }

  async setKillSwitch(propertyId: string, on: boolean): Promise<void> {
    await this.tx.execute(
      sql`update property set settings = settings || jsonb_build_object('automation_kill_switch', ${on}::boolean), updated_at = now() where id = ${propertyId}`,
    );
  }

  /** Bookings an automation could address: not too far past, within the planning window ahead. */
  async bookingsForAutomation(
    today: string,
    pastDays: number,
    futureDays: number,
  ): Promise<AutomationBooking[]> {
    const rows = await rawRows<{
      id: string;
      channex_booking_id: string;
      property_id: string;
      property_title: string;
      timezone: string;
      ota_name: string | null;
      arrival_date: string;
      departure_date: string;
      status: "new" | "modified" | "cancelled";
      guest_id: string | null;
      created_at: string;
      updated_at: string;
      checked_in_at: string | null;
    }>(
      this.tx,
      sql`select b.id, b.channex_booking_id, b.property_id, p.title as property_title, p.timezone, b.ota_name, b.arrival_date::text, b.departure_date::text,
            b.status, b.guest_id,
            coalesce((select min(r.inserted_at) from booking_revision r where r.booking_id = b.id), b.created_at::text) as created_at,
            coalesce(b.last_revision_inserted_at, b.updated_at::text) as updated_at, ss.checked_in_at::text
          from booking b join property p on p.id = b.property_id
          left join stay_state ss on ss.booking_id = b.id
          where b.mapping_state = 'mapped' and p.archived_at is null
            and b.departure_date >= (${today}::date - ${pastDays}::int) and b.arrival_date <= (${today}::date + ${futureDays}::int)`,
    );
    return rows.map((r) => ({
      bookingId: r.id,
      channexBookingId: r.channex_booking_id,
      propertyId: r.property_id,
      propertyTitle: r.property_title,
      provider: providerCode(r.ota_name),
      arrivalDate: r.arrival_date,
      departureDate: r.departure_date,
      status: r.status,
      timezone: r.timezone,
      guestId: r.guest_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      checkedInAt: r.checked_in_at,
    }));
  }

  async threadForBooking(bookingId: string): Promise<{
    id: string;
    providerThreadId: string;
    automationHandover: boolean;
    state: string;
  } | null> {
    const [r] = await rawRows<{
      id: string;
      provider_thread_id: string;
      automation_handover: boolean;
      state: string;
    }>(
      this.tx,
      sql`select id, provider_thread_id, automation_handover, state from message_thread where booking_id = ${bookingId} order by created_at limit 1`,
    );
    return r
      ? {
          id: r.id,
          providerThreadId: r.provider_thread_id,
          automationHandover: r.automation_handover,
          state: r.state,
        }
      : null;
  }

  /** A thread addressed to the booking until the provider opens its own (adopted on the next sync). */
  async ensureThreadForBooking(b: AutomationBooking): Promise<string> {
    const existing = await this.threadForBooking(b.bookingId);
    if (existing) return existing.id;
    const id = Id.next();
    const [g] = b.guestId
      ? await rawRows<{ name_enc: string; surname_enc: string; language: string | null }>(
          this.tx,
          sql`select name_enc, surname_enc, language from guest where id = ${b.guestId}`,
        )
      : [];
    const name = g
      ? `${await this.crypto.open(g.name_enc)} ${await this.crypto.open(g.surname_enc)}`.trim()
      : null;
    await this.tx.insert(s.messageThread).values({
      id,
      orgId: this.orgId,
      propertyId: b.propertyId,
      providerThreadId: `booking:${b.channexBookingId}`,
      provider: b.provider,
      bookingId: b.bookingId,
      guestId: b.guestId,
      kind: "booking",
      state: "open",
      guestNameEnc: name ? await this.crypto.seal(name) : null,
      guestLanguage: g?.language ?? null,
    });
    return id;
  }

  /** AUTO-2 inputs: automated messages already sent (or queued) on the thread today and in total. */
  async automationCounts(
    threadId: string,
    localDate: string,
    timezone: string,
  ): Promise<{ today: number; stay: number }> {
    const [r] = await rawRows<{ today: number; stay: number }>(
      this.tx,
      sql`select count(*) filter (where (sent_at at time zone ${timezone})::date = ${localDate}::date)::int as today, count(*)::int as stay
          from message where thread_id = ${threadId} and author_type = 'automation' and kind = 'guest_message' and delivery_state <> 'failed'
            and automation_rule_id is not null`,
    );
    return { today: r?.today ?? 0, stay: r?.stay ?? 0 };
  }

  async accessCredentialFor(bookingId: string): Promise<{
    id: string;
    validFrom: string;
    validTo: string;
    masked: string;
    valueEnc: string;
  } | null> {
    const [r] = await rawRows<{
      id: string;
      valid_from: string;
      valid_to: string;
      value_masked: string;
      value_enc: string;
    }>(
      this.tx,
      sql`select id, valid_from::text, valid_to::text, value_masked, value_enc from access_credential
          where booking_id = ${bookingId} and revoked_at is null order by issued_at desc limit 1`,
    );
    return r
      ? {
          id: r.id,
          validFrom: r.valid_from,
          validTo: r.valid_to,
          masked: r.value_masked,
          valueEnc: r.value_enc,
        }
      : null;
  }

  /** The access-window automation delivered the code (spec 08 §8.4 delivery state). */
  async markCredentialDelivered(credentialId: string): Promise<void> {
    await this.tx.execute(
      sql`update access_credential set delivery_state = 'delivered' where id = ${credentialId}`,
    );
  }

  /** Open threads whose latest message is an unanswered guest message newer than `since`: inquiry and out-of-hours acknowledgements. */
  async threadsNeedingAcknowledgement(since: string): Promise<
    Array<{
      id: string;
      propertyId: string;
      propertyTitle: string;
      timezone: string;
      provider: string;
      kind: "booking" | "inquiry";
      bookingId: string | null;
      guestName: string;
      guestLanguage: string | null;
      lastInboundAt: string;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      property_id: string;
      property_title: string;
      timezone: string;
      provider: string;
      kind: "booking" | "inquiry";
      booking_id: string | null;
      guest_name_enc: string | null;
      guest_language: string | null;
      last_inbound_at: string;
    }>(
      this.tx,
      sql`select t.id, t.property_id, p.title as property_title, p.timezone, t.provider, t.kind, t.booking_id, t.guest_name_enc, t.guest_language, t.last_inbound_at::text
          from message_thread t join property p on p.id = t.property_id
          where t.state = 'open' and t.answer_needed and t.last_inbound_at >= ${since} and (t.last_outbound_at is null or t.last_outbound_at < t.last_inbound_at)`,
    );
    const out = [];
    for (const r of rows)
      out.push({
        id: r.id,
        propertyId: r.property_id,
        propertyTitle: r.property_title,
        timezone: r.timezone,
        provider: r.provider,
        kind: r.kind,
        bookingId: r.booking_id,
        guestName: r.guest_name_enc ? await this.crypto.open(r.guest_name_enc) : "Guest",
        guestLanguage: r.guest_language,
        lastInboundAt: r.last_inbound_at,
      });
    return out;
  }

  async hasRun(dedupeKey: string): Promise<boolean> {
    const [r] = await rawRows<{ n: number }>(
      this.tx,
      sql`select count(*)::int as n from automation_run where org_id = ${this.orgId} and dedupe_key = ${dedupeKey}`,
    );
    return (r?.n ?? 0) > 0;
  }

  /** The idempotency record (AUTO-4): false when this (rule, booking, anchor) already ran. */
  async recordRun(run: {
    ruleId: string;
    ruleVersion: number;
    propertyId: string;
    bookingId: string | null;
    threadId: string | null;
    dedupeKey: string;
    state: "sent" | "skipped" | "failed";
    reason: string | null;
    scheduledFor: string | null;
    messageId: string | null;
  }): Promise<boolean> {
    const rows = await this.tx
      .insert(s.automationRun)
      .values({ id: Id.next(), orgId: this.orgId, ...run })
      .onConflictDoNothing({ target: [s.automationRun.orgId, s.automationRun.dedupeKey] })
      .returning({ id: s.automationRun.id });
    return rows.length === 1;
  }

  /**
   * The Automation board's numbers over a window: messages sent, failed and skipped by the
   * guards (quiet hours, limits, a guest reply), review requests sent (after-departure rules),
   * and reviews received, so a manager sees what the rules did, not only that they exist.
   */
  async automationStats(sinceIso: string): Promise<{
    sent: number;
    failed: number;
    skipped: number;
    reviewRequests: number;
    reviewsReceived: number;
  }> {
    const [r] = await rawRows<Record<string, number>>(
      this.tx,
      sql`select
        count(*) filter (where r.state = 'sent')::int as sent,
        count(*) filter (where r.state = 'failed')::int as failed,
        count(*) filter (where r.state = 'skipped')::int as skipped,
        count(*) filter (where r.state = 'sent' and ar.trigger = 'after_departure')::int as review_requests,
        (select count(*) from review where org_id = ${this.orgId} and received_at >= ${sinceIso}::timestamptz)::int as reviews_received
        from automation_run r
        left join automation_rule ar on ar.id = r.rule_id and ar.version = r.rule_version
        where r.org_id = ${this.orgId} and coalesce(r.executed_at, r.scheduled_for) >= ${sinceIso}::timestamptz`,
    );
    return {
      sent: Number(r?.sent ?? 0),
      failed: Number(r?.failed ?? 0),
      skipped: Number(r?.skipped ?? 0),
      reviewRequests: Number(r?.review_requests ?? 0),
      reviewsReceived: Number(r?.reviews_received ?? 0),
    };
  }

  async runs(limit = 50): Promise<
    Array<{
      id: string;
      ruleName: string;
      ruleVersion: number;
      propertyTitle: string;
      bookingId: string | null;
      state: string;
      reason: string | null;
      scheduledFor: string | null;
      executedAt: string;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      rule_name: string;
      rule_version: number;
      property_title: string;
      booking_id: string | null;
      state: string;
      reason: string | null;
      scheduled_for: string | null;
      executed_at: string;
    }>(
      this.tx,
      sql`select ar.id, r.name as rule_name, ar.rule_version, p.title as property_title, ar.booking_id, ar.state, ar.reason, ar.scheduled_for::text, ar.executed_at::text
          from automation_run ar join automation_rule r on r.id = ar.rule_id join property p on p.id = ar.property_id
          where ar.org_id = ${this.orgId} order by ar.executed_at desc limit ${limit}`,
    );
    return rows.map((r) => ({
      id: r.id,
      ruleName: r.rule_name,
      ruleVersion: r.rule_version,
      propertyTitle: r.property_title,
      bookingId: r.booking_id,
      state: r.state,
      reason: r.reason,
      scheduledFor: r.scheduled_for,
      executedAt: r.executed_at,
    }));
  }

  /** Everything a template can interpolate for a booking (spec 09 §9.3), PII opened here only. */
  async templateContext(bookingId: string): Promise<TemplateContext | null> {
    const [b] = await rawRows<{
      arrival_date: string;
      departure_date: string;
      timezone: string;
      currency: string;
      ota_reservation_code: string | null;
      channex_booking_id: string;
      property_id: string;
      name_enc: string | null;
      surname_enc: string | null;
      language: string | null;
      property_title: string;
      address: Record<string, string>;
      settings: Record<string, unknown>;
      host_contact: unknown;
      unit_name: string | null;
      unit_access: Record<string, string> | null;
      unit_attributes: Record<string, string> | null;
      code_enc: string | null;
      valid_from: string | null;
      valid_to: string | null;
      check_in: string;
      check_out: string;
    }>(
      this.tx,
      sql`select coalesce(b.agreed_checkin, (select check_in_time from policy where property_id = p.id order by id limit 1), ${HOUSE_TIMES.checkIn}) as check_in,
            coalesce(b.agreed_checkout, (select check_out_time from policy where property_id = p.id order by id limit 1), ${HOUSE_TIMES.checkOut}) as check_out,
            b.arrival_date::text, b.departure_date::text, p.timezone, b.currency, b.ota_reservation_code, b.channex_booking_id,
            p.id as property_id, g.name_enc, g.surname_enc, g.language, p.title as property_title, p.address, p.settings,
            (select o.settings -> 'guest_contact' from organization o where o.id = p.org_id) as host_contact,
            u.name as unit_name, u.access as unit_access, u.attributes as unit_attributes,
            ac.value_enc as code_enc, ac.valid_from::text, ac.valid_to::text
          from booking b join property p on p.id = b.property_id
          left join guest g on g.id = b.guest_id
          left join booking_room br on br.booking_id = b.id
          left join unit u on u.id = coalesce(br.assigned_unit_id, (select u2.id from unit u2 where u2.property_id = p.id and u2.is_system_managed limit 1))
          left join lateral (select value_enc, valid_from, valid_to from access_credential a where a.booking_id = b.id and a.revoked_at is null order by issued_at desc limit 1) ac on true
          where b.id = ${bookingId} limit 1`,
    );
    if (!b) return null;
    const nights = Math.round(
      (Date.parse(b.departure_date) - Date.parse(b.arrival_date)) / 86_400_000,
    );
    const price = (await new DrizzleTermsRepository(this.tx, this.orgId).stay(bookingId))!;
    const sum = {
      status: price.status,
      paymentCollect: price.paymentCollect,
      totalMinor: price.nightsMinor,
      roomChargesMinor: price.roomChargesMinor,
      otherChargesMinor: price.otherChargesMinor,
    };
    const balance = bookingBalance({ ...sum, paidMinor: price.receivedMinor });
    const money = (minor: number) => ({ minor, currency: b.currency });
    const access = b.unit_access ?? {};
    const attrs = b.unit_attributes ?? {};
    // the place's own number where one was set, else the one the host gives all guests
    const phone =
      typeof b.settings.contact_phone === "string"
        ? b.settings.contact_phone
        : parseHostContact(b.host_contact).phone;
    // The guest guide as `{{guide.*}}` (spec 10 §10.6b). Only a published guide feeds a
    // template: GUIDE-1 holds whether the words reach the guest through the portal or a
    // message. The guest's own language first, then the org's fallback.
    const guide = guestGuideVariables(
      (
        await rawRows<{ locale: string; sections: GuideSection[]; published: boolean }>(
          this.tx,
          sql`select locale, sections, published from property_guide where property_id = ${b.property_id}`,
        )
      ).map((g): PropertyGuide => ({
        propertyId: b.property_id,
        locale: g.locale,
        sections: normaliseSections(g.sections),
        published: g.published,
        updatedAt: null,
      })),
      b.language,
    );
    const ctx: TemplateContext = {
      timezone: b.timezone,
      guest: {
        first_name: b.name_enc ? await this.crypto.open(b.name_enc) : "Guest",
        ...(b.surname_enc ? { last_name: await this.crypto.open(b.surname_enc) } : {}),
        ...(b.language ? { language: b.language } : {}),
      },
      booking: {
        arrival: b.arrival_date,
        departure: b.departure_date,
        nights,
        // a channel that collects has the nights in its own total; the rest is on our bill
        total: money(owedMinor(sum) + (price.paymentCollect === "ota" ? price.nightsMinor : 0)),
        ...(balance.kind === "due" ? { balance: money(balance.dueMinor) } : {}),
        reference: b.ota_reservation_code ?? b.channex_booking_id,
      },
      unit: {
        ...(b.unit_name ? { name: b.unit_name } : {}),
        ...(attrs.wifi_name ? { wifi_name: attrs.wifi_name } : {}),
        ...(attrs.wifi_password ? { wifi_password: attrs.wifi_password } : {}),
        ...(access.instructions ? { access_instructions: access.instructions } : {}),
      },
      property: {
        name: b.property_title,
        address: b.address,
        // this guest's own hours when others were agreed, else the property's
        check_in_time: b.check_in.slice(0, 5),
        check_out_time: b.check_out.slice(0, 5),
        ...(phone ? { contact_phone: phone } : {}),
      },
      access: {
        ...(b.code_enc ? { code: await this.crypto.open(b.code_enc) } : {}),
        ...(b.valid_from ? { valid_from: b.valid_from } : {}),
        ...(b.valid_to ? { valid_to: b.valid_to } : {}),
      },
      ...(Object.keys(guide).length > 0 ? { guide } : {}),
    };
    return ctx;
  }

  /** The next upcoming mapped booking: the preview target for AUTO-5. */
  async nextUpcomingBooking(today: string): Promise<{ id: string; propertyId: string } | null> {
    const [r] = await rawRows<{ id: string; property_id: string }>(
      this.tx,
      sql`select id, property_id from booking where status <> 'cancelled' and mapping_state = 'mapped' and arrival_date >= ${today} order by arrival_date asc limit 1`,
    );
    return r ? { id: r.id, propertyId: r.property_id } : null;
  }

  // ---- reviews (spec 09 §9.7) ----------------------------------------------------------------

  async upsertReview(
    propertyId: string,
    r: {
      id: string;
      bookingId?: string;
      otaReservationCode?: string;
      rating: number;
      text: string;
      ota: string;
      insertedAt: string;
      receivedAt?: string;
      guestName?: string;
      canRespond?: boolean;
      replyExpiresAt?: string;
      hidden?: boolean;
      response?: string;
      replyState?: "scheduled" | "sent" | "failed";
      replyError?: string;
    },
    nowIso: string,
    responseSlaHours = 48,
  ): Promise<boolean> {
    // the stay: by the provider's booking id, else by the OTA's own reservation code
    const [booking] = r.bookingId
      ? await rawRows<{ id: string }>(
          this.tx,
          sql`select id from booking where property_id = ${propertyId} and channex_booking_id = ${r.bookingId}`,
        )
      : r.otaReservationCode
        ? await rawRows<{ id: string }>(
            this.tx,
            sql`select id from booking where property_id = ${propertyId} and ota_reservation_code = ${r.otaReservationCode} limit 1`,
          )
        : [];
    const receivedAt = r.receivedAt ?? r.insertedAt;
    const expired =
      r.replyExpiresAt !== undefined && Date.parse(r.replyExpiresAt) < Date.parse(nowIso);
    const canRespond = (r.canRespond ?? true) && !expired;
    const responseState = r.response
      ? "responded"
      : expired
        ? "expired"
        : canRespond
          ? "pending"
          : "not_supported";
    // respond by our SLA, or by the OTA's window when that closes sooner
    const sla = new Date(Date.parse(receivedAt) + responseSlaHours * 3_600_000).toISOString();
    const responseDueAt =
      responseState !== "pending"
        ? null
        : r.replyExpiresAt !== undefined && r.replyExpiresAt < sla
          ? r.replyExpiresAt
          : sla;
    const rows = await this.tx
      .insert(s.review)
      .values({
        id: Id.next(),
        orgId: this.orgId,
        propertyId,
        providerReviewId: r.id,
        bookingId: booking?.id ?? null,
        otaReservationCode: r.otaReservationCode ?? null,
        ota: providerCode(r.ota),
        rating: Math.max(0, Math.min(10, Math.round(r.rating))),
        body: r.text,
        guestNameEnc: r.guestName ? await this.crypto.seal(r.guestName) : null,
        insertedAt: r.insertedAt,
        receivedAt,
        canRespond,
        replyExpiresAt: r.replyExpiresAt ?? null,
        hidden: r.hidden ?? false,
        responseState,
        responseDueAt,
      })
      .onConflictDoUpdate({
        target: [s.review.propertyId, s.review.providerReviewId],
        // what the OTA can change after the fact (`updated_review`): the window closing, the
        // review being revealed with its text and score, a reply posted elsewhere, the stay
        // turning up later, our reply refused
        set: {
          body: r.text,
          rating: Math.max(0, Math.min(10, Math.round(r.rating))),
          canRespond,
          replyExpiresAt: r.replyExpiresAt ?? null,
          hidden: r.hidden ?? false,
          bookingId: sql`coalesce(${s.review.bookingId}, ${booking?.id ?? null}::uuid)`,
          responseState: sql`case when ${r.replyState === "failed"} then 'failed' when ${s.review.responseState} = 'pending' and ${responseState} <> 'pending' then ${responseState} else ${s.review.responseState} end`,
          responseDueAt: sql`case when ${s.review.responseState} = 'pending' and ${responseState} <> 'pending' then null else ${s.review.responseDueAt} end`,
        },
      })
      .returning({ id: s.review.id, created: sql<boolean>`(xmax = 0)` });
    // a reply the OTA refused after we sent it (docs: `reply_error`, `updated_review`): the
    // response we hold as sent is failed with the OTA's reason
    if (r.replyState === "failed" && rows[0])
      await this.tx.execute(sql`
        update review_response set delivery_state = 'failed', delivery_error = ${r.replyError ?? "refused by the channel"}
        where review_id = ${rows[0].id} and delivery_state = 'sent'`);
    if (rows[0]?.created) await askNews(this.tx, this.orgId);
    return rows[0]?.created === true;
  }

  async listReviews(f: {
    propertyId?: string | null;
    provider?: string | null;
    minRating?: number | null;
    maxRating?: number | null;
    responseState?: string | null;
  }): Promise<ReviewRow[]> {
    const conds = [sql`r.org_id = ${this.orgId}`];
    if (f.propertyId) conds.push(sql`r.property_id = ${f.propertyId}`);
    if (f.provider) conds.push(sql`r.ota = ${f.provider}`);
    if (f.minRating !== null && f.minRating !== undefined)
      conds.push(sql`r.rating >= ${f.minRating}`);
    if (f.maxRating !== null && f.maxRating !== undefined)
      conds.push(sql`r.rating <= ${f.maxRating}`);
    if (f.responseState) conds.push(sql`r.response_state = ${f.responseState}`);
    const rows = await rawRows<{
      id: string;
      property_id: string;
      property_title: string;
      ota: string;
      rating: number;
      body: string;
      guest_name_enc: string | null;
      inserted_at: string;
      received_at: string | null;
      can_respond: boolean;
      hidden: boolean;
      response_state: string;
      response_due_at: string | null;
      booking_id: string | null;
      resp_body: string | null;
      resp_state: string | null;
      resp_sent_at: string | null;
      guest_review: GuestReview | null;
      guest_review_state: string | null;
      guest_reviewed_at: string | null;
    }>(
      this.tx,
      sql`select r.id, r.property_id, p.title as property_title, r.ota, r.rating, r.body, r.guest_name_enc, r.inserted_at::text, r.received_at::text, r.can_respond, r.hidden,
            r.response_state, r.response_due_at::text, r.booking_id, rr.body as resp_body, rr.delivery_state as resp_state, rr.sent_at::text as resp_sent_at,
            r.guest_review, r.guest_review_state, r.guest_reviewed_at::text
          from review r join property p on p.id = r.property_id
          left join lateral (select body, delivery_state, sent_at from review_response x where x.review_id = r.id order by created_at desc limit 1) rr on true
          where ${sql.join(conds, sql` and `)} order by coalesce(r.received_at, r.inserted_at) desc limit 500`,
    );
    const out: ReviewRow[] = [];
    for (const r of rows)
      out.push({
        id: r.id,
        propertyId: r.property_id,
        propertyTitle: r.property_title,
        provider: r.ota,
        rating: r.rating,
        body: r.body,
        guestName: r.guest_name_enc ? await this.crypto.open(r.guest_name_enc) : "Guest",
        insertedAt: r.inserted_at,
        receivedAt: r.received_at ?? r.inserted_at,
        canRespond: r.can_respond,
        hidden: r.hidden,
        responseState: r.response_state,
        responseDueAt: r.response_due_at,
        response: r.resp_body
          ? { body: r.resp_body, deliveryState: r.resp_state ?? "queued", sentAt: r.resp_sent_at }
          : null,
        bookingId: r.booking_id,
        guestReview: r.guest_review
          ? {
              ...r.guest_review,
              deliveryState: r.guest_review_state ?? "queued",
              reviewedAt: r.guest_reviewed_at,
            }
          : null,
      });
    return out;
  }

  /** Airbnb: the host's review of the guest waits here for the worker (ADR-0007). */
  async queueGuestReview(reviewId: string, review: GuestReview): Promise<boolean> {
    const rows = await this.tx
      .update(s.review)
      .set({ guestReview: review, guestReviewState: "queued" })
      .where(
        and(
          eq(s.review.orgId, this.orgId),
          eq(s.review.id, reviewId),
          sql`${s.review.guestReviewState} is distinct from 'sent'`,
        ),
      )
      .returning({ id: s.review.id });
    return rows.length === 1;
  }

  async queuedGuestReviews(): Promise<
    Array<{ id: string; providerReviewId: string; review: GuestReview }>
  > {
    const rows = await rawRows<{
      id: string;
      provider_review_id: string;
      guest_review: GuestReview;
    }>(
      this.tx,
      sql`select id, provider_review_id, guest_review from review where org_id = ${this.orgId} and guest_review_state = 'queued' order by inserted_at`,
    );
    return rows.map((r) => ({
      id: r.id,
      providerReviewId: r.provider_review_id,
      review: r.guest_review,
    }));
  }

  async markGuestReview(
    id: string,
    state: "queued" | "sent" | "failed",
    nowIso: string,
  ): Promise<void> {
    await this.tx
      .update(s.review)
      .set({
        guestReviewState: state,
        ...(state === "sent" ? { guestReviewedAt: nowIso, hidden: false } : {}),
      })
      .where(and(eq(s.review.orgId, this.orgId), eq(s.review.id, id)));
  }

  async queueReviewResponse(reviewId: string, body: string, authorId: string): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.reviewResponse).values({
      id,
      orgId: this.orgId,
      reviewId,
      body,
      authorId,
    });
    await this.tx.execute(
      sql`update review set response_state = 'queued' where id = ${reviewId} and org_id = ${this.orgId}`,
    );
    return id;
  }

  async queuedReviewResponses(): Promise<
    Array<{
      id: string;
      reviewId: string;
      providerReviewId: string;
      body: string;
      attempts: number;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      review_id: string;
      provider_review_id: string;
      body: string;
      attempts: number;
    }>(
      this.tx,
      sql`select rr.id, rr.review_id, r.provider_review_id, rr.body, rr.attempts from review_response rr join review r on r.id = rr.review_id
          where rr.delivery_state = 'queued' order by rr.created_at asc limit 100`,
    );
    return rows.map((r) => ({
      id: r.id,
      reviewId: r.review_id,
      providerReviewId: r.provider_review_id,
      body: r.body,
      attempts: r.attempts,
    }));
  }

  async markReviewResponse(
    id: string,
    state: "queued" | "sent" | "failed",
    error?: string,
  ): Promise<void> {
    await this.tx.execute(sql`
      update review_response set delivery_state = ${state}, attempts = attempts + 1, delivery_error = ${error ?? null},
        sent_at = case when ${state === "sent"} then now() else sent_at end where id = ${id}`);
    await this.tx.execute(sql`
      update review set response_state = ${state === "sent" ? "responded" : state === "failed" ? "failed" : "queued"}
      where id = (select review_id from review_response where id = ${id})`);
  }

  // ---- KPI (spec 09 §9.9) --------------------------------------------------------------------

  /**
   * Each time guests had to wait since a date, with the first answer they got: from somebody on the
   * team, in the channel's own app (nobody's name), or an automatic answer. A message a rule sent on
   * its own is no answer. Without `repliedAt` they still wait for one.
   */
  async firstResponsePairs(sinceIso: string): Promise<
    Array<{
      propertyId: string;
      propertyTitle: string;
      provider: string;
      agentId: string | null;
      agentName: string | null;
      automatic: boolean;
      inboundAt: string;
      repliedAt: string | null;
    }>
  > {
    return rawRows(
      this.tx,
      // `answers` counts the answers from here to the end, so what a guest asked and the next
      // answer share a number, however many messages the guest wrote in between
      sql`with said as (
            select m.thread_id, m.sent_at, m.direction, m.author_type, m.author_id,
                   lag(m.direction) over (partition by m.thread_id order by m.sent_at, m.id) as before_it,
                   count(*) filter (where m.direction = 'outbound')
                     over (partition by m.thread_id order by m.sent_at desc, m.id desc) as answers
              from message m join message_thread t on t.id = m.thread_id
             where m.kind = 'guest_message' and t.last_message_at >= ${sinceIso}
               and ((m.direction = 'inbound' and m.author_type = 'guest')
                 or (m.direction = 'outbound' and m.delivery_state not in ('scheduled', 'held', 'failed') and not ${NOTICE})))
          select t.property_id as "propertyId", p.title as "propertyTitle", t.provider,
                 r.author_id as "agentId", u.name as "agentName", coalesce(r.author_type = 'automation', false) as automatic,
                 ${isoAt(sql`i.sent_at`)} as "inboundAt", ${isoAt(sql`r.sent_at`)} as "repliedAt"
            from said i
            join message_thread t on t.id = i.thread_id
            join property p on p.id = t.property_id
            left join said r on r.thread_id = i.thread_id and r.answers = i.answers and r.direction = 'outbound' and r.sent_at >= i.sent_at
            left join "user" u on u.id = r.author_id
           where i.direction = 'inbound' and i.before_it is distinct from 'inbound' and i.sent_at >= ${sinceIso}
             and (r.sent_at is not null or (t.state = 'open' and t.answer_needed))`,
    );
  }

  /** Threads in an inbox listing that belong to properties the actor may see. */
  async propertyIds(): Promise<Array<{ id: string; title: string }>> {
    const rows = await this.tx
      .select({ id: s.property.id, title: s.property.title })
      .from(s.property)
      .where(and(eq(s.property.orgId, this.orgId), isNull(s.property.archivedAt)))
      .orderBy(s.property.title);
    return rows;
  }

  // ---- booking requests (spec 09 §9.12) --------------------------------------------------------

  /** The newest event we mirrored for a property; the sync reads from there minus slack. */
  async requestCursor(propertyId: string): Promise<string | undefined> {
    const [row] = await rawRows<{ at: string | null }>(
      this.tx,
      sql`select max(provider_inserted_at)::text as at from booking_request where property_id = ${propertyId}`,
    );
    return row?.at ?? undefined;
  }

  /**
   * Mirror one live feed event. A decision made on the OTA (or the window closing) lands as a
   * state change on the open row; our own decision is never overwritten. Returns true when new.
   */
  async upsertRequest(propertyId: string, e: LiveFeedEvent, nowIso: string): Promise<boolean> {
    const [thread] = e.threadId
      ? await rawRows<{ id: string; booking_id: string | null }>(
          this.tx,
          sql`select id, booking_id from message_thread where property_id = ${propertyId} and provider_thread_id = ${e.threadId}`,
        )
      : [];
    const [booking] = e.bookingId
      ? await rawRows<{ id: string }>(
          this.tx,
          sql`select id from booking where property_id = ${propertyId} and channex_booking_id = ${e.bookingId}`,
        )
      : [];
    const respondBy = requestDeadline(e);
    const remoteState = e.resolved ? requestOutcome(e.resolution ?? e.status) : "open";
    const undecided = sql`${s.bookingRequest.state} in ('open', 'expired')`;
    const rows = await this.tx
      .insert(s.bookingRequest)
      .values({
        id: Id.next(),
        orgId: this.orgId,
        propertyId,
        providerEventId: e.id,
        kind: e.kind,
        provider: "airbnb",
        threadId: thread?.id ?? null,
        bookingId: booking?.id ?? thread?.booking_id ?? null,
        state: remoteState,
        details: e.details,
        resolution: e.resolved ? { remote: e.resolution ?? e.status ?? null } : null,
        resolvedAt: e.resolved ? nowIso : null,
        respondBy,
        providerInsertedAt: e.insertedAt,
      })
      .onConflictDoUpdate({
        target: [s.bookingRequest.propertyId, s.bookingRequest.providerEventId],
        set: {
          details: e.details,
          respondBy,
          threadId: sql`coalesce(${s.bookingRequest.threadId}, ${thread?.id ?? null})`,
          bookingId: sql`coalesce(${s.bookingRequest.bookingId}, ${booking?.id ?? thread?.booking_id ?? null})`,
          // a decision on Airbnb closes an open row, also one whose time was over here; a row we
          // decided keeps our record
          state: sql`case when ${undecided} and ${e.resolved} then ${remoteState} else ${s.bookingRequest.state} end`,
          resolution: sql`case when ${undecided} and ${e.resolved} then ${JSON.stringify({ remote: e.resolution ?? e.status ?? null })}::jsonb else ${s.bookingRequest.resolution} end`,
          resolvedAt: sql`case when ${undecided} and ${e.resolved} then ${nowIso}::timestamptz else ${s.bookingRequest.resolvedAt} end`,
          // an answer on its way keeps its own moment: by it, one that never arrived is found
          updatedAt: sql`case when ${undecided} then ${nowIso}::timestamptz else ${s.bookingRequest.updatedAt} end`,
        },
      })
      .returning({ inserted: sql<boolean>`(xmax = 0)` });
    if (rows[0]?.inserted) await askNews(this.tx, this.orgId);
    return rows[0]?.inserted ?? false;
  }

  /** Requests nobody answered in time: Airbnb does not always say so, and nothing can be done. */
  async lapseRequests(propertyId: string, beforeIso: string, nowIso: string): Promise<void> {
    await rawRows(
      this.tx,
      sql`update booking_request set state = 'expired', resolved_at = ${nowIso}, updated_at = ${nowIso}
        where property_id = ${propertyId} and state = 'open' and respond_by < ${beforeIso}`,
    );
  }

  /** Answers recorded here that have not reached Airbnb since then. */
  async undeliveredRequests(propertyId: string, beforeIso: string): Promise<string[]> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select id from booking_request where property_id = ${propertyId} and state = 'deciding' and updated_at < ${beforeIso}`,
    );
    return rows.map((r) => r.id);
  }

  /** Airbnb would not take the answer: the request waits for another one, with its reason. */
  async reopenRequest(id: string, a: { refused: string; nowIso: string }): Promise<void> {
    await rawRows(
      this.tx,
      sql`update booking_request set state = 'open', resolved_by = null, updated_at = ${a.nowIso},
          resolution = ${JSON.stringify({ refused: a.refused })}::jsonb
        where org_id = ${this.orgId} and id = ${id} and state in ('open', 'deciding')`,
    );
  }

  async listRequests(
    q: { state?: "open" | "all"; propertyId?: string } = {},
  ): Promise<BookingRequestRow[]> {
    const where = [sql`r.org_id = ${this.orgId}`];
    // a decision on its way to the OTA still belongs in the queue
    if ((q.state ?? "open") === "open") where.push(sql`r.state in ('open', 'deciding')`);
    if (q.propertyId) where.push(sql`r.property_id = ${q.propertyId}`);
    const rows = await rawRows<RequestRaw>(
      this.tx,
      // what waits first, the one that ends first on top; then the latest answered
      sql`${REQUEST_SELECT} where ${sql.join(where, sql` and `)}
        order by case r.state when 'open' then 0 when 'deciding' then 1 else 2 end,
                 case when r.state = 'open' then r.respond_by end asc nulls last,
                 r.resolved_at desc nulls last, r.provider_inserted_at desc limit 200`,
    );
    return Promise.all(rows.map((r) => this.requestRow(r)));
  }

  async request(id: string): Promise<BookingRequestRow | null> {
    const [r] = await rawRows<RequestRaw>(
      this.tx,
      sql`${REQUEST_SELECT} where r.org_id = ${this.orgId} and r.id = ${id}`,
    );
    return r ? this.requestRow(r) : null;
  }

  /** The request a conversation is about, so the thread shows the decision card. */
  async requestForThread(threadId: string): Promise<BookingRequestRow | null> {
    const [r] = await rawRows<RequestRaw>(
      this.tx,
      sql`${REQUEST_SELECT} where r.org_id = ${this.orgId} and r.thread_id = ${threadId}
        order by (r.state = 'open') desc, r.provider_inserted_at desc limit 1`,
    );
    return r ? this.requestRow(r) : null;
  }

  /** The console's decision, recorded before the worker carries it to the OTA (ADR-0007). */
  async markRequestDeciding(
    id: string,
    a: { resolution: Record<string, unknown>; byUserId: string | null; nowIso: string },
  ): Promise<boolean> {
    const rows = await this.tx
      .update(s.bookingRequest)
      .set({
        state: "deciding",
        resolution: a.resolution,
        resolvedBy: a.byUserId,
        updatedAt: a.nowIso,
      })
      .where(
        and(
          eq(s.bookingRequest.orgId, this.orgId),
          eq(s.bookingRequest.id, id),
          eq(s.bookingRequest.state, "open"),
        ),
      )
      .returning({ id: s.bookingRequest.id });
    return rows.length === 1;
  }

  async markRequestResolved(
    id: string,
    a: {
      state: string;
      resolution: Record<string, unknown>;
      byUserId: string | null;
      nowIso: string;
    },
  ): Promise<void> {
    await this.tx
      .update(s.bookingRequest)
      .set({
        state: a.state,
        resolution: a.resolution,
        resolvedAt: a.nowIso,
        resolvedBy: a.byUserId,
        updatedAt: a.nowIso,
      })
      .where(and(eq(s.bookingRequest.orgId, this.orgId), eq(s.bookingRequest.id, id)));
  }

  private async requestRow(r: RequestRaw): Promise<BookingRequestRow> {
    return {
      id: r.id,
      propertyId: r.property_id,
      propertyTitle: r.property_title,
      providerEventId: r.provider_event_id,
      kind: r.kind as BookingRequestRow["kind"],
      provider: r.provider,
      threadId: r.thread_id,
      bookingId: r.booking_id,
      state: r.state,
      details: r.details ?? {},
      resolution: r.resolution,
      resolvedAt: r.resolved_at,
      resolvedBy: r.resolved_by,
      respondBy: r.respond_by,
      providerInsertedAt: r.provider_inserted_at,
      guestName:
        r.details?.guestName ??
        (r.guest_name_enc ? await this.crypto.open(r.guest_name_enc) : null),
    };
  }

  async users(): Promise<Array<{ id: string; name: string }>> {
    return rawRows<{ id: string; name: string }>(
      this.tx,
      sql`select u.id, u.name from "user" u join org_membership om on om.user_id = u.id where om.org_id = ${this.orgId} order by u.name`,
    );
  }

  async messagesByIds(ids: string[]): Promise<Array<{ id: string; kind: string }>> {
    if (ids.length === 0) return [];
    return this.tx
      .select({ id: s.message.id, kind: s.message.kind })
      .from(s.message)
      .where(and(eq(s.message.orgId, this.orgId), inArray(s.message.id, ids)))
      .orderBy(desc(s.message.sentAt));
  }
}

function toThread(r: Omit<ThreadRow, "sla">): Thread {
  return {
    id: r.id,
    propertyId: r.propertyId,
    provider: r.provider,
    bookingId: r.bookingId,
    guestId: null,
    kind: r.kind,
    state: r.state,
    unreadCount: r.unreadCount,
    lastMessageAt: r.lastMessageAt,
    lastInboundAt: r.lastInboundAt,
    lastOutboundAt: r.lastOutboundAt,
    firstResponseDueAt: r.firstResponseDueAt,
    assigneeId: r.assigneeId,
    snoozedUntil: r.snoozedUntil,
    tags: r.tags,
    guestLanguage: r.guestLanguage,
    answerNeeded: r.answerNeeded,
    scheduledReplyAt: r.scheduledReplyAt,
  };
}
