import {
  AUTOPILOT_MODES,
  AUTOPILOT_TOPICS,
  DEFAULT_AUTOPILOT,
  Id,
  normaliseSections,
  type AnswerPart,
  type AutopilotDecision,
  type AutopilotMessage,
  type AutopilotMode,
  type AutopilotProperty,
  type AutopilotSettings,
  type AutopilotThread,
  type AutopilotTopic,
  type Crypto,
  type GuideSection,
  type HoldKind,
  type HoldReason,
  type Reading,
  type StayOfferSettings,
} from "@pms/core";
import { eq, sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { AGREED_TIME, DrizzleStayExtraRepository } from "./upsells.js";

export type AutopilotState =
  "waiting" | "ready" | "held" | "sent" | "used" | "stopped" | "passed" | "closed";

const offeredHours = (s: StayOfferSettings) => ({
  early_check_in: s.early.mode !== "off",
  late_check_out: s.late.mode !== "off",
});

/** What a decision is still good for: a person may act on it, or it may still go out. */
export const OPEN_STATES: readonly AutopilotState[] = ["waiting", "ready", "held"];

export interface AutopilotScope {
  /** The row for every property without its own. */
  portfolio: AutopilotSettings;
  own: ReadonlyMap<string, AutopilotSettings>;
  updatedAt: string | null;
}

export interface AutopilotPropertyRow extends AutopilotProperty {
  id: string;
  title: string;
  /** AUTO-6: nothing automatic goes out while it is on. */
  killSwitch: boolean;
}

export interface AutopilotThreadRow extends AutopilotThread {
  provider: string;
  bookingId: string | null;
  state: string;
}

export interface AutopilotDecisionRow {
  id: string;
  propertyId: string;
  threadId: string;
  messageId: string;
  action: AutopilotDecision["action"];
  state: AutopilotState;
  reason: HoldKind | null;
  topics: string[];
  missing: string[];
  language: string | null;
  partial: boolean;
  sendAfter: string | null;
  sentMessageId: string | null;
  issueId: string | null;
  edited: boolean | null;
  verdict: "right" | "wrong" | null;
  settledAt: string | null;
  settledByName: string | null;
  createdAt: string;
}

/** The sealed part of a decision, opened: the guest's words and the answer. */
export interface AutopilotDecisionDetail extends AutopilotDecisionRow {
  reasons: HoldReason[];
  readings: Reading[];
  parts: AnswerPart[];
  draft: string | null;
}

export interface AutopilotLogRow extends AutopilotDecisionDetail {
  propertyTitle: string;
  guestName: string | null;
  /** What the guest wrote; empty when it was only a picture. */
  message: string;
}

export interface AutopilotStats {
  byState: Record<AutopilotState, number>;
  /** Why messages were left to a person, most frequent first. */
  reasons: Array<{ reason: HoldKind; count: number }>;
  /** Asked and written nowhere, most asked first. */
  missing: Array<{ key: string; count: number; propertyIds: string[] }>;
  wrong: number;
  /** The last drafts people sent: how many went out as written. */
  drafts: { used: number; unchanged: number };
}

interface DecisionRaw {
  id: string;
  property_id: string;
  thread_id: string;
  message_id: string;
  action: AutopilotDecision["action"];
  state: AutopilotState;
  reason: HoldKind | null;
  topics: string[];
  missing: string[];
  language: string | null;
  partial: boolean;
  detail_enc: string;
  draft_enc: string | null;
  send_after: string | null;
  sent_message_id: string | null;
  issue_id: string | null;
  edited: boolean | null;
  verdict: "right" | "wrong" | null;
  settled_at: string | null;
  settled_by_name: string | null;
  created_at: string;
}

const DECISION = sql`d.id, d.property_id, d.thread_id, d.message_id, d.action, d.state, d.reason, d.topics, d.missing,
  d.language, d.partial, d.detail_enc, d.draft_enc, d.send_after::text, d.sent_message_id, d.issue_id, d.edited, d.verdict,
  d.settled_at::text, (select u.name from "user" u where u.id = d.settled_by) as settled_by_name, d.created_at::text`;

const decisionRow = (r: DecisionRaw): AutopilotDecisionRow => ({
  id: r.id,
  propertyId: r.property_id,
  threadId: r.thread_id,
  messageId: r.message_id,
  action: r.action,
  state: r.state,
  reason: r.reason,
  topics: r.topics,
  missing: r.missing,
  language: r.language,
  partial: r.partial,
  sendAfter: r.send_after,
  sentMessageId: r.sent_message_id,
  issueId: r.issue_id,
  edited: r.edited,
  verdict: r.verdict,
  settledAt: r.settled_at,
  settledByName: r.settled_by_name,
  createdAt: r.created_at,
});

const uuids = (ids: readonly string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;

const squeeze = (text: string): string => text.replace(/\s+/gu, " ").trim();

/** The last answer on a thread `t`, whoever gave it: holding messages and failed ones answer nothing. */
const ANSWERED_SINCE = (at: ReturnType<typeof sql>) =>
  sql`exists (select 1 from message o where o.thread_id = t.id and o.kind = 'guest_message' and o.direction = 'outbound'
      and not o.is_holding and o.delivery_state is distinct from 'failed' and o.sent_at >= ${at})`;

/** The inbox autopilot's settings, facts and log (spec 09 §9.11). */
export class DrizzleAutopilotRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  // ---- settings ------------------------------------------------------------------------------

  async settings(): Promise<AutopilotScope> {
    const rows = await this.tx
      .select()
      .from(s.autopilotSettings)
      .where(eq(s.autopilotSettings.orgId, this.orgId));
    const read = (r: (typeof rows)[number]): AutopilotSettings => ({
      mode: AUTOPILOT_MODES.find((m) => m === r.mode) ?? "off",
      topics: AUTOPILOT_TOPICS.filter((t) => r.topics.includes(t)),
      hours: r.onlyFrom && r.onlyTo ? { from: r.onlyFrom, to: r.onlyTo } : null,
      waitMinutes: r.waitMinutes,
      openIssues: r.openIssues,
      acknowledge: r.acknowledge,
      otherLanguage: r.otherLanguage,
      signature: r.signature,
    });
    const portfolio = rows.find((r) => r.propertyId === null);
    return {
      portfolio: portfolio ? read(portfolio) : DEFAULT_AUTOPILOT,
      own: new Map(rows.flatMap((r) => (r.propertyId ? [[r.propertyId, read(r)] as const] : []))),
      updatedAt: rows.map((r) => r.updatedAt).sort((a, b) => b.localeCompare(a))[0] ?? null,
    };
  }

  async saveSettings(
    propertyId: string | null,
    settings: AutopilotSettings,
    userId: string | null,
  ): Promise<void> {
    const values = {
      mode: settings.mode,
      topics: [...settings.topics],
      onlyFrom: settings.hours?.from ?? null,
      onlyTo: settings.hours?.to ?? null,
      waitMinutes: settings.waitMinutes,
      openIssues: settings.openIssues,
      acknowledge: settings.acknowledge,
      otherLanguage: settings.otherLanguage,
      signature: settings.signature,
      updatedBy: userId,
      updatedAt: sql`now()`,
    };
    await this.tx
      .insert(s.autopilotSettings)
      .values({ id: Id.next(), orgId: this.orgId, propertyId, ...values })
      .onConflictDoUpdate({
        target: [s.autopilotSettings.orgId, s.autopilotSettings.propertyId],
        set: values,
      });
  }

  /** The property follows the portfolio again. */
  async clearSettings(propertyId: string): Promise<void> {
    await this.tx.execute(
      sql`delete from autopilot_settings where org_id = ${this.orgId} and property_id = ${propertyId}`,
    );
  }

  // ---- what a decision is made from ------------------------------------------------------------

  async properties(): Promise<Map<string, AutopilotPropertyRow>> {
    const rows = await rawRows<{
      id: string;
      title: string;
      timezone: string;
      address: Record<string, string> | null;
      amenities: unknown;
      kill: boolean | null;
      check_in: string | null;
      check_out: string | null;
      reveal_hours: number;
    }>(
      this.tx,
      sql`select p.id, p.title, p.timezone, p.address, p.settings->'content'->'amenities' as amenities,
            (p.settings->>'automation_kill_switch')::boolean as kill, pol.check_in_time as check_in, pol.check_out_time as check_out,
            coalesce((select e.access_reveal_hours from booking_engine_settings e where e.property_id = p.id), 24)::int as reveal_hours
          from property p
          left join lateral (select check_in_time, check_out_time from policy where property_id = p.id order by id limit 1) pol on true
          where p.org_id = ${this.orgId} and p.archived_at is null order by p.title`,
    );
    const offers = await new DrizzleStayExtraRepository(this.tx, this.orgId, this.crypto).scope();
    const guides = await rawRows<{
      property_id: string;
      locale: string;
      sections: GuideSection[];
      published: boolean;
      updated_at: string;
    }>(
      this.tx,
      sql`select property_id, locale, sections, published, updated_at::text from property_guide where org_id = ${this.orgId}`,
    );
    return new Map(
      rows.map((r) => {
        const { street, postcode, city } = r.address ?? {};
        const town = [postcode, city].filter(Boolean).join(" ");
        return [
          r.id,
          {
            id: r.id,
            title: r.title,
            timezone: r.timezone,
            killSwitch: r.kill === true,
            checkInTime: r.check_in,
            checkOutTime: r.check_out,
            // a town is not an address anybody can find the door with
            address: street ? [street, town].filter(Boolean).join(", ") : null,
            amenities: Array.isArray(r.amenities)
              ? r.amenities.filter((a): a is string => typeof a === "string")
              : [],
            guides: guides
              .filter((g) => g.property_id === r.id)
              .map((g) => ({
                propertyId: g.property_id,
                locale: g.locale,
                sections: normaliseSections(g.sections),
                published: g.published,
                updatedAt: g.updated_at,
              })),
            offers: offeredHours(offers.own.get(r.id) ?? offers.portfolio),
            revealHours: r.reveal_hours,
          },
        ];
      }),
    );
  }

  /** Conversations with a guest message nobody has answered and no decision about it yet. */
  async threadsToRead(sinceIso: string, propertyIds: readonly string[]): Promise<string[]> {
    if (propertyIds.length === 0) return [];
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select t.id from message_thread t
          join lateral (select m.id, m.sent_at from message m where m.thread_id = t.id and m.kind = 'guest_message'
            and m.direction = 'inbound' and m.author_type = 'guest' order by m.sent_at desc, m.created_at desc limit 1) last on true
          where t.org_id = ${this.orgId} and t.state = 'open' and t.last_inbound_at >= ${sinceIso}
            and t.property_id = any(${uuids(propertyIds)}) and last.sent_at >= ${sinceIso}
            and not exists (select 1 from autopilot_decision d where d.message_id = last.id)
            and not ${ANSWERED_SINCE(sql`last.sent_at`)}
          order by last.sent_at limit 200`,
    );
    return rows.map((r) => r.id);
  }

  /** Conversations in which a guest wrote since then: what the look-back plays through. */
  async threadsSince(sinceIso: string, limit = 400): Promise<string[]> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select id from message_thread where org_id = ${this.orgId} and last_inbound_at >= ${sinceIso}
          order by last_inbound_at desc limit ${limit}`,
    );
    return rows.map((r) => r.id);
  }

  async threads(ids: readonly string[]): Promise<AutopilotThreadRow[]> {
    if (ids.length === 0) return [];
    const list = uuids(ids);
    const threads = await rawRows<{
      id: string;
      property_id: string;
      provider: string;
      state: string;
      booking_id: string | null;
      guest_name_enc: string | null;
      guest_language: string | null;
      paused_until: string | null;
      arrival_date: string | null;
      departure_date: string | null;
      status: string | null;
      guests: number | null;
      code_enc: string | null;
      valid_from: string | null;
      valid_to: string | null;
      check_in: string | null;
      check_out: string | null;
    }>(
      this.tx,
      sql`select t.id, t.property_id, t.provider, t.state, t.booking_id, t.guest_name_enc,
            coalesce(t.guest_language, g.language) as guest_language, t.autopilot_paused_until::text as paused_until,
            b.arrival_date::text, b.departure_date::text, b.status,
            (select sum(coalesce((br.occupancy->>'adults')::int, 0) + coalesce((br.occupancy->>'children')::int, 0))
              from booking_room br where br.booking_id = b.id)::int as guests,
            ac.value_enc as code_enc, ac.valid_from::text, ac.valid_to::text,
            ${AGREED_TIME("early_check_in", sql`b.id`, sql`b.arrival_date`)} as check_in,
            ${AGREED_TIME("late_check_out", sql`b.id`, sql`b.departure_date`)} as check_out
          from message_thread t
          left join booking b on b.id = t.booking_id
          left join guest g on g.id = t.guest_id
          left join lateral (select value_enc, valid_from, valid_to from access_credential a
            where a.booking_id = b.id and a.revoked_at is null order by issued_at desc limit 1) ac on true
          where t.id = any(${list})`,
    );
    const messages = await rawRows<{
      id: string;
      thread_id: string;
      direction: "inbound" | "outbound";
      author_type: string;
      body_enc: string;
      sent_at: string;
      is_holding: boolean;
      has_files: boolean;
    }>(
      this.tx,
      sql`select m.id, m.thread_id, m.direction, m.author_type, m.body_enc, m.sent_at::text, m.is_holding,
            exists (select 1 from attachment a where a.message_id = m.id) as has_files
          from message m where m.thread_id = any(${list}) and m.kind = 'guest_message' and m.author_type <> 'system'
            and m.delivery_state is distinct from 'failed'
          order by m.sent_at, m.created_at`,
    );
    const sent = await rawRows<{ thread_id: string; topics: string[]; at: string }>(
      this.tx,
      sql`select thread_id, topics, coalesce(settled_at, created_at)::text as at from autopilot_decision
          where thread_id = any(${list}) and state = 'sent'`,
    );
    const byThread = new Map<string, AutopilotMessage[]>(ids.map((id) => [id, []]));
    for (const m of messages) {
      byThread.get(m.thread_id)?.push({
        id: m.id,
        from:
          m.direction === "inbound" ? "guest" : m.author_type === "staff" ? "staff" : "automation",
        text: await this.crypto.open(m.body_enc),
        sentAt: new Date(m.sent_at).toISOString(),
        hasFiles: m.has_files,
        holding: m.is_holding,
      });
    }
    const out: AutopilotThreadRow[] = [];
    for (const t of threads) {
      out.push({
        id: t.id,
        propertyId: t.property_id,
        provider: t.provider,
        state: t.state,
        bookingId: t.booking_id,
        guestName: t.guest_name_enc ? await this.crypto.open(t.guest_name_enc) : null,
        guestLanguage: t.guest_language,
        pausedUntil: t.paused_until,
        stay:
          t.arrival_date && t.departure_date
            ? {
                arrivalDate: t.arrival_date,
                departureDate: t.departure_date,
                guests: t.guests ?? 1,
                cancelled: t.status === "cancelled",
              }
            : null,
        access: t.valid_from
          ? {
              code: t.code_enc ? await this.crypto.open(t.code_enc) : null,
              validFrom: new Date(t.valid_from).toISOString(),
              validTo: t.valid_to ? new Date(t.valid_to).toISOString() : null,
            }
          : null,
        times: { checkIn: t.check_in, checkOut: t.check_out },
        messages: byThread.get(t.id) ?? [],
        sent: sent
          .filter((x) => x.thread_id === t.id)
          .map((x) => ({ topics: x.topics, at: new Date(x.at).toISOString() })),
      });
    }
    return out;
  }

  // ---- the log -----------------------------------------------------------------------------------

  /**
   * Writes a decision down, once for each message: `null` when another run was first. The
   * decisions before it in the conversation are settled, because this one read everything
   * that is still unanswered.
   */
  async record(d: {
    threadId: string;
    propertyId: string;
    messageId: string;
    decision: AutopilotDecision;
    topics: readonly string[];
    state: AutopilotState;
    sendAfter: string | null;
    nowIso: string;
  }): Promise<string | null> {
    const { decision } = d;
    const rows = await this.tx
      .insert(s.autopilotDecision)
      .values({
        id: Id.next(),
        orgId: this.orgId,
        propertyId: d.propertyId,
        threadId: d.threadId,
        messageId: d.messageId,
        action: decision.action,
        state: d.state,
        reason: decision.reasons[0]?.kind ?? null,
        topics: [...d.topics],
        missing: decision.missing.map((m) => (m.subject ? `${m.topic}:${m.subject}` : m.topic)),
        language: decision.language,
        partial: decision.partial,
        detailEnc: await this.crypto.seal(
          JSON.stringify({
            reasons: decision.reasons,
            readings: decision.readings,
            parts: decision.parts,
          }),
        ),
        draftEnc: decision.draft === null ? null : await this.crypto.seal(decision.draft),
        sendAfter: d.sendAfter,
        settledAt: d.state === "closed" ? d.nowIso : null,
        createdAt: d.nowIso,
      })
      .onConflictDoNothing({ target: [s.autopilotDecision.messageId] })
      .returning({ id: s.autopilotDecision.id });
    const id = rows[0]?.id ?? null;
    if (id) {
      await this.tx.execute(
        sql`update autopilot_decision set state = 'passed', settled_at = ${d.nowIso}
            where thread_id = ${d.threadId} and id <> ${id} and state in ('waiting', 'ready', 'held')`,
      );
    }
    return id;
  }

  /** Answers whose waiting time is over. */
  async due(
    nowIso: string,
  ): Promise<
    Array<{ id: string; threadId: string; propertyId: string; messageId: string; draft: string }>
  > {
    const rows = await rawRows<{
      id: string;
      thread_id: string;
      property_id: string;
      message_id: string;
      draft_enc: string;
    }>(
      this.tx,
      sql`select id, thread_id, property_id, message_id, draft_enc from autopilot_decision
          where org_id = ${this.orgId} and state = 'waiting' and send_after <= ${nowIso} and draft_enc is not null
          order by send_after limit 200`,
    );
    const out = [];
    for (const r of rows) {
      out.push({
        id: r.id,
        threadId: r.thread_id,
        propertyId: r.property_id,
        messageId: r.message_id,
        draft: await this.crypto.open(r.draft_enc),
      });
    }
    return out;
  }

  /** Settles decisions that something else has overtaken: a reply from anywhere, a closed thread. */
  async settleOvertaken(nowIso: string): Promise<void> {
    await this.tx.execute(
      sql`update autopilot_decision d set state = 'passed', settled_at = ${nowIso}
          from message_thread t, message m
          where t.id = d.thread_id and m.id = d.message_id and d.org_id = ${this.orgId}
            and d.state in ('waiting', 'ready', 'held')
            and (t.state <> 'open' or ${ANSWERED_SINCE(sql`m.sent_at`)})`,
    );
  }

  /** Moves a decision on, once: `false` when it was no longer in one of the states expected. */
  async settle(
    id: string,
    from: readonly AutopilotState[],
    to: AutopilotState,
    more: {
      nowIso: string;
      by?: string | null;
      sentMessageId?: string | null;
      edited?: boolean | null;
    },
  ): Promise<boolean> {
    // a draft that waits for a person is not settled yet
    const settled = OPEN_STATES.includes(to) ? null : more.nowIso;
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update autopilot_decision set state = ${to}, settled_at = ${settled}, settled_by = ${more.by ?? null},
            sent_message_id = coalesce(${more.sentMessageId ?? null}::uuid, sent_message_id), edited = coalesce(${more.edited ?? null}::boolean, edited)
          where id = ${id} and org_id = ${this.orgId} and state in (${sql.join(
            from.map((f) => sql`${f}`),
            sql`, `,
          )}) returning id`,
    );
    return rows.length === 1;
  }

  /** The facts moved while the answer waited: the log shows what really went out. */
  async setDraft(id: string, draft: string): Promise<void> {
    await this.tx.execute(
      sql`update autopilot_decision set draft_enc = ${await this.crypto.seal(draft)} where id = ${id} and org_id = ${this.orgId}`,
    );
  }

  /** After a claim: the message that carried the answer. */
  async setSentMessage(id: string, messageId: string): Promise<void> {
    await this.tx.execute(
      sql`update autopilot_decision set sent_message_id = ${messageId} where id = ${id} and org_id = ${this.orgId}`,
    );
  }

  async setIssue(id: string, issueId: string): Promise<void> {
    await this.tx.execute(
      sql`update autopilot_decision set issue_id = ${issueId} where id = ${id} and org_id = ${this.orgId}`,
    );
  }

  async setVerdict(id: string, verdict: "right" | "wrong"): Promise<boolean> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update autopilot_decision set verdict = ${verdict} where id = ${id} and org_id = ${this.orgId} and state in ('sent', 'closed') returning id`,
    );
    return rows.length === 1;
  }

  /**
   * A person answered. The open decision becomes `used` when they sent its draft, changed or
   * not, and `passed` when they wrote something else.
   */
  async settleByReply(
    threadId: string,
    reply: {
      body: string;
      messageId: string;
      by: string | null;
      nowIso: string;
      /** The decision whose draft was in the composer. */
      draftOf?: string | null;
    },
  ): Promise<void> {
    const rows = await rawRows<{ id: string; draft_enc: string | null }>(
      this.tx,
      sql`select id, draft_enc from autopilot_decision where thread_id = ${threadId} and state in ('waiting', 'ready', 'held')`,
    );
    for (const r of rows) {
      const same =
        r.draft_enc !== null &&
        squeeze(await this.crypto.open(r.draft_enc)) === squeeze(reply.body);
      const used = same || reply.draftOf === r.id;
      await this.settle(r.id, OPEN_STATES, used ? "used" : "passed", {
        nowIso: reply.nowIso,
        by: reply.by,
        ...(used ? { sentMessageId: reply.messageId, edited: !same } : {}),
      });
    }
  }

  private async openDecision(r: DecisionRaw): Promise<AutopilotDecisionDetail> {
    const detail = JSON.parse(await this.crypto.open(r.detail_enc)) as Pick<
      AutopilotDecisionDetail,
      "reasons" | "readings" | "parts"
    >;
    return {
      ...decisionRow(r),
      ...detail,
      draft: r.draft_enc ? await this.crypto.open(r.draft_enc) : null,
    };
  }

  /** Every decision of a conversation, oldest first. */
  async forThread(threadId: string): Promise<AutopilotDecisionDetail[]> {
    const rows = await rawRows<DecisionRaw>(
      this.tx,
      sql`select ${DECISION} from autopilot_decision d where d.thread_id = ${threadId} and d.org_id = ${this.orgId} order by d.created_at`,
    );
    const out = [];
    for (const r of rows) out.push(await this.openDecision(r));
    return out;
  }

  async get(id: string): Promise<AutopilotDecisionDetail | null> {
    const [r] = await rawRows<DecisionRaw>(
      this.tx,
      sql`select ${DECISION} from autopilot_decision d where d.id = ${id} and d.org_id = ${this.orgId}`,
    );
    return r ? this.openDecision(r) : null;
  }

  /** The open decision of each of these conversations, for the chips in the list. */
  async openStates(threadIds: readonly string[]): Promise<Map<string, AutopilotState>> {
    if (threadIds.length === 0) return new Map();
    const rows = await rawRows<{ thread_id: string; state: AutopilotState }>(
      this.tx,
      sql`select thread_id, state from autopilot_decision where org_id = ${this.orgId}
          and thread_id = any(${uuids(threadIds)}) and state in ('waiting', 'ready')`,
    );
    return new Map(rows.map((r) => [r.thread_id, r.state]));
  }

  async log(f: { sinceIso: string; limit?: number }): Promise<AutopilotLogRow[]> {
    const rows = await rawRows<
      DecisionRaw & { property_title: string; guest_name_enc: string | null; body_enc: string }
    >(
      this.tx,
      sql`select ${DECISION}, p.title as property_title, t.guest_name_enc, m.body_enc
          from autopilot_decision d join property p on p.id = d.property_id join message_thread t on t.id = d.thread_id
            join message m on m.id = d.message_id
          where d.org_id = ${this.orgId} and d.created_at >= ${f.sinceIso} order by d.created_at desc limit ${f.limit ?? 50}`,
    );
    const out = [];
    for (const r of rows) {
      out.push({
        ...(await this.openDecision(r)),
        propertyTitle: r.property_title,
        guestName: r.guest_name_enc ? await this.crypto.open(r.guest_name_enc) : null,
        message: await this.crypto.open(r.body_enc),
      });
    }
    return out;
  }

  async stats(sinceIso: string): Promise<AutopilotStats> {
    const states = await rawRows<{ state: AutopilotState; n: number; wrong: number }>(
      this.tx,
      sql`select state, count(*)::int as n, count(*) filter (where verdict = 'wrong')::int as wrong
          from autopilot_decision where org_id = ${this.orgId} and created_at >= ${sinceIso} group by state`,
    );
    const reasons = await rawRows<{ reason: HoldKind; n: number }>(
      this.tx,
      sql`select reason, count(*)::int as n from autopilot_decision
          where org_id = ${this.orgId} and created_at >= ${sinceIso} and reason is not null
          group by reason order by n desc, reason`,
    );
    const missing = await rawRows<{ key: string; n: number; ids: string[] }>(
      this.tx,
      sql`select k.key, count(*)::int as n, array_agg(distinct d.property_id::text) as ids
          from autopilot_decision d cross join lateral jsonb_array_elements_text(d.missing) as k(key)
          where d.org_id = ${this.orgId} and d.created_at >= ${sinceIso} group by k.key order by n desc, k.key limit 30`,
    );
    const drafts = await rawRows<{ edited: boolean }>(
      this.tx,
      sql`select edited from autopilot_decision where org_id = ${this.orgId} and state = 'used' and edited is not null
          order by settled_at desc limit 15`,
    );
    const count = (state: AutopilotState) => states.find((r) => r.state === state)?.n ?? 0;
    return {
      byState: {
        waiting: count("waiting"),
        ready: count("ready"),
        held: count("held"),
        sent: count("sent"),
        used: count("used"),
        stopped: count("stopped"),
        passed: count("passed"),
        closed: count("closed"),
      },
      reasons: reasons.map((r) => ({ reason: r.reason, count: r.n })),
      missing: missing.map((r) => ({ key: r.key, count: r.n, propertyIds: r.ids })),
      wrong: states.reduce((n, r) => n + r.wrong, 0),
      drafts: { used: drafts.length, unchanged: drafts.filter((d) => !d.edited).length },
    };
  }

  // ---- what a decision changes elsewhere -----------------------------------------------------------

  async pause(threadId: string, untilIso: string | null): Promise<void> {
    await this.tx.execute(
      sql`update message_thread set autopilot_paused_until = ${untilIso}, updated_at = now() where id = ${threadId} and org_id = ${this.orgId}`,
    );
    if (untilIso) {
      await this.tx.execute(
        sql`update autopilot_decision set state = 'ready' where thread_id = ${threadId} and state = 'waiting'`,
      );
    }
  }

  async pausedUntil(threadId: string): Promise<string | null> {
    const [r] = await rawRows<{ until: string | null }>(
      this.tx,
      sql`select autopilot_paused_until::text as until from message_thread where id = ${threadId} and org_id = ${this.orgId}`,
    );
    return r?.until ?? null;
  }

  /** "We arrive at 23:00", unless the guest has filled it in themselves. */
  async noteArrivalTime(bookingId: string, time: string): Promise<void> {
    await this.tx.execute(
      sql`insert into pre_checkin (booking_id, org_id, arrival_time) values (${bookingId}, ${this.orgId}, ${time})
          on conflict (booking_id) do update set arrival_time = excluded.arrival_time, updated_at = now()
          where pre_checkin.arrival_time is null or pre_checkin.completed_at is null`,
    );
  }

  /** "We have left": the cleaner can start. Checking the stay out stays with the team. */
  async noteGuestLeft(bookingId: string, atIso: string): Promise<boolean> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`insert into stay_state (org_id, booking_room_id, booking_id, guest_left_at, updated_by)
          select br.org_id, br.id, br.booking_id, ${atIso}::timestamptz, 'autopilot' from booking_room br where br.booking_id = ${bookingId}
          on conflict (booking_room_id) do update set guest_left_at = excluded.guest_left_at, updated_at = now()
          where stay_state.guest_left_at is null and stay_state.state <> 'checked_out'
          returning booking_room_id as id`,
    );
    return rows.length > 0;
  }

  /** A problem of this kind already reported from this conversation, and still open. */
  async openIssueFrom(threadId: string, category: string): Promise<string | null> {
    const [r] = await rawRows<{ id: string }>(
      this.tx,
      sql`select i.id from autopilot_decision d join maintenance_issue i on i.id = d.issue_id
          where d.thread_id = ${threadId} and i.category = ${category} and i.state <> 'closed' order by d.created_at desc limit 1`,
    );
    return r?.id ?? null;
  }

  /** The unit the booking has, for the issue; `null` when nothing is assigned yet. */
  async unitOf(bookingId: string | null, propertyId: string): Promise<string | null> {
    const [r] = await rawRows<{ id: string | null }>(
      this.tx,
      sql`select coalesce(
            (select br.assigned_unit_id from booking_room br where br.booking_id = ${bookingId}::uuid and br.assigned_unit_id is not null limit 1),
            (select u.id from unit u where u.property_id = ${propertyId} and u.is_system_managed limit 1)) as id`,
    );
    return r?.id ?? null;
  }
}

/** Topics a host can switch off, as stored: unknown ones are dropped when read. */
export const isAutopilotTopic = (t: string): t is AutopilotTopic =>
  (AUTOPILOT_TOPICS as readonly string[]).includes(t);
export const isAutopilotMode = (m: string): m is AutopilotMode =>
  (AUTOPILOT_MODES as readonly string[]).includes(m);
