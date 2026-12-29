import { eq, sql } from "drizzle-orm";
import {
  Id,
  type AnswerOutcome,
  type AnswerVerdict,
  type AskedFor,
  type Crypto,
  type Doubt,
  type Given,
  type Reason,
} from "@pms/core";
import * as s from "../schema/index.js";
import { isoAt, rawRows, type Tx } from "../tenant.js";
import { askNews } from "./outbox.js";

/** What a guest wrote since our last answer, and what became of it so far (spec 09 §9.2b). */
export interface OpenTurn {
  threadId: string;
  propertyId: string;
  /** The last thing they wrote. */
  messageId: string;
  /** ISO instant, UTC, as every other one here. */
  wroteAt: string;
  /** The place answered by itself when they wrote it, and still does. */
  here: boolean;
  /** Nobody has answered, or written an answer that waits for its time. */
  waits: boolean;
  /** People answer in this conversation. */
  byHand: boolean;
  /** A colleague has typed something in the last quarter of an hour. */
  writing: boolean;
  /** What was decided about it; null when nothing was. */
  decided: {
    id: string;
    /** False when the guest has written more since. */
    current: boolean;
    state: AnswerOutcome;
    reasons: Reason[];
    unsure: Doubt[];
    dueAt: string | null;
    by: { id: string; name: string } | null;
  } | null;
}

/** How long a guest's question is still worth an answer nobody was asked about. */
const FRESH = sql`interval '12 hours'`;
/** Somebody who typed a moment ago is still at it. */
const WRITING = sql`interval '15 minutes'`;

/** The place (`p`) answers by itself, and did when this message (`q`) came. */
export const ANSWERS_HERE = sql`(p.archived_at is null and coalesce((p.settings -> 'auto_answer' ->> 'on')::boolean, false)
    and not coalesce((p.settings ->> 'automation_kill_switch')::boolean, false)
    and q.sent_at >= coalesce((p.settings -> 'auto_answer' ->> 'since')::timestamptz, '-infinity'))`;

/** A reply somebody has written already: it waits for its hour, or was held back (alias `t`). */
const IN_HAND = sql`exists (select 1 from message w where w.thread_id = t.id and w.delivery_state in ('scheduled', 'held'))`;
const WAITS = sql`(t.state = 'open' and (t.last_outbound_at is null or t.last_outbound_at < t.last_inbound_at) and not ${IN_HAND})`;

/** The last thing a guest wrote in a conversation (`t`), as `q`. */
const LAST_SAID = sql`join lateral (
    select m.id, m.sent_at from message m where m.thread_id = t.id and m.kind = 'guest_message' and m.direction = 'inbound' and m.author_type = 'guest'
    order by m.sent_at desc, m.created_at desc limit 1) q on true`;

/**
 * The record of a place that answers by itself: one row for each time a guest waited. Whoever
 * changes one holds the conversation first (`hold`), so that a guest never gets two answers.
 */
export class DrizzleAutoAnswerRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Pick<Crypto, "seal" | "open">,
  ) {}

  /** Conversations somebody has to look at now: new ones, and those whose answer is due. */
  async toLookAt(nowIso: string): Promise<string[]> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select t.id from message_thread t join property p on p.id = t.property_id ${LAST_SAID}
          left join auto_answer a on a.message_id = q.id
          where t.org_id = ${this.orgId} and ${WAITS} and ${ANSWERS_HERE}
            and ((a.id is null and q.sent_at > ${nowIso}::timestamptz - ${FRESH}) or (a.state = 'waiting' and a.due_at <= ${nowIso}))
          order by q.sent_at limit 100`,
    );
    return rows.map((r) => r.id);
  }

  /**
   * Answers that nobody waits for any more: somebody was quicker, or the place no longer answers
   * by itself, and people have to hear of what they answer now.
   */
  async settle(nowIso: string): Promise<number> {
    const rows = await rawRows<{ state: AnswerOutcome }>(
      this.tx,
      sql`with over as (
            select a.id, ${ANSWERS_HERE} as here, not (${WAITS} and t.answer_needed) as taken,
              (select o.author_id from message o where o.thread_id = t.id and o.direction = 'outbound' and o.author_type = 'staff'
                and o.sent_at >= q.sent_at order by o.sent_at limit 1) as by
            from auto_answer a join message q on q.id = a.message_id join message_thread t on t.id = a.thread_id join property p on p.id = a.property_id
            where a.org_id = ${this.orgId} and a.state = 'waiting')
          update auto_answer a set state = case when o.taken then 'passed' else 'stopped' end, due_at = null, settled_at = ${nowIso},
            settled_by = case when o.taken then o.by end
          from over o where o.id = a.id and (o.taken or not o.here) returning a.state`,
    );
    if (rows.some((r) => r.state === "stopped")) await askNews(this.tx, this.orgId);
    return rows.length;
  }

  /** From here to the end of the transaction nobody else answers in this conversation. */
  async hold(threadId: string): Promise<void> {
    await this.tx.execute(sql`select 1 from message_thread where id = ${threadId} for update`);
  }

  /** What the guest waits for; null where they never wrote. */
  async turn(threadId: string, nowIso: string): Promise<OpenTurn | null> {
    const [r] = await rawRows<
      Omit<OpenTurn, "decided"> & {
        id: string | null;
        decidedOn: string | null;
        state: AnswerOutcome;
        reasons: Reason[];
        unsure: string | null;
        dueAt: string | null;
        by: { id: string; name: string } | null;
      }
    >(
      this.tx,
      sql`select t.id as "threadId", t.property_id as "propertyId", q.id as "messageId", ${isoAt(sql`q.sent_at`)} as "wroteAt",
            ${ANSWERS_HERE} as here, ${WAITS} as waits, t.by_hand as "byHand",
            exists (select 1 from message_draft d where d.thread_id = t.id and d.updated_at > ${nowIso}::timestamptz - ${WRITING}) as writing,
            a.id, a.message_id as "decidedOn", a.state, a.reasons, a.unsure_enc as unsure, ${isoAt(sql`a.due_at`)} as "dueAt",
            (select jsonb_build_object('id', x.id, 'name', x.name) from (select id, name from "user" union all select id, name from service_account) x where x.id = a.settled_by) as by
          from message_thread t join property p on p.id = t.property_id ${LAST_SAID}
          left join lateral (
            select x.* from auto_answer x join message m on m.id = x.message_id
            where x.thread_id = t.id and m.sent_at > coalesce(t.last_outbound_at, '-infinity') order by m.sent_at desc, m.created_at desc limit 1) a on true
          where t.id = ${threadId}`,
    );
    if (!r) return null;
    const { id, decidedOn, state, reasons, unsure, dueAt, by, ...turn } = r;
    return {
      ...turn,
      decided:
        id === null
          ? null
          : {
              id,
              current: decidedOn === r.messageId,
              state,
              reasons,
              unsure: await this.doubts(unsure),
              dueAt,
              by,
            },
    };
  }

  private async doubts(sealed: string | null): Promise<Doubt[]> {
    return sealed === null ? [] : (JSON.parse(await this.crypto.open(sealed)) as Doubt[]);
  }

  /** The messages of this conversation that went out by themselves, and whether one was wrong. */
  async answersIn(threadId: string): Promise<Array<{ messageId: string; wrong: boolean }>> {
    return rawRows(
      this.tx,
      sql`select sent_message_id as "messageId", wrong_at is not null as wrong from auto_answer
          where thread_id = ${threadId} and sent_message_id is not null`,
    );
  }

  /** What went out by itself in this conversation since then. */
  async given(threadId: string, sinceIso: string): Promise<Given[]> {
    const rows = await rawRows<{ atMs: number; asks: AskedFor[] }>(
      this.tx,
      sql`select (extract(epoch from settled_at) * 1000)::float8 as "atMs", asks from auto_answer
          where thread_id = ${threadId} and state = 'sent' and settled_at > ${sinceIso}`,
    );
    return rows.map((r) => ({ atMs: Number(r.atMs), asks: r.asks }));
  }

  /**
   * Writes down what becomes of a turn: a new line, or the one it had, which goes along with what
   * the guest wrote since. What somebody stopped stays stopped until they have an answer. Whoever
   * has to hear of it does now, not before (NOTIFY-10).
   */
  async decide(
    turn: Pick<OpenTurn, "threadId" | "propertyId" | "messageId" | "decided">,
    verdict: AnswerVerdict,
    read: { asks: readonly AskedFor[]; language: string | null; unsure: readonly Doubt[] },
    nowIso: string,
  ): Promise<string> {
    const was = turn.decided;
    const id = was?.id ?? Id.next();
    const dueAt = verdict.state === "waiting" ? new Date(verdict.dueMs).toISOString() : null;
    // looked at again because somebody is writing: nothing to redraw
    if (was?.current && was.state === "waiting" && was.dueAt === dueAt) return id;
    const row = {
      messageId: turn.messageId,
      state: verdict.state,
      reasons: verdict.state === "left" ? verdict.reasons : [],
      asks: [...read.asks],
      language: read.language,
      unsureEnc:
        verdict.state === "left" && read.unsure.length > 0
          ? await this.crypto.seal(JSON.stringify(read.unsure))
          : null,
      dueAt,
      decidedAt: nowIso,
      settledAt: verdict.state === "closed" ? nowIso : null,
      settledBy: null,
    };
    await this.tx
      .insert(s.autoAnswer)
      .values({
        id,
        orgId: this.orgId,
        propertyId: turn.propertyId,
        threadId: turn.threadId,
        createdAt: nowIso,
        ...row,
      })
      .onConflictDoUpdate({ target: s.autoAnswer.id, set: row });
    await this.touch(turn.threadId);
    if (verdict.state !== "closed") await askNews(this.tx, this.orgId);
    return id;
  }

  /** The guest wrote more after somebody had stopped the answer: it stays stopped for that, too. */
  async follow(turn: OpenTurn): Promise<void> {
    await this.tx.execute(
      sql`update auto_answer set message_id = ${turn.messageId} where id = ${turn.decided!.id}`,
    );
  }

  /** It has gone out. */
  async sent(id: string, messageId: string, nowIso: string): Promise<void> {
    await this.tx.execute(sql`
      update auto_answer set state = 'sent', due_at = null, sent_message_id = ${messageId}, settled_at = ${nowIso} where id = ${id}`);
  }

  /** "Don't send": until somebody has answered, whatever the guest writes meanwhile. */
  async stop(threadId: string, by: string | null, nowIso: string): Promise<boolean> {
    await this.hold(threadId);
    const turn = await this.turn(threadId, nowIso);
    if (!turn?.here || !turn.waits) return false;
    const stopped = { state: "stopped" as const, settledAt: nowIso, settledBy: by };
    if (turn.decided)
      await this.tx
        .update(s.autoAnswer)
        .set({ ...stopped, messageId: turn.messageId, reasons: [], unsureEnc: null, dueAt: null })
        .where(eq(s.autoAnswer.id, turn.decided.id));
    // pressed before the worker had looked at it
    else
      await this.tx.execute(sql`
        insert into auto_answer (id, org_id, property_id, thread_id, message_id, state, asks, language, settled_at, settled_by, created_at)
        select ${Id.next()}, t.org_id, t.property_id, t.id, ${turn.messageId}, 'stopped', coalesce(t.triage -> 'asks', '[]'::jsonb), t.triage ->> 'language', ${nowIso}, ${by}, ${nowIso}
          from message_thread t where t.id = ${threadId}`);
    await this.touch(threadId);
    return true;
  }

  /** "Go on after all": looked at again within a minute, as if it had just come in. */
  async resume(threadId: string, nowIso: string): Promise<boolean> {
    await this.hold(threadId);
    const turn = await this.turn(threadId, nowIso);
    if (!turn?.waits || turn.decided?.state !== "stopped") return false;
    await this.tx.execute(sql`
      update auto_answer set state = 'waiting', due_at = ${nowIso}, decided_at = ${nowIso}, settled_at = null, settled_by = null where id = ${turn.decided.id}`);
    await this.touch(threadId);
    return true;
  }

  /** People answer in this conversation from now on, or no longer have to. */
  async setByHand(threadId: string, on: boolean, by: string | null, nowIso: string): Promise<void> {
    await this.hold(threadId);
    await this.tx.execute(sql`
      update message_thread set by_hand = ${on}, updated_at = now() where id = ${threadId}`);
    if (on)
      await this.tx.execute(sql`
        update auto_answer set state = 'stopped', due_at = null, settled_at = ${nowIso}, settled_by = ${by} where thread_id = ${threadId} and state = 'waiting'`);
  }

  /**
   * "That was wrong", or not after all. Whoever says so answers in this conversation from then on.
   * False when this message was no automatic answer of this conversation.
   */
  async setWrong(
    at: { threadId: string; messageId: string },
    wrong: boolean,
    by: string,
    nowIso: string,
  ): Promise<boolean> {
    const rows = await rawRows(
      this.tx,
      sql`update auto_answer set wrong_at = ${wrong ? nowIso : null}, wrong_by = ${wrong ? by : null}
          where sent_message_id = ${at.messageId} and thread_id = ${at.threadId} returning id`,
    );
    if (rows.length > 0) await this.setByHand(at.threadId, wrong, by, nowIso);
    return rows.length > 0;
  }

  /** Whoever has the inbox open sees it (spec 09 §9.4). */
  private async touch(threadId: string): Promise<void> {
    await this.tx.execute(sql`update message_thread set updated_at = now() where id = ${threadId}`);
  }
}
