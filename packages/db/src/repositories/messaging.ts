import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  asksSomething,
  bookingBalance,
  firstResponseDue,
  givenName,
  guestGuideVariables,
  Id,
  isTopic,
  LocalDate,
  localTime,
  matchesView,
  HOUSE_ASKS,
  normaliseSections,
  owedMinor,
  parseHostContact,
  providerCode,
  requestDeadline,
  requestOutcome,
  saysPicture,
  slaState,
  stayStands,
  storedTriage,
  triage,
  TRIAGE_VERSION,
  type AutoAnswer,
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
  type PostalAddress,
  type PropertyGuide,
  type StoredTriage,
  type ThreadPage,
  type Triage,
  CODE_FIELDS,
  type WayInState,
} from "@pms/core";
import * as s from "../schema/index.js";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { nobodyCameSql } from "./absent.js";
import { doorCodes, WAY_IN, wayInNote } from "./access.js";
import { rowsOfPersonSql } from "./guest-writing.js";
import { HOUSE_TIMES } from "./operations.js";
import { askNews } from "./outbox.js";
import { STAY_STATES } from "./reservations.js";
import { DrizzleTermsRepository } from "./terms.js";
import {
  ARRIVAL_HOUR,
  openWishes,
  SEALED_WISHES,
  type GuestWishes,
  type SealedWishes,
} from "./told.js";

export interface ThreadRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  provider: string;
  providerThreadId: string;
  kind: "booking" | "inquiry";
  state: "open" | "closed" | "no_reply_needed";
  /** Empty when nobody told us, or when the guest was forgotten. */
  guestName: string;
  guestLanguage: string | null;
  preview: string;
  /** What the last message was when it had no words: a photo or another file (MSG-30). */
  previewFile: "photo" | "file" | null;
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
  /** The guest's row, one of those of a person (spec 08 §8.12); null for an inquiry. */
  guestId: string | null;
  /** What was written up to then is erased, because the guest was forgotten (GST-6). */
  erasedAt: string | null;
  arrivalDate: string | null;
  departureDate: string | null;
  bookingStatus: string | null;
  /** What was noted per room of the booking: expected | checked_in | checked_out | no_show. */
  stayStates: string[];
  /** What the guest's waiting messages ask for, how urgent it is and in which language (§9.2a). */
  triage: StoredTriage | null;
  /** False when nobody owes this conversation an answer: the guest said thank you. */
  answerNeeded: boolean;
  /** People answer here, whatever the place allows (§9.2b). */
  byHand: boolean;
  /** When an answer goes out by itself, unless somebody is quicker. */
  autoAnswerAt: string | null;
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
  autoAnswer: AutoAnswer;
}

export interface PropertyAnswerSettings extends InboxSettings {
  id: string;
  title: string;
  killSwitch: boolean;
  /** A published guide: without one, nothing can be answered from it. */
  guide: boolean;
}

/** Both as `property.settings` holds them, in whatever shape. */
export interface StoredInbox {
  house: Record<string, unknown> | null | undefined;
  auto: Partial<Record<keyof AutoAnswer, unknown>> | null | undefined;
}

const HOUR = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const hoursOf = (v: unknown): AutoAnswer["hours"] => {
  const { from, to } = (v ?? {}) as { from?: unknown; to?: unknown };
  return typeof from === "string" && typeof to === "string" && HOUR.test(from) && HOUR.test(to)
    ? { from, to }
    : null;
};

/** Since when a place (`p`) answers by itself: what it was, or from now on when it is switched on. */
const sinceSql = (p: SQL, on: SQL, nowIso: string): SQL =>
  sql`jsonb_build_object('since', case when ${on} then case when (${p}.settings -> 'auto_answer' ->> 'on')::boolean then ${p}.settings -> 'auto_answer' -> 'since' else to_jsonb(${nowIso}::text) end end)`;

