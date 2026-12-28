import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  addressLine,
  answerBy,
  DomainError,
  firstResponseDue,
  guestGuideVariables,
  hasCheckInLink,
  Id,
  matchesView,
  Money,
  normaliseSections,
  providerCode,
  slaState,
  wayInVariables,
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
  type LiveFeedEvent,
  type PropertyGuide,
  type ThreadPage,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { DrizzleAutopilotRepository } from "./autopilot.js";
import { BOOKING_DUE } from "./booking-money.js";
import { listingPhone } from "./listing-words.js";
import { AGREED_TIME } from "./upsells.js";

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
  /** Who wrote the line of the preview; a rule writes "by itself". */
  previewFrom: "guest" | "team" | "automation";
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
  sla: SlaState;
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
  /** The home's clock: a deadline is read where it applies. */
  timezone: string;
  /** Whether a room is free for the whole stay; null when the request is closed or without dates. */
  free: boolean | null;
  /** The booking a change is asked for, as it stands now. */
  now: { arrival: string; departure: string; guests: number } | null;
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
  timezone: string;
  free: boolean | null;
  now: BookingRequestRow["now"];
}

function requestOutcome(word: string | undefined): string {
  const w = (word ?? "").toLowerCase();
  if (w.includes("preapprov") || w.includes("pre_approv")) return "preapproved";
  if (w.includes("special")) return "special_offer";
  if (w.includes("accept") || w.includes("approve")) return "accepted";
  if (w.includes("decline") || w.includes("deny") || w.includes("reject")) return "declined";
  if (w.includes("cancel") || w.includes("withdraw")) return "cancelled";
  if (w.includes("expire") || w.includes("timeout") || w.includes("not_possible")) return "expired";
  return "resolved_elsewhere";
}

const A_DAY = "^\\d{4}-\\d{2}-\\d{2}$";

const REQUEST_SELECT = sql`select r.id, r.property_id, p.title as property_title, r.provider_event_id, r.kind,
      r.provider, r.thread_id, r.booking_id, r.state, r.details, r.resolution,
      r.resolved_at::text as resolved_at, r.resolved_by, r.respond_by::text as respond_by,
      r.provider_inserted_at::text as provider_inserted_at, t.guest_name_enc, p.timezone,
      case when b.id is not null then json_build_object('arrival', b.arrival_date, 'departure', b.departure_date,
        'guests', (select coalesce(sum(coalesce((br.occupancy->>'adults')::int, 0) + coalesce((br.occupancy->>'children')::int, 0)), 0)
          from booking_room br where br.booking_id = b.id)) end as now,
      case when r.state in ('open', 'deciding') and r.details->>'checkIn' ~ ${A_DAY} and r.details->>'checkOut' ~ ${A_DAY} then exists (
        select 1 from room_type rt where rt.property_id = r.property_id and rt.archived_at is null
          -- the room that was asked for, where the channel names one that is mapped
          and rt.id = coalesce((select x.id from room_type x where x.property_id = r.property_id
            and x.channex_room_type_id = r.details->>'roomTypeId' limit 1), rt.id)
          and not exists (
            select 1 from generate_series((r.details->>'checkIn')::date, (r.details->>'checkOut')::date - 1, interval '1 day') n(at)
              left join availability_day a on a.room_type_id = rt.id and a.date = n.at::date
            where coalesce(a.available, 0) < 1
              -- the guest's own nights are taken by the booking that is to change
              and (b.id is null or n.at::date < b.arrival_date or n.at::date >= b.departure_date))) end as free
    from booking_request r
    join property p on p.id = r.property_id
    left join message_thread t on t.id = r.thread_id
    left join booking b on b.id = r.booking_id and r.kind = 'alteration_request'`;