/** What `property.settings` holds, read with care: it is JSON that older versions wrote too. */
export function readInboxSettings({ house, auto }: StoredInbox): InboxSettings {
  return {
    houseAnswers: Object.fromEntries(
      HOUSE_ASKS.flatMap((k) => {
        const v = house?.[k];
        return v === "yes" || v === "no" ? [[k, v] as const] : [];
      }),
    ),
    autoAnswer: {
      on: auto?.on === true,
      minutes: autoAnswerMinutes(auto?.minutes),
      hours: hoursOf(auto?.hours),
      keep: Array.isArray(auto?.keep) ? auto.keep.filter(isTopic) : [],
      since: typeof auto?.since === "string" ? auto.since : null,
    },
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
  attachments: MessageFile[];
}

/** A file in a conversation. The channel manager keeps it, and is asked when somebody looks (MSG-30). */
export interface MessageFile {
  id: string;
  filename: string;
  /** What it says it is, and so how it is announced. What it really is shows when it is read. */
  contentType: string;
}

export interface ThreadDetail extends ThreadRow {
  messages: MessageRow[];
  booking: {
    id: string;
    otaReservationCode: string | null;
    arrivalDate: string;
    departureDate: string;
    status: string;
    stayStates: string[];
    currency: string;
    roomType: string | null;
    unit: string | null;
    previousStays: number;
    /** When they said they come, "HH:MM". */
    arrivalHour: string | null;
    wishes: GuestWishes;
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
      r.provider_inserted_at::text as provider_inserted_at, coalesce(r.guest_name_enc, t.guest_name_enc) as guest_name_enc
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
  /** The words are gone with the guest's data; the rating stays (GST-6). */
  erased: boolean;
}

/**
 * A rule's own message (alias `m`): "thank you for booking", "we got your message". It is not an
 * answer to what the guest asked. An automatic answer from the guide is (`assist.automatic`).
 */
export const NOTICE = sql`(m.author_type = 'automation' and coalesce((m.assist->>'automatic')::boolean, false) = false)`;
export const NOTICE_O = sql`(o.author_type = 'automation' and coalesce((o.assist->>'automatic')::boolean, false) = false)`;

/** A message somebody took in hand and never reported back on: their worker died with it. */
const LEFT_IN_HAND = sql`interval '5 minutes'`;
const later = (a: string | undefined, b: string): string => (a !== undefined && a > b ? a : b);
/** An instant as a number, to compare with one that came in another form. */
const epochMs = (at: SQL): SQL => sql`(extract(epoch from ${at}) * 1000)::float8`;

/** Files kept before they knew their message, and not looked for yet (`a` is the attachment). */
const LOOSE = sql`a.message_id is null and a.scan_state = 'pending'`;
/** A moment as the channel manager writes it: in UTC, and mostly without saying so. */
const utcMs = (at: string): number => Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(at) ? at : `${at}Z`);
const preview = (body: string): string => (body.length > 90 ? `${body.slice(0, 90)}…` : body);

/** Threads, messages, templates, automation and reviews (spec 09). Bodies and guest names are sealed. */
export class DrizzleMessagingRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  // ---- sync (CXMSG-2, CXMSG-3) ------------------------------------------------------------

  /**
   * Latest provider change we have seen for a property; the poll asks for everything since then.
   * Null asks for everything there is: at first, and once more for files without their message.
   */
  async syncCursor(propertyId: string): Promise<string | null> {
    const [r] = await rawRows<{ at: string | null }>(
      this.tx,
      sql`select max(provider_updated_at)::text as at from message_thread where property_id = ${propertyId}
            and not exists (select 1 from message_thread l join attachment a on a.thread_id = l.id
              where l.property_id = ${propertyId} and ${LOOSE})`,
    );
    return r?.at ?? null;
  }

  /** Every conversation was read, and the messages of these files are not in them any more. */
  async giveUpLooseFiles(propertyId: string): Promise<void> {
    await this.tx.execute(sql`
      update attachment a set scan_state = 'lost' from message_thread t
      where t.id = a.thread_id and t.property_id = ${propertyId} and ${LOOSE}`);
  }

  /** The files a message of the provider carries, each once and under its message. */
  private async keepFiles(
    threadId: string,
    messageId: string,
    files: NonNullable<ThreadPage["threads"][number]["messages"][number]["attachments"]>,
    kept: Map<string, string | null>,
  ): Promise<boolean> {
    const news = files.filter((f) => !kept.get(f.id));
    for (const f of news) {
      if (kept.has(f.id))
        await this.tx.execute(sql`
          update attachment set message_id = ${messageId}, scan_state = 'pending'
          where thread_id = ${threadId} and provider_ref = ${f.id}`);
      else
        await this.tx.insert(s.attachment).values({
          id: Id.next(),
          orgId: this.orgId,
          threadId,
          messageId,
          filename: f.filename,
          contentType: f.contentType,
          storageRef: `provider:${f.id}`,
          providerRef: f.id,
          scanState: "pending",
        });
      kept.set(f.id, messageId);
    }
    return news.length > 0;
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
    // the guest may have been moved to another listing since they booked (spec 08 §8.4b): the
    // channel still writes to the old one, and it is still the same conversation
    const [booking] = t.bookingId
      ? await rawRows<{
          id: string;
          guest_id: string | null;
          property_id: string;
          forgotten: number | null;
        }>(
          this.tx,
          sql`select b.id, b.guest_id, b.property_id, (select ${epochMs(sql`g.erased_at`)} from guest g where g.id = b.guest_id) as forgotten
              from booking b where b.org_id = ${this.orgId} and b.channex_booking_id = ${t.bookingId}`,
        )
      : [];
    const at = booking?.property_id ?? propertyId;
    const knownAs = async (id: string) =>
      rawRows<{ id: string; forgotten: number | null }>(
        this.tx,
        sql`select id, ${epochMs(sql`erased_at`)} as forgotten from message_thread
            where property_id in (${propertyId}, ${at}) and provider_thread_id = ${id} limit 1`,
      );
    let [existing] = await knownAs(t.id);
    if (!existing && booking) {
      // we wrote first through `booking:<id>`: from now on it is the provider's thread, and an
      // answer goes back the way the guest wrote
      const [placeholder] = await knownAs(`booking:${t.bookingId!}`);
      if (placeholder) {
        await this.tx.execute(
          sql`update message_thread set provider_thread_id = ${t.id}, provider = ${provider} where id = ${placeholder.id}`,
        );
        existing = placeholder;
      }
    }
    // what was said before the guest was forgotten is not taken in again, and neither is their
    // name, until they write once more (GST-6)
    const forgotten = Math.max(existing?.forgotten ?? 0, booking?.forgotten ?? 0);
    const said = forgotten
      ? t.messages.filter((m) => !(utcMs(m.sentAt || nowIso) <= forgotten))
      : t.messages;
    const silent = forgotten > 0 && !said.some((m) => m.direction === "inbound");
    const guestNameEnc = t.guestName && !silent ? await this.crypto.seal(t.guestName) : null;
    const guestLanguage = silent ? null : (t.guestLanguage ?? null);
    let threadId = existing?.id;
    let created = false;
    if (!threadId) {
      threadId = Id.next();
      created = true;
      await this.tx.insert(s.messageThread).values({
        id: threadId,
        orgId: this.orgId,
        propertyId: at,
        providerThreadId: t.id,
        provider,
        bookingId: booking?.id ?? null,
        guestId: booking?.guest_id ?? null,
        kind: t.kind ?? (t.bookingId ? "booking" : "inquiry"),
        state: t.state === "closed" || silent ? "closed" : "open",
        guestNameEnc,
        guestLanguage,
        providerUpdatedAt: t.updatedAt ?? nowIso,
        erasedAt: forgotten ? new Date(forgotten).toISOString() : null,
      });
    }
    // an automatic "we got your message" comes back from the provider too, and answers nobody
    const known = new Map(
      (
        await rawRows<{ pid: string; id: string; notice: boolean }>(
          this.tx,
          sql`select m.provider_message_id as pid, m.id, ${NOTICE} as notice from message m where m.thread_id = ${threadId} and m.provider_message_id is not null`,
        )
      ).map((r) => [r.pid, r]),
    );
    const files = new Map(
      said.some((m) => m.attachments?.length)
        ? (
            await rawRows<{ ref: string; at: string | null }>(
              this.tx,
              sql`select provider_ref as ref, message_id as at from attachment where thread_id = ${threadId} and provider_ref is not null`,
            )
          ).map((r) => [r.ref, r.at])
        : [],
    );
    let found = false;
    let newInbound = 0;
    let lastInbound: string | undefined;
    let lastOutbound: string | undefined;
    let lastAny: string | undefined;
    for (const m of said) {
      // every outbound message the provider shows us, stored already or not: a thread whose
      // reply we recorded before we tracked this still heals itself on the next poll
      const stored = known.get(m.id);
      if (stored) {
        if (m.direction === "outbound" && !stored.notice)
          lastOutbound = later(lastOutbound, m.sentAt);
        if (await this.keepFiles(threadId, stored.id, m.attachments ?? [], files)) found = true;
        continue;
      }
      if (m.direction === "outbound") {
        // one of ours, sent while the answer got lost?
        const ours = await this.ourMessage(threadId, m.body);
        if (!ours?.notice) lastOutbound = later(lastOutbound, m.sentAt);
        if (ours) {
          await this.tx.execute(
            sql`update message set provider_message_id = ${m.id}, delivery_state = 'sent', delivery_error = null where id = ${ours.id}`,
          );
          known.set(m.id, { pid: m.id, ...ours });
          continue;
        }
      }
      const id = Id.next();
      await this.tx.insert(s.message).values({
        id,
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
      known.set(m.id, { pid: m.id, id, notice: false });
      await this.keepFiles(threadId, id, m.attachments ?? [], files);
      lastAny = later(lastAny, m.sentAt);
      if (m.direction === "inbound") {
        newInbound += 1;
        lastInbound = later(lastInbound, m.sentAt);
      }
    }
    const lastBody = said.at(-1)?.body;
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
    } else if (found) await this.readAgain(sql`t.id = ${threadId}`, 1);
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
        guest_name_enc = coalesce(guest_name_enc, ${guestNameEnc}), guest_language = coalesce(guest_language, ${guestLanguage}),
        booking_id = coalesce(booking_id, ${booking?.id ?? null}), guest_id = coalesce(${booking?.guest_id ?? null}::uuid, guest_id),
        state = case when ${t.state === "closed"} and state = 'open' and ${newInbound} = 0 then 'closed' else state end
      where id = ${threadId}`);
    if (lastBody !== undefined && newInbound === 0 && created)
      await this.tx.execute(
        sql`update message_thread set updated_at = now() where id = ${threadId}`,
      );
    return { threadId, newInbound, created };
  }

  /**
   * The oldest message of ours in this conversation that says the same and that the provider has
   * given no id yet. Texts are sealed, and no two seals are alike: they are opened to compare them.
   */
  private async ourMessage(
    threadId: string,
    body: string,
  ): Promise<{ id: string; notice: boolean } | null> {
    const waiting = await rawRows<{ id: string; notice: boolean; sealed: string }>(
      this.tx,
      sql`select m.id, ${NOTICE} as notice, m.body_enc as sealed from message m
          where m.thread_id = ${threadId} and m.kind = 'guest_message' and m.direction = 'outbound'
            and m.delivery_state not in ('scheduled', 'held') and m.provider_message_id is null
          order by m.sent_at asc`,
    );
    for (const w of waiting)
      if ((await this.crypto.open(w.sealed)) === body) return { id: w.id, notice: w.notice };
    return null;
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
      guest_id: string | null;
      erased_at: string | null;
      arrival_date: string | null;
      departure_date: string | null;
      booking_status: string | null;
      stay_states: string[];
      last_id: string | null;
      preview_enc: string | null;
      preview_by: string | null;
      triage: StoredTriage | null;
      answer_needed: boolean;
      by_hand: boolean;
      auto_answer_at: string | null;
      scheduled_reply_at: string | null;
      drafts: Array<{ userId: string; name: string; at: string }> | null;
    }>(
      this.tx,
      sql`select t.id, t.property_id, p.title as property_title, p.timezone, t.provider, t.provider_thread_id, t.kind, t.state,
            t.guest_name_enc, t.guest_language, t.unread_count, t.last_message_at::text, t.last_inbound_at::text, t.last_outbound_at::text,
            t.first_response_due_at::text, t.assignee_id, u.name as assignee_name, t.snoozed_until::text, t.tags, t.automation_handover,
            t.booking_id, t.guest_id, t.erased_at::text, b.arrival_date::text, b.departure_date::text, b.status as booking_status, ${STAY_STATES} as stay_states,
            t.triage, t.answer_needed, t.by_hand, (select ${isoAt(sql`a.due_at`)} from auto_answer a where a.thread_id = t.id and a.state = 'waiting' limit 1) as auto_answer_at,
            last.id as last_id, last.body_enc as preview_enc, last.author_type as preview_by,
            (select min(m.scheduled_for)::text from message m where m.thread_id = t.id and m.delivery_state = 'scheduled') as scheduled_reply_at,
            (select jsonb_agg(jsonb_build_object('userId', d.user_id, 'name', du.name, 'at', d.updated_at) order by d.updated_at desc)
               from message_draft d join "user" du on du.id = d.user_id where d.thread_id = t.id) as drafts
          from message_thread t
          join property p on p.id = t.property_id
          left join "user" u on u.id = t.assignee_id
          left join booking b on b.id = t.booking_id
          left join lateral (select m.id, m.body_enc, m.author_type from message m where m.thread_id = t.id and m.kind = 'guest_message'
            and m.delivery_state not in ('scheduled', 'held') order by m.sent_at desc, m.created_at desc limit 1) last on true
          where ${where}
          order by coalesce(t.last_inbound_at, t.last_message_at, t.created_at) desc
          limit 500`,
    );
    const out: ThreadRow[] = [];
    /** Conversations whose last message has no words, by that message. */
    const wordless = new Map<string, ThreadRow>();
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
        guestName: r.guest_name_enc ? await this.crypto.open(r.guest_name_enc) : "",
        guestLanguage: r.guest_language,
        preview: r.preview_enc ? preview(await this.crypto.open(r.preview_enc)) : "",
        previewFile: null,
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
        guestId: r.guest_id,
        erasedAt: r.erased_at,
        arrivalDate: r.arrival_date,
        departureDate: r.departure_date,
        bookingStatus: r.booking_status,
        stayStates: r.stay_states,
        triage: r.triage,
        answerNeeded: r.answer_needed,
        byHand: r.by_hand,
        autoAnswerAt: r.auto_answer_at,
        previewBy: r.preview_by as ThreadRow["previewBy"],
        scheduledReplyAt: r.scheduled_reply_at,
        drafts: r.drafts ?? [],
      };
      const row: ThreadRow = { ...base, sla: slaState(toThread(base), nowIso) };
      if (r.last_id !== null && row.preview === "") wordless.set(r.last_id, row);
      out.push(row);
    }
    const files = await this.firstFiles([...wordless.keys()]);
    for (const [id, row] of wordless) row.previewFile = files.get(id) ?? null;
    return out;
  }

  /** What these messages carry, as the first of their files calls itself. */
  private async firstFiles(messageIds: string[]): Promise<Map<string, "photo" | "file">> {
    if (messageIds.length === 0) return new Map();
    const rows = await rawRows<{ id: string; type: string }>(
      this.tx,
      sql`select distinct on (message_id) message_id as id, content_type as type from attachment
          where message_id = any(${uuids(messageIds)}) order by message_id, created_at, id`,
    );
    return new Map(rows.map((r) => [r.id, saysPicture(r.type) ? "photo" : "file"]));
  }

  /** A file of a conversation that can still be asked for, with what the provider calls it. */
  async file(id: string): Promise<(MessageFile & { providerRef: string }) | null> {
    const [r] = await rawRows<MessageFile & { providerRef: string }>(
      this.tx,
      sql`select a.id, a.filename, a.content_type as "contentType", a.provider_ref as "providerRef"
          from attachment a join message m on m.id = a.message_id join message_thread t on t.id = a.thread_id
          where a.id = ${id} and a.provider_ref is not null and a.scan_state <> 'blocked'
            and m.sent_at > coalesce(t.erased_at, '-infinity')`,
    );
    return r ?? null;
  }

  async list(f: {
    view: InboxView;
    userId: string;
    nowIso: string;
    propertyId?: string | null;
    provider?: string | null;
    search?: string | null;
  }): Promise<ThreadRow[]> {
    // a conversation with a guest who was forgotten is empty until they write again
    const conds = [sql`(t.erased_at is null or t.last_message_at > t.erased_at)`];
    if (f.propertyId) conds.push(sql`t.property_id = ${f.propertyId}`);
    if (f.provider) conds.push(sql`t.provider = ${f.provider}`);
    if (f.view !== "closed" && f.view !== "all" && f.view !== "snoozed")
      conds.push(sql`t.state = 'open'`);
    const rows = await this.rows(sql.join(conds, sql` and `), f.nowIso);
    const nowMs = Date.parse(f.nowIso);
    const q = f.search?.trim().toLowerCase();
    return rows.filter((r) => {
      const today = LocalDate.parse(localTime(nowMs, r.timezone).date);
      const stands =
        r.arrivalDate && r.departureDate
          ? stayStands(
              {
                status: r.bookingStatus ?? "",
                stayStates: r.stayStates,
                arrivalDate: r.arrivalDate,
                departureDate: r.departureDate,
              },
              today.toString(),
            )
          : null;
      if (
        !matchesView(toThread(r), f.view, {
          nowIso: f.nowIso,
          userId: f.userId,
          arrivalWindow: { from: today.toString(), to: today.plusDays(1).toString() },
          // whoever cancelled or did not come is not arriving
          arrivalDate: stands === "cancelled" || stands === "no_show" ? null : r.arrivalDate,
          inHouse: stands === "in_house",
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
      sql`select m.id, m.kind, m.direction, m.author_type, m.author_id, coalesce(u.name, k.name) as author_name, m.body_enc, m.delivery_state, m.delivery_error,
            m.provider_message_id, m.sent_at::text, m.automation_rule_name, m.automation_rule_version, m.template_id,
            m.scheduled_for::text, m.hold_if_reply, m.assist, m.original_enc,
            m.translation_enc, m.translation_lang
          from message m left join "user" u on u.id = m.author_id left join service_account k on k.id = m.author_id
          where m.thread_id = ${threadId} and m.sent_at > coalesce(${row.erasedAt}::timestamptz, '-infinity')
          order by coalesce(m.delivery_state, '') in ('scheduled', 'held') asc, m.sent_at asc, m.created_at asc`,
    );
    const files = await rawRows<MessageFile & { messageId: string }>(
      this.tx,
      sql`select id, message_id as "messageId", filename, content_type as "contentType" from attachment
          where thread_id = ${threadId} and message_id is not null order by created_at, id`,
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
        attachments: files
          .filter((f) => f.messageId === m.id)
          .map(({ id, filename, contentType }) => ({ id, filename, contentType })),
      });
    let booking: ThreadDetail["booking"] = null;
    if (row.bookingId) {
      const [b] = await rawRows<{
        id: string;
        ota_reservation_code: string | null;
        arrival_date: string;
        departure_date: string;
        status: string;
        currency: string;
        room_type: string | null;
        unit: string | null;
        previous_stays: number;
        arrival_hour: string | null;
        wishes: SealedWishes;
      }>(
        this.tx,
        sql`select b.id, b.ota_reservation_code, b.arrival_date::text, b.departure_date::text, b.status, b.currency,
              (select rt.title from booking_room br join room_type rt on rt.id = br.room_type_id where br.booking_id = b.id limit 1) as room_type,
              (select u.name from booking_room br join unit u on u.id = br.assigned_unit_id where br.booking_id = b.id limit 1) as unit,
              (select count(*)::int from booking b2 where b2.guest_id in (${rowsOfPersonSql(sql`b.guest_id`)}) and b2.id <> b.id and b2.status <> 'cancelled' and not ${nobodyCameSql("b2")}) as previous_stays,
              ${ARRIVAL_HOUR} as arrival_hour, ${SEALED_WISHES} as wishes
            from booking b where b.id = ${row.bookingId}`,
      );
      if (b)
        booking = {
          id: b.id,
          otaReservationCode: b.ota_reservation_code,
          arrivalDate: b.arrival_date,
          departureDate: b.departure_date,
          status: b.status,
          stayStates: row.stayStates,
          currency: b.currency,
          roomType: b.room_type,
          unit: b.unit,
          previousStays: b.previous_stays,
          arrivalHour: b.arrival_hour,
          wishes: await openWishes(this.crypto, b.wishes),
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
    const { read, stored } = await this.unanswered(threadId);
    await this.tx.execute(sql`
      update message_thread t set triage = ${JSON.stringify(stored)}::jsonb, answer_needed = ${read.answerNeeded},
        automation_handover = automation_handover or (${read.answerNeeded} and exists (
          select 1 from message m where m.thread_id = t.id and m.author_type = 'automation' and m.kind = 'guest_message'))
      where t.id = ${threadId}`);
    await this.tx.execute(sql`
      update message set delivery_state = 'held' where thread_id = ${threadId} and delivery_state = 'scheduled' and hold_if_reply`);
  }

  /**
   * What the guest wrote and sent since the last answer; the last twenty messages are plenty. Read
   * with what stood before it: the language they wrote in then, and whether we had asked something,
   * because "yes, thank you" is an answer to that and no goodbye.
   */
  private async unanswered(threadId: string): Promise<{ read: Triage; stored: StoredTriage }> {
    const [was] = await rawRows<{
      language: string | null;
      booked: string | null;
      since: string | null;
      answer: string | null;
    }>(
      this.tx,
      sql`select t.triage ->> 'language' as language, t.guest_language as booked, greatest(t.erased_at, a.sent_at)::text as since, a.body_enc as answer
          from message_thread t left join lateral (
            select o.sent_at, o.body_enc from message o where o.thread_id = t.id and o.kind = 'guest_message' and o.direction = 'outbound'
              and o.delivery_state not in ('scheduled', 'held') and not ${NOTICE_O}
            order by o.sent_at desc, o.created_at desc limit 1) a on true
          where t.id = ${threadId}`,
    );
    const rows = await rawRows<{ body_enc: string; files: boolean }>(
      this.tx,
      sql`select x.body_enc, exists (select 1 from attachment a where a.message_id = x.id) as files from (
            select m.id, m.body_enc, m.sent_at, m.created_at from message m
            where m.thread_id = ${threadId} and m.kind = 'guest_message' and m.direction = 'inbound' and m.author_type = 'guest'
              and m.sent_at > coalesce(${was?.since ?? null}::timestamptz, '-infinity')
            order by m.sent_at desc, m.created_at desc limit 20) x
          order by x.sent_at asc, x.created_at asc`,
    );
    const said: string[] = [];
    for (const r of rows) said.push(await this.crypto.open(r.body_enc));
    const read = triage(said, {
      files: rows.some((r) => r.files),
      before: was?.language ?? was?.booked ?? null,
      asked: was?.answer ? asksSomething(await this.crypto.open(was.answer)) : false,
    });
    return { read, stored: storedTriage(read, was?.language) };
  }

  /** Waiting threads read with an older word list, or never: the worker brings them up to date. */
  refreshTriage(limit = 200): Promise<number> {
    return this.readAgain(sql`coalesce((t.triage->>'v')::int, 0) < ${TRIAGE_VERSION}`, limit);
  }

  /** The latest of these conversations that wait for us, read as if they had just come in. */
  private async readAgain(which: SQL, limit: number): Promise<number> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select t.id from message_thread t
          where t.org_id = ${this.orgId} and t.state = 'open' and t.last_inbound_at is not null
            and (t.last_outbound_at is null or t.last_outbound_at < t.last_inbound_at) and ${which}
          order by t.last_inbound_at desc limit ${limit}`,
    );
    for (const r of rows) {
      const { read, stored } = await this.unanswered(r.id);
      await this.tx.execute(sql`
        update message_thread set triage = ${JSON.stringify(stored)}::jsonb, answer_needed = ${read.answerNeeded} where id = ${r.id}`);
    }
    return rows.length;
  }

  /** How this property answers by itself: the house answers it gave once, and automatic answers (§9.2a). */
  async inboxSettings(propertyId: string): Promise<InboxSettings> {
    const [r] = await rawRows<StoredInbox>(
      this.tx,
      sql`select settings -> 'house_answers' as house, settings -> 'auto_answer' as auto from property where id = ${propertyId}`,
    );
    return readInboxSettings(r ?? { house: null, auto: null });
  }

  /** The same for every property at once, with what an answer needs: a published guide (§9.2a). */
  async answerSettings(): Promise<PropertyAnswerSettings[]> {
    const rows = await rawRows<
      StoredInbox & { id: string; title: string; kill: boolean | null; guide: boolean }
    >(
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
      ...readInboxSettings(r),
    }));
  }

  /** One property's answers and automatic answers, given to every other property of the organization. */
  async copyAnswerSettings(fromPropertyId: string, nowIso: string): Promise<number> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update property p set settings = coalesce(p.settings, '{}'::jsonb) || jsonb_build_object(
              'house_answers', coalesce(f.settings -> 'house_answers', '{}'::jsonb),
              'auto_answer', coalesce(f.settings -> 'auto_answer', '{"on": false}'::jsonb) || ${sinceSql(sql`p`, sql`(f.settings -> 'auto_answer' ->> 'on')::boolean`, nowIso)}), updated_at = now()
          from property f
          where f.id = ${fromPropertyId} and f.org_id = ${this.orgId} and p.org_id = f.org_id and p.id <> f.id and p.archived_at is null
          returning p.id`,
    );
    await this.lookAgain(sql`property_id <> ${fromPropertyId}`, nowIso);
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

  /**
   * How a place answers by itself (§9.2b). What guests wrote before it was switched on stays with
   * people, and what waits there at this moment is looked at again.
   */
  async setAutoAnswer(
    propertyId: string,
    v: Omit<AutoAnswer, "since">,
    nowIso: string,
  ): Promise<void> {
    const { on, hours } = v;
    const auto = {
      on,
      minutes: autoAnswerMinutes(v.minutes),
      hours: hoursOf(hours),
      keep: v.keep.filter(isTopic),
    };
    await this.tx.execute(sql`
      update property p set settings = coalesce(p.settings, '{}'::jsonb)
        || jsonb_build_object('auto_answer', ${JSON.stringify(auto)}::jsonb || ${sinceSql(sql`p`, sql`${on}::boolean`, nowIso)}), updated_at = now()
      where p.id = ${propertyId}`);
    await this.lookAgain(sql`property_id = ${propertyId}`, nowIso);
  }

  /** Answers that wait there are looked at again within a minute, by the new rules. */
  private async lookAgain(where: SQL, nowIso: string): Promise<void> {
    await this.tx.execute(
      sql`update auto_answer set due_at = ${nowIso} where org_id = ${this.orgId} and state = 'waiting' and ${where}`,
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

  /**
   * What waits to be carried to a channel and nobody has in hand. Only guest messages can be here:
   * the SQL says so and `assertSendable` says so again in the job.
   */
  async queuedOutbound(nowIso: string, limit = 100): Promise<QueuedOutbound[]> {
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
            and (m.sending_since is null or m.sending_since < ${nowIso}::timestamptz - ${LEFT_IN_HAND})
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

  /**
   * Take a message in hand right before it is carried: of two deliveries at the same moment only
   * one gets it, and the guest reads it once.
   */
  async takeForDelivery(messageId: string, nowIso: string): Promise<boolean> {
    const rows = await rawRows(
      this.tx,
      sql`update message set sending_since = ${nowIso}::timestamptz where id = ${messageId} and delivery_state = 'queued'
            and (sending_since is null or sending_since < ${nowIso}::timestamptz - ${LEFT_IN_HAND}) returning id`,
    );
    return rows.length === 1;
  }

  async markDelivery(
    messageId: string,
    state: "queued" | "sent" | "failed",
    opts: { providerMessageId?: string; error?: string } = {},
  ): Promise<void> {
    await this.tx.execute(sql`
      update message set delivery_state = ${state}, attempts = attempts + 1,
        provider_message_id = coalesce(${opts.providerMessageId ?? null}, provider_message_id),
        delivery_error = ${opts.error ?? null}, sending_since = null
      where id = ${messageId} and kind = 'guest_message' and delivery_state <> 'sent'`);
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

  async listTemplates(): Promise<MessageTemplate[]> {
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

  // ---- automation (spec 09 §9.5): the messages themselves are in journey.ts -------------------

  /** AUTO-6: the per-property kill switch lives in property settings. */
  async setKillSwitch(propertyId: string, on: boolean): Promise<void> {
    await this.tx.execute(
      sql`update property set settings = settings || jsonb_build_object('automation_kill_switch', ${on}::boolean), updated_at = now() where id = ${propertyId}`,
    );
  }

  async threadForBooking(
    bookingId: string,
  ): Promise<{ id: string; providerThreadId: string; state: string } | null> {
    const [r] = await rawRows<{ id: string; providerThreadId: string; state: string }>(
      this.tx,
      sql`select id, provider_thread_id as "providerThreadId", state from message_thread where booking_id = ${bookingId} order by created_at limit 1`,
    );
    return r ?? null;
  }

  /** A thread addressed to the booking until the provider opens its own (adopted on the next sync). */
  async ensureThreadForBooking(bookingId: string): Promise<string> {
    const existing = await this.threadForBooking(bookingId);
    if (existing) return existing.id;
    const [b] = await rawRows<{
      propertyId: string;
      remote: string;
      otaName: string | null;
      guestId: string | null;
      nameEnc: string | null;
      surnameEnc: string | null;
      language: string | null;
    }>(
      this.tx,
      sql`select b.property_id as "propertyId", b.channex_booking_id as remote, b.ota_name as "otaName", b.guest_id as "guestId",
            g.name_enc as "nameEnc", g.surname_enc as "surnameEnc", g.language
          from booking b left join guest g on g.id = b.guest_id where b.id = ${bookingId}`,
    );
    if (!b) throw new Error("no thread without its booking");
    const name = [
      b.nameEnc ? await this.crypto.open(b.nameEnc) : "",
      b.surnameEnc ? await this.crypto.open(b.surnameEnc) : "",
    ]
      .join(" ")
      .trim();
    const [opened] = await this.tx
      .insert(s.messageThread)
      .values({
        id: Id.next(),
        orgId: this.orgId,
        propertyId: b.propertyId,
        providerThreadId: `booking:${b.remote}`,
        provider: providerCode(b.otaName),
        bookingId,
        guestId: b.guestId,
        kind: "booking",
        state: "open",
        guestNameEnc: name ? await this.crypto.seal(name) : null,
        guestLanguage: b.language,
      })
      .onConflictDoNothing()
      .returning({ id: s.messageThread.id });
    // opened by somebody else in the meantime: theirs is the conversation
    return opened?.id ?? (await this.threadForBooking(bookingId))!.id;
  }

  /** Everything a template can interpolate for a booking (spec 09 §9.3), PII opened here only. */
  async templateContext(
    bookingId: string,
    /** For a look at the text on a page: the door code itself stays covered. */
    { covered = false }: { covered?: boolean } = {},
  ): Promise<TemplateContext | null> {
    const [b] = await rawRows<{
      arrival: string;
      departure: string;
      currency: string;
      code: string | null;
      remote: string;
      propertyId: string;
      nameEnc: string | null;
      surnameEnc: string | null;
      language: string | null;
      unitName: string | null;
      unitAttributes: Record<string, string> | null;
      unitIds: string[];
      way: WayInState;
      checkIn: string | null;
      checkOut: string | null;
    }>(
      this.tx,
      sql`select b.agreed_checkin as "checkIn", b.agreed_checkout as "checkOut", b.arrival_date::text as arrival, b.departure_date::text as departure,
            b.currency, b.ota_reservation_code as code, b.channex_booking_id as remote, b.property_id as "propertyId",
            g.name_enc as "nameEnc", g.surname_enc as "surnameEnc", coalesce(t.triage ->> 'language', t.guest_language, g.language) as language,
            u.name as "unitName", u.attributes as "unitAttributes", ${WAY_IN} as way,
            array(select r.assigned_unit_id from booking_room r where r.booking_id = b.id and r.assigned_unit_id is not null) as "unitIds"
          from booking b
          left join guest g on g.id = b.guest_id
          left join lateral (select guest_language, triage from message_thread where booking_id = b.id order by created_at limit 1) t on true
          left join lateral (select assigned_unit_id from booking_room where booking_id = b.id order by id limit 1) br on true
          left join unit u on u.id = coalesce(br.assigned_unit_id, (select u2.id from unit u2 where u2.property_id = b.property_id and u2.is_system_managed limit 1))
          where b.id = ${bookingId}`,
    );
    if (!b) return null;
    const name = b.nameEnc ? await this.crypto.open(b.nameEnc) : null;
    const surname = b.surnameEnc ? await this.crypto.open(b.surnameEnc) : null;
    const place = await this.placeContext(b.propertyId, b.language, b.unitAttributes ?? {});
    const nights = Math.round((Date.parse(b.departure) - Date.parse(b.arrival)) / 86_400_000);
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
    const door = await doorCodes(this.tx, this.crypto, bookingId, covered);
    const howTo = (await wayInNote(this.tx, b.propertyId, b.unitIds, b.language))?.text;
    return {
      ...place,
      guest: {
        first_name: givenName(name, surname) ?? "",
        ...(surname ? { last_name: surname } : {}),
        ...(b.language ? { language: b.language } : {}),
      },
      booking: {
        arrival: b.arrival,
        departure: b.departure,
        nights,
        // a channel that collects has the nights in its own total; the rest is on our bill
        total: money(owedMinor(sum) + (price.paymentCollect === "ota" ? price.nightsMinor : 0)),
        ...(balance.kind === "due" ? { balance: money(balance.dueMinor) } : {}),
        reference: b.code ?? b.remote,
      },
      unit: {
        ...place.unit,
        ...(b.unitName ? { name: b.unitName } : {}),
        ...(howTo ? { access_instructions: howTo } : {}),
      },
      property: {
        ...place.property,
        // this guest's own hours when others were agreed, else the property's
        ...(b.checkIn ? { check_in_time: b.checkIn.slice(0, 5) } : {}),
        ...(b.checkOut ? { check_out_time: b.checkOut.slice(0, 5) } : {}),
      },
      // half of the codes would leave them standing between two doors
      access: b.way === "told" || b.way === "ready" ? door : {},
      ...(b.way === "met" ? { unneeded: CODE_FIELDS } : {}),
    };
  }

  /** What can be said about a place to somebody who has not booked: an inquiry (spec 09 §9.3). */
  async placeContext(
    propertyId: string,
    language: string | null,
    room: Record<string, string> = {},
    guestName: string | null = null,
  ): Promise<TemplateContext> {
    const [p] = await rawRows<{
      title: string;
      timezone: string;
      address: PostalAddress | null;
      phone: string | null;
      brand: string;
      contact: unknown;
      checkIn: string;
      checkOut: string;
    }>(
      this.tx,
      sql`select p.title, p.timezone, p.address, nullif(p.settings ->> 'contact_phone', '') as phone, o.name as brand, o.settings -> 'guest_contact' as contact,
            coalesce((select check_in_time from policy where property_id = p.id order by id limit 1), ${HOUSE_TIMES.checkIn}) as "checkIn",
            coalesce((select check_out_time from policy where property_id = p.id order by id limit 1), ${HOUSE_TIMES.checkOut}) as "checkOut"
          from property p join organization o on o.id = p.org_id where p.id = ${propertyId}`,
    );
    const contact = parseHostContact(p?.contact);
    // the place's own number where one was set, else the one the host gives all guests
    const phone = p?.phone ?? contact.phone;
    // The guest guide as `{{guide.*}}` (spec 10 §10.6b). Only a published guide feeds a
    // template: GUIDE-1 holds whether the words reach the guest through the portal or a
    // message. The guest's own language first, then the org's fallback.
    const guide: Record<string, string> = {
      ...guestGuideVariables(
        (
          await rawRows<{ locale: string; sections: GuideSection[]; published: boolean }>(
            this.tx,
            sql`select locale, sections, published from property_guide where property_id = ${propertyId}`,
          )
        ).map((g): PropertyGuide => ({
          propertyId,
          locale: g.locale,
          sections: normaliseSections(g.sections),
          published: g.published,
          updatedAt: null,
        })),
        language,
      ),
    };
    // the Wi-Fi is written down in the guide or on the room, and asked for under either name
    const wifi = {
      name: room.wifi_name ?? guide["wifi_name"],
      password: room.wifi_password ?? guide["wifi_password"],
    };
    if (wifi.name) guide["wifi_name"] ??= wifi.name;
    if (wifi.password) guide["wifi_password"] ??= wifi.password;
    return {
      timezone: p?.timezone ?? "UTC",
      guest: {
        first_name: givenName(guestName) ?? "",
        ...(language ? { language } : {}),
      },
      unit: {
        ...(wifi.name ? { wifi_name: wifi.name } : {}),
        ...(wifi.password ? { wifi_password: wifi.password } : {}),
      },
      property: {
        name: p?.title ?? "",
        ...(p?.address ? { address: p.address } : {}),
        check_in_time: (p?.checkIn ?? HOUSE_TIMES.checkIn).slice(0, 5),
        check_out_time: (p?.checkOut ?? HOUSE_TIMES.checkOut).slice(0, 5),
        ...(phone ? { contact_phone: phone } : {}),
      },
      host: { name: contact.signature ?? p?.brand ?? "" },
      ...(Object.keys(guide).length > 0 ? { guide } : {}),
    };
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
    // the stay: by the provider's booking id, else by the OTA's own reservation code; a guest who
    // was moved reviews the listing they booked, not the one they slept in
    const forgotten = sql`(select g.erased_at::text from guest g where g.id = b.guest_id) as forgotten`;
    const [booking] = r.bookingId
      ? await rawRows<{ id: string; forgotten: string | null }>(
          this.tx,
          sql`select b.id, ${forgotten} from booking b where b.org_id = ${this.orgId} and b.channex_booking_id = ${r.bookingId}`,
        )
      : r.otaReservationCode
        ? await rawRows<{ id: string; forgotten: string | null }>(
            this.tx,
            sql`select b.id, ${forgotten} from booking b where b.ota_reservation_code = ${r.otaReservationCode} and (b.property_id = ${propertyId}
                or exists (select 1 from stay_move m join room_type rt on rt.id = m.from_room_type_id where m.booking_id = b.id and rt.property_id = ${propertyId})) limit 1`,
          )
        : [];
    const receivedAt = r.receivedAt ?? r.insertedAt;
    // of a guest who was forgotten only the score is kept (GST-6)
    const erasedAt = booking?.forgotten ?? null;
    const expired =
      r.replyExpiresAt !== undefined && Date.parse(r.replyExpiresAt) < Date.parse(nowIso);
    const canRespond = (r.canRespond ?? true) && !expired && !erasedAt;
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
        body: erasedAt ? "" : r.text,
        guestNameEnc: r.guestName && !erasedAt ? await this.crypto.seal(r.guestName) : null,
        erasedAt,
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
          body: sql`case when ${s.review.erasedAt} is null then ${r.text} else '' end`,
          rating: Math.max(0, Math.min(10, Math.round(r.rating))),
          canRespond: sql`${canRespond} and ${s.review.erasedAt} is null`,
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
      erased: boolean;
    }>(
      this.tx,
      sql`select r.id, r.property_id, p.title as property_title, r.ota, r.rating, r.body, r.guest_name_enc, r.inserted_at::text, r.received_at::text, r.can_respond, r.hidden,
            r.response_state, r.response_due_at::text, r.booking_id, rr.body as resp_body, rr.delivery_state as resp_state, rr.sent_at::text as resp_sent_at,
            r.guest_review, r.guest_review_state, r.guest_reviewed_at::text, r.erased_at is not null as erased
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
        guestName: r.guest_name_enc ? await this.crypto.open(r.guest_name_enc) : "",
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
        erased: r.erased,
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

  /** Once it is there it is there: a second try that failed changes nothing about it. */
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
      .where(
        and(
          eq(s.review.orgId, this.orgId),
          eq(s.review.id, id),
          state === "sent" ? undefined : eq(s.review.guestReviewState, "queued"),
        ),
      );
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

  /** As above: "sent" stays, whatever a second try says. */
  async markReviewResponse(
    id: string,
    state: "queued" | "sent" | "failed",
    error?: string,
  ): Promise<void> {
    const rows = await rawRows(
      this.tx,
      sql`update review_response set delivery_state = ${state}, attempts = attempts + 1, delivery_error = ${error ?? null},
            sent_at = case when ${state === "sent"} then now() else sent_at end
          where id = ${id} and (delivery_state = 'queued' or ${state === "sent"}) returning id`,
    );
    if (rows.length === 0) return;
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
    const [booking] = e.bookingId
      ? await rawRows<{ id: string; property_id: string; forgotten: number | null }>(
          this.tx,
          sql`select b.id, b.property_id, (select ${epochMs(sql`g.erased_at`)} from guest g where g.id = b.guest_id) as forgotten
              from booking b where b.org_id = ${this.orgId} and b.channex_booking_id = ${e.bookingId}`,
        )
      : [];
    const [thread] = e.threadId
      ? await rawRows<{ id: string; booking_id: string | null; forgotten: number | null }>(
          this.tx,
          sql`select id, booking_id, ${epochMs(sql`erased_at`)} as forgotten from message_thread where property_id in (${propertyId}, ${booking?.property_id ?? propertyId}) and provider_thread_id = ${e.threadId} limit 1`,
        )
      : [];
    const respondBy = requestDeadline(e);
    const remoteState = e.resolved ? requestOutcome(e.resolution ?? e.status) : "open";
    const undecided = sql`${s.bookingRequest.state} in ('open', 'expired')`;
    const { guestName, ...details } = e.details;
    // a request from before its guest was forgotten comes without their name (GST-6)
    const forgotten = Math.max(thread?.forgotten ?? 0, booking?.forgotten ?? 0);
    const named = guestName && !(utcMs(e.insertedAt) <= forgotten);
    const guestNameEnc = named ? await this.crypto.seal(guestName) : null;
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
        details,
        guestNameEnc,
        resolution: e.resolved ? { remote: e.resolution ?? e.status ?? null } : null,
        resolvedAt: e.resolved ? nowIso : null,
        respondBy,
        providerInsertedAt: e.insertedAt,
      })
      .onConflictDoUpdate({
        target: [s.bookingRequest.propertyId, s.bookingRequest.providerEventId],
        set: {
          details,
          ...(guestNameEnc ? { guestNameEnc } : {}),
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

  /** Requests that still carry their guest's name in the open, with it sealed: at most `limit`. */
  async sealOldRequests(limit: number): Promise<number> {
    const old = await rawRows<{ id: string; name: string }>(
      this.tx,
      sql`select id, details->>'guestName' as name from booking_request where details ? 'guestName' limit ${limit} for update skip locked`,
    );
    for (const r of old)
      await this.tx.execute(
        sql`update booking_request set details = details - 'guestName', guest_name_enc = ${await this.crypto.seal(r.name)} where id = ${r.id}`,
      );
    return old.length;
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
        // one from before names were sealed, until the night job has been there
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