export interface QueuedOutbound {
  id: string;
  threadId: string;
  providerThreadId: string;
  provider: string;
  propertyId: string;
  body: string;
  attempts: number;
  attachmentProviderRefs: string[];
  guestEmail: string | null;
  guestName: string;
  /** What our own mail needs around the words: the language, the place and the way back. */
  guestLanguage: string | null;
  bookingId: string | null;
  departureDate: string | null;
  propertyTitle: string;
  contactEmail: string | null;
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

const later = (a: string | undefined, b: string): string => (a !== undefined && a > b ? a : b);
const preview = (body: string): string => (body.length > 90 ? `${body.slice(0, 90)}…` : body);

/** An outbound message that leaves the guest waiting (AUTO-3c; `answers.ts` says the same). */
const NO_ANSWER = sql`(is_holding or automation_rule_id is not null)`;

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
      // an automation wrote first through `booking:<id>`; adopt the provider's thread id
      const [placeholder] = await rawRows<{ id: string; state: string }>(
        this.tx,
        sql`select id, state from message_thread where property_id = ${propertyId} and provider_thread_id = ${"booking:" + t.bookingId}`,
      );
      if (placeholder) {
        await this.tx.execute(
          sql`update message_thread set provider_thread_id = ${t.id} where id = ${placeholder.id}`,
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
    const stored = await rawRows<{ pid: string; no_answer: boolean }>(
      this.tx,
      sql`select provider_message_id as pid, ${NO_ANSWER} as no_answer from message where thread_id = ${threadId} and provider_message_id is not null`,
    );
    const known = new Set(stored.map((r) => r.pid));
    // "we have passed this on" comes back like any other message, and still answers nothing
    const noAnswer = new Set(stored.filter((r) => r.no_answer).map((r) => r.pid));
    let newInbound = 0;
    let lastInbound: string | undefined;
    let lastOutbound: string | undefined;
    let lastAny: string | undefined;
    for (const m of t.messages) {
      // every outbound message the provider shows us, stored already or not: a thread whose
      // reply we recorded before we tracked this still heals itself on the next poll
      const answered = lastOutbound;
      if (m.direction === "outbound" && !noAnswer.has(m.id))
        lastOutbound = later(lastOutbound, m.sentAt);
      if (known.has(m.id)) continue;
      if (m.direction === "outbound") {
        // one of ours, sent a moment ago and not marked yet? Sealing the same words twice gives
        // two different texts, so the candidates are opened and compared
        const unmarked = await rawRows<{ id: string; body_enc: string; no_answer: boolean }>(
          this.tx,
          sql`select id, body_enc, ${NO_ANSWER} as no_answer from message where thread_id = ${threadId} and kind = 'guest_message'
              and direction = 'outbound' and provider_message_id is null order by sent_at asc`,
        );
        let ours: (typeof unmarked)[number] | undefined;
        for (const candidate of unmarked) {
          if ((await this.crypto.open(candidate.body_enc)).trim() !== m.body.trim()) continue;
          ours = candidate;
          break;
        }
        if (ours) {
          if (ours.no_answer) lastOutbound = answered;
          await this.tx.execute(
            sql`update message set provider_message_id = ${m.id}, delivery_state = 'sent' where id = ${ours.id}`,
          );
          known.add(m.id);
          continue;
        }
      }
      const messageId = Id.next();
      await this.tx.insert(s.message).values({
        id: messageId,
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
      known.add(m.id);
      for (const a of m.attachments ?? [])
        await this.tx.insert(s.attachment).values({
          id: Id.next(),
          orgId: this.orgId,
          threadId,
          messageId,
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
          automation_handover = true, state = 'open', state_reason = null,
          snoozed_until = null, updated_at = now()
        where id = ${threadId}`);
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

  /** While the guest waits, the preview is their question and not what a rule sent after it. */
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
      preview_from: ThreadRow["previewFrom"] | null;
    }>(
      this.tx,
      sql`select t.id, t.property_id, p.title as property_title, p.timezone, t.provider, t.provider_thread_id, t.kind, t.state,
            t.guest_name_enc, t.guest_language, t.unread_count, t.last_message_at::text, t.last_inbound_at::text, t.last_outbound_at::text,
            t.first_response_due_at::text, t.assignee_id, u.name as assignee_name, t.snoozed_until::text, t.tags, t.automation_handover,
            t.booking_id, b.arrival_date::text, b.departure_date::text, b.status as booking_status, b.ops_state,
            pv.body_enc as preview_enc, pv.writer as preview_from
          from message_thread t
          join property p on p.id = t.property_id
          left join "user" u on u.id = t.assignee_id
          left join booking b on b.id = t.booking_id
          left join lateral (
            select m.body_enc, case when m.direction = 'inbound' then 'guest' when m.author_type = 'automation' then 'automation' else 'team' end as writer
              from message m where m.thread_id = t.id and m.kind = 'guest_message' and not m.is_holding
                and (m.automation_rule_id is null or t.last_inbound_at is null or t.last_outbound_at >= t.last_inbound_at)
              order by m.sent_at desc limit 1) pv on true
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
        previewFrom: r.preview_from ?? "guest",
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

  /** MSG-2: the nav badge (`needsReply`) and the filter counts. */
  async counts(
    userId: string,
    nowIso: string,
  ): Promise<{
    open: number;
    needsReply: number;
    breaching: number;
    assignedToMe: number;
  }> {
    const rows = await this.rows(sql`t.state = 'open'`, nowIso);
    const ctx = { nowIso, userId };
    return {
      open: rows.length,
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
    }>(
      this.tx,
      sql`select m.id, m.kind, m.direction, m.author_type, m.author_id, u.name as author_name, m.body_enc, m.delivery_state, m.delivery_error,
            m.provider_message_id, m.sent_at::text, m.automation_rule_name, m.automation_rule_version, m.template_id
          from message m left join "user" u on u.id = m.author_id where m.thread_id = ${threadId} order by m.sent_at asc, m.created_at asc`,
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
              ${BOOKING_DUE}::bigint as balance_minor,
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
        automation_handover = true, state = 'open', state_reason = null,
        snoozed_until = null, updated_at = now()
      where id = ${threadId}`);
    return id;
  }

  /**
   * An outbound guest message, queued for `message.deliver`. A reply stops the response clock;
   * one from the team also ends the automation handover, and so does an automatic answer that
   * left nothing open (`answersAll`). A `holding` message answers nothing, and neither does what
   * a rule sends at its hour (AUTO-3c): the thread keeps waiting and the clock keeps running.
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
      answersAll?: boolean;
      holding?: boolean;
      /** The autopilot decision whose draft the person started from. */
      draftOf?: string | null;
    },
  ): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.message).values({
      id,
      orgId: this.orgId,
      threadId,
      kind: "guest_message",
      direction: "outbound",
      authorType: m.authorType,
      authorId: m.authorId,
      bodyEnc: await this.crypto.seal(m.body),
      deliveryState: "queued",
      templateId: m.templateId ?? null,
      automationRuleId: m.automation?.ruleId ?? null,
      automationRuleVersion: m.automation?.version ?? null,
      automationRuleName: m.automation?.name ?? null,
      isHolding: m.holding ?? false,
      sentAt: m.sentAt,
    });
    if (hasCheckInLink(m.body)) {
      // messages are sealed, so this is the only moment to see that the guest got the link
      await this.tx.execute(sql`
        insert into pre_checkin (booking_id, org_id, link_sent_at)
        select t.booking_id, t.org_id, ${m.sentAt}::timestamptz from message_thread t
         where t.id = ${threadId} and t.org_id = ${this.orgId} and t.booking_id is not null
        on conflict (booking_id) do update set link_sent_at = greatest(pre_checkin.link_sent_at, excluded.link_sent_at)`);
    }
    if (m.authorType === "staff") {
      await new DrizzleAutopilotRepository(this.tx, this.orgId, this.crypto).settleByReply(
        threadId,
        {
          body: m.body,
          messageId: id,
          by: m.authorId,
          nowIso: m.sentAt,
          draftOf: m.draftOf ?? null,
        },
      );
    }
    if (m.holding || m.automation) {
      await this.tx.execute(sql`
        update message_thread set last_message_at = greatest(coalesce(last_message_at, ${m.sentAt}), ${m.sentAt}), updated_at = now()
        where id = ${threadId}`);
      return id;
    }
    await this.tx.execute(sql`
      update message_thread set last_outbound_at = ${m.sentAt}, last_message_at = greatest(coalesce(last_message_at, ${m.sentAt}), ${m.sentAt}),
        first_response_at = case when first_response_at is null and last_inbound_at is not null then ${m.sentAt} else first_response_at end,
        automation_handover = case when ${m.authorType === "staff" || m.answersAll === true} then false else automation_handover end,
        updated_at = now()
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
      guest_name_enc: string | null;
      email_enc: string | null;
      refs: string[] | null;
      guest_language: string | null;
      booking_id: string | null;
      departure_date: string | null;
      property_title: string;
      contact_email: string | null;
    }>(
      this.tx,
      sql`select m.id, m.thread_id, t.provider_thread_id, t.provider, t.property_id, m.body_enc, m.attempts, t.guest_name_enc, g.email_enc,
            coalesce(t.guest_language, g.language) as guest_language, t.booking_id, b.departure_date::text,
            p.title as property_title, p.settings->'content'->>'email' as contact_email,
            (select array_agg(a.provider_ref) from attachment a where a.message_id = m.id and a.provider_ref is not null) as refs
          from message m join message_thread t on t.id = m.thread_id join property p on p.id = t.property_id
          left join guest g on g.id = t.guest_id left join booking b on b.id = t.booking_id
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
        guestEmail: r.email_enc ? await this.crypto.open(r.email_enc) : null,
        guestName: r.guest_name_enc ? await this.crypto.open(r.guest_name_enc) : "Guest",
        guestLanguage: r.guest_language,
        bookingId: r.booking_id,
        departureDate: r.departure_date,
        propertyTitle: r.property_title,
        contactEmail: r.contact_email,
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
    nowIso: string,
  ): Promise<void> {
    await this.tx.execute(sql`
      update message_thread set state = ${state}, state_reason = ${reason},
        closed_at = ${state === "open" ? null : nowIso}::timestamptz,
        automation_handover = case when ${state !== "open"} then false else automation_handover end,
        first_response_at = case when ${state === "no_reply_needed"} and first_response_at is null then ${nowIso}::timestamptz else first_response_at end,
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
    // a message is all the texts of one name: a new name goes to every language it is written in
    const [clash] = await rawRows<{ id: string }>(
      this.tx,
      sql`select there.id from message_template there
          where there.org_id = ${this.orgId} and there.name = ${t.name}
            and there.archived_at is null and there.id <> ${id}
            and (there.locale = ${t.locale} or exists (
              select 1 from message_template mine
              join message_template sibling on sibling.org_id = mine.org_id
                and sibling.name = mine.name and sibling.archived_at is null
              where mine.id = ${id} and mine.name <> ${t.name}
                and sibling.id <> ${id} and sibling.locale = there.locale))
          limit 1`,
    );
    if (clash)
      throw new DomainError("template_exists", "This message has a text in this language already", {
        id: clash.id,
      });
    await this.tx.execute(
      sql`update message_template sibling set name = ${t.name}, updated_at = now()
          from message_template mine
          where mine.id = ${id} and mine.org_id = ${this.orgId} and mine.name <> ${t.name}
            and sibling.org_id = mine.org_id and sibling.name = mine.name
            and sibling.archived_at is null and sibling.id <> mine.id`,
    );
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
    // what sent it goes on with the same message in another language,
    await this.tx.execute(
      sql`update automation_rule r set template_id = other.id, updated_at = now()
          from message_template gone
          cross join lateral (
            select t.id from message_template t
            where t.org_id = gone.org_id and t.name = gone.name and t.archived_at is null
            order by (t.locale = 'en') desc, t.created_at, t.id
            limit 1
          ) other
          where gone.id = ${id} and gone.org_id = ${this.orgId}
            and r.template_id = gone.id and r.org_id = gone.org_id`,
    );
    // and stops when that was the last one: a rule without words fails for every guest
    await this.tx.execute(
      sql`update automation_rule set enabled = false, updated_at = now()
          where template_id = ${id} and org_id = ${this.orgId} and enabled`,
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
    /** Stays that were booked or changed since then, however far away they are. */
    touchedSince: string,
  ): Promise<AutomationBooking[]> {
    return this.automationBookings(
      sql`(b.departure_date >= (${today}::date - ${pastDays}::int) and b.arrival_date <= (${today}::date + ${futureDays}::int)
           or b.created_at >= ${touchedSince} or b.updated_at >= ${touchedSince})`,
    );
  }

  /** The conversation of one booking, opened if the guest never wrote; null when it has no property yet. */
  async threadOf(bookingId: string): Promise<string | null> {
    const existing = await this.threadForBooking(bookingId);
    if (existing) return existing.id;
    const [b] = await this.automationBookings(sql`b.id = ${bookingId}`);
    return b ? this.ensureThreadForBooking(b) : null;
  }

  private async automationBookings(where: SQL): Promise<AutomationBooking[]> {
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
          where b.mapping_state = 'mapped' and p.archived_at is null and ${where}`,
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
  /** What rules have sent here; an answer of the autopilot is not one of them. */
  async automationCounts(
    threadId: string,
    localDate: string,
    timezone: string,
  ): Promise<{ today: number; stay: number }> {
    const [r] = await rawRows<{ today: number; stay: number }>(
      this.tx,
      sql`select count(*) filter (where (sent_at at time zone ${timezone})::date = ${localDate}::date)::int as today, count(*)::int as stay
          from message where thread_id = ${threadId} and automation_rule_id is not null and kind = 'guest_message' and delivery_state <> 'failed'`,
    );
    return { today: r?.today ?? 0, stay: r?.stay ?? 0 };
  }

  /** Since when the code of each stay works. Asked once a minute, so it is one question for all of them. */
  async accessCredentials(
    bookingIds: string[],
  ): Promise<ReadonlyMap<string, { id: string; validFrom: string }>> {
    if (bookingIds.length === 0) return new Map<string, { id: string; validFrom: string }>();
    const rows = await rawRows<{ bookingId: string; id: string; validFrom: string }>(
      this.tx,
      sql`select distinct on (booking_id) booking_id as "bookingId", id, valid_from::text as "validFrom" from access_credential
          where ${inArray(s.accessCredential.bookingId, bookingIds)} and revoked_at is null order by booking_id, issued_at desc`,
    );
    return new Map(rows.map((r) => [r.bookingId, { id: r.id, validFrom: r.validFrom }]));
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
          where t.state = 'open' and t.last_inbound_at >= ${since} and (t.last_outbound_at is null or t.last_outbound_at < t.last_inbound_at)`,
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

  /** Which of these have run already. */
  async haveRun(dedupeKeys: string[]): Promise<ReadonlySet<string>> {
    if (dedupeKeys.length === 0) return new Set<string>();
    const rows = await this.tx
      .select({ key: s.automationRun.dedupeKey })
      .from(s.automationRun)
      .where(
        and(eq(s.automationRun.orgId, this.orgId), inArray(s.automationRun.dedupeKey, dedupeKeys)),
      );
    return new Set(rows.map((r) => r.key));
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
      timezone: string;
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
      timezone: string;
      booking_id: string | null;
      state: string;
      reason: string | null;
      scheduled_for: string | null;
      executed_at: string;
    }>(
      this.tx,
      sql`select ar.id, r.name as rule_name, ar.rule_version, p.title as property_title, p.timezone, ar.booking_id, ar.state, ar.reason, ar.scheduled_for::text, ar.executed_at::text
          from automation_run ar join automation_rule r on r.id = ar.rule_id join property p on p.id = ar.property_id
          where ar.org_id = ${this.orgId} order by ar.executed_at desc limit ${limit}`,
    );
    return rows.map((r) => ({
      id: r.id,
      ruleName: r.rule_name,
      ruleVersion: r.rule_version,
      propertyTitle: r.property_title,
      timezone: r.timezone,
      bookingId: r.booking_id,
      state: r.state,
      reason: r.reason,
      scheduledFor: r.scheduled_for,
      executedAt: r.executed_at,
    }));
  }

  /** Everything a template can interpolate for a booking (spec 09 §9.3), PII opened here only. */
  /**
   * What a text to this guest can say. `held` leaves out how to get in, while that waits for
   * the online check-in (spec 10 §10.6a).
   */
  async templateContext(bookingId: string, held = false): Promise<TemplateContext | null> {
    const [b] = await rawRows<{
      arrival_date: string;
      departure_date: string;
      total_amount_minor: number;
      due_minor: number;
      currency: string;
      ota_reservation_code: string | null;
      channex_booking_id: string;
      property_id: string;
      name_enc: string | null;
      surname_enc: string | null;
      language: string | null;
      property_title: string;
      address: Record<string, string>;
      timezone: string;
      settings: Record<string, unknown>;
      unit_name: string | null;
      unit_access: Record<string, string> | null;
      unit_attributes: Record<string, string> | null;
      code_enc: string | null;
      valid_from: string | null;
      valid_to: string | null;
      check_in: string | null;
      check_out: string | null;
    }>(
      this.tx,
      sql`select b.arrival_date::text, b.departure_date::text, b.total_amount_minor, ${BOOKING_DUE}::bigint as due_minor, b.currency, b.ota_reservation_code, b.channex_booking_id,
            p.id as property_id, g.name_enc, g.surname_enc, g.language, p.title as property_title, p.address, p.timezone, p.settings,
            u.name as unit_name, u.access as unit_access, u.attributes as unit_attributes,
            ac.value_enc as code_enc,
            to_char(ac.valid_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as valid_from,
            to_char(ac.valid_to at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as valid_to,
            coalesce(${AGREED_TIME("early_check_in", sql`b.id`, sql`b.arrival_date`)},
              (select pol.check_in_time from policy pol where pol.property_id = p.id order by pol.id limit 1)) as check_in,
            coalesce(${AGREED_TIME("late_check_out", sql`b.id`, sql`b.departure_date`)},
              (select pol.check_out_time from policy pol where pol.property_id = p.id order by pol.id limit 1)) as check_out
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
    const money = (minor: number) => Money.of(minor, b.currency).toString();
    // what we owe the guest is not a balance to pay
    const dueMinor = Math.max(0, Number(b.due_minor));
    const access = b.unit_access ?? {};
    const attrs = b.unit_attributes ?? {};
    const phone = listingPhone(b.settings);
    // The guest guide as `{{guide.*}}` (spec 10 §10.6b). Only a published guide feeds a
    // template: GUIDE-1 holds whether the words reach the guest through the portal or a
    // message. The guest's own language first, then the org's fallback.
    const guides = (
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
    }));
    const kept = new Set(held ? wayInVariables(guides) : []);
    const guide = Object.fromEntries(
      Object.entries(guestGuideVariables(guides, b.language)).filter(
        ([key]) => !kept.has(`guide.${key}`),
      ),
    );
    const ctx: TemplateContext = {
      guest: {
        first_name: b.name_enc ? await this.crypto.open(b.name_enc) : "Guest",
        ...(b.surname_enc ? { last_name: await this.crypto.open(b.surname_enc) } : {}),
        ...(b.language ? { language: b.language } : {}),
      },
      booking: {
        arrival: b.arrival_date,
        departure: b.departure_date,
        nights,
        total: money(Number(b.total_amount_minor)),
        balance: money(dueMinor),
        reference: b.ota_reservation_code ?? b.channex_booking_id,
      },
      unit: {
        ...(b.unit_name ? { name: b.unit_name } : {}),
        ...(attrs.wifi_name ? { wifi_name: attrs.wifi_name } : {}),
        ...(attrs.wifi_password ? { wifi_password: attrs.wifi_password } : {}),
        ...(access.instructions && !held ? { access_instructions: access.instructions } : {}),
      },
      property: {
        name: b.property_title,
        address: addressLine(b.address),
        ...(b.check_in ? { check_in_time: b.check_in } : {}),
        ...(b.check_out ? { check_out_time: b.check_out } : {}),
        ...(phone ? { contact_phone: phone } : {}),
      },
      access: {
        ...(b.code_enc && !held ? { code: await this.crypto.open(b.code_enc) } : {}),
        ...(b.valid_from ? { valid_from: b.valid_from } : {}),
        ...(b.valid_to ? { valid_to: b.valid_to } : {}),
      },
      ...(Object.keys(guide).length > 0 ? { guide } : {}),
      facts: {
        totalMinor: Number(b.total_amount_minor),
        dueMinor,
        currency: b.currency,
        timezone: b.timezone,
      },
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

  /** (inbound, first staff reply) pairs since a date, for the median per property, channel and agent. */
  async firstResponsePairs(sinceIso: string): Promise<
    Array<{
      propertyId: string;
      propertyTitle: string;
      provider: string;
      agentId: string | null;
      inboundAt: string;
      repliedAt: string;
    }>
  > {
    const rows = await rawRows<{
      property_id: string;
      property_title: string;
      provider: string;
      agent_id: string | null;
      inbound_at: string;
      replied_at: string;
    }>(
      this.tx,
      sql`select t.property_id, p.title as property_title, t.provider, r.author_id as agent_id, i.sent_at::text as inbound_at, r.sent_at::text as replied_at
          from message i
          join message_thread t on t.id = i.thread_id
          join property p on p.id = t.property_id
          join lateral (select m.sent_at, m.author_id from message m where m.thread_id = i.thread_id and m.kind = 'guest_message' and m.direction = 'outbound'
                          and m.author_type = 'staff' and m.sent_at >= i.sent_at order by m.sent_at asc limit 1) r on true
          where i.kind = 'guest_message' and i.direction = 'inbound' and i.author_type = 'guest' and i.sent_at >= ${sinceIso}
            and not exists (select 1 from message m2 where m2.thread_id = i.thread_id and m2.kind = 'guest_message' and m2.direction = 'inbound'
                              and m2.sent_at < i.sent_at and m2.sent_at > coalesce((select max(m3.sent_at) from message m3 where m3.thread_id = i.thread_id
                              and m3.direction = 'outbound' and m3.author_type = 'staff' and m3.sent_at < i.sent_at), '1970-01-01'))`,
    );
    return rows.map((r) => ({
      propertyId: r.property_id,
      propertyTitle: r.property_title,
      provider: r.provider,
      agentId: r.agent_id,
      inboundAt: r.inbound_at,
      repliedAt: r.replied_at,
    }));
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

  // ---- booking requests (spec 09 §9.8) --------------------------------------------------------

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
    const respondBy = answerBy(e);
    const remoteState = e.resolved ? requestOutcome(e.resolution ?? e.status) : "open";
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
          // a decision on Airbnb closes an open row; a row we decided keeps our record
          state: sql`case when ${s.bookingRequest.state} = 'open' then ${remoteState} else ${s.bookingRequest.state} end`,
          resolution: sql`case when ${s.bookingRequest.state} = 'open' and ${e.resolved} then ${JSON.stringify({ remote: e.resolution ?? e.status ?? null })}::jsonb else ${s.bookingRequest.resolution} end`,
          resolvedAt: sql`case when ${s.bookingRequest.state} = 'open' and ${e.resolved} then ${nowIso}::timestamptz else ${s.bookingRequest.resolvedAt} end`,
          updatedAt: nowIso,
        },
      })
      .returning({ inserted: sql<boolean>`(xmax = 0)` });
    return rows[0]?.inserted ?? false;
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
      sql`${REQUEST_SELECT} where ${sql.join(where, sql` and `)}
        order by (r.state = 'open') desc, r.respond_by asc nulls last, r.provider_inserted_at desc limit 200`,
    );
    return Promise.all(rows.map((r) => this.requestRow(r)));
  }

  /** The requests somebody can still answer, the one that lapses first in front. */
  async requestsWaiting(nowIso: string): Promise<BookingRequestRow[]> {
    const now = Date.parse(nowIso);
    return (await this.listRequests()).filter(
      (r) => r.state === "open" && (r.respondBy === null || Date.parse(r.respondBy) > now),
    );
  }

  async request(id: string): Promise<BookingRequestRow | null> {
    const [r] = await rawRows<RequestRaw>(
      this.tx,
      sql`${REQUEST_SELECT} where r.org_id = ${this.orgId} and r.id = ${id}`,
    );
    return r ? this.requestRow(r) : null;
  }

  /** The open request a conversation is about, so the thread shows the decision card. */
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
      timezone: r.timezone,
      free: r.free,
      now: r.now,
    };
  }

  /** What the guest wrote last, by conversation. */
  async guestWords(threadIds: string[]): Promise<Record<string, string>> {
    if (threadIds.length === 0) return {};
    const rows = await this.tx
      .selectDistinctOn([s.message.threadId], { id: s.message.threadId, body: s.message.bodyEnc })
      .from(s.message)
      .where(
        and(
          eq(s.message.orgId, this.orgId),
          inArray(s.message.threadId, threadIds),
          eq(s.message.authorType, "guest"),
        ),
      )
      .orderBy(s.message.threadId, desc(s.message.sentAt));
    return Object.fromEntries(
      await Promise.all(
        rows.map(async (r) => [r.id, await this.crypto.open(r.body)] as [string, string]),
      ),
    );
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
  };
}
