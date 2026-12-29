import {
  ANSWER_WITHIN_MS,
  askedFor,
  verdictOn,
  type AnswerVerdict,
  type Clock,
  type Crypto,
  type Doubt,
  type Reason,
} from "@pms/core";
import {
  asSystem,
  DrizzleAccessRepository,
  DrizzleAutoAnswerRepository,
  DrizzleMessagingRepository,
  rawRows,
  saveArrivalHour,
  sql,
  withoutTenant,
  type Db,
  type OpenTurn,
  type ThreadDetail,
  type Tx,
} from "@pms/db";
import { answersFor, type ThreadAnswers } from "./answers.js";
import { deliverOutbound, type MessagingDeps } from "./messaging.js";
import { sayToGuest } from "./reply-phrases.js";

/**
 * Answers that go out without a person (spec 09 §9.2b). Every message of a guest is looked at within
 * a minute, and what becomes of it is written down: its answer goes out at a known time, or it is
 * left to a person and says why. Nothing is answered that a person could not have seen coming, and
 * when its time has come everything is looked at once more, with the facts of that minute.
 *
 * Personas: `guest_relations`, who is asleep at two in the morning, and the `property_manager` who
 * has to be able to see what was said in the house's name.
 */

interface Ctx {
  tx: Tx;
  orgId: string;
  crypto: Crypto;
  clock: Clock;
}

/** For how long an answer counts as given: core asks about the last two days. */
const REMEMBERED_MS = 48 * 60 * 60_000;

const before = (nowIso: string, ms: number): string =>
  new Date(Date.parse(nowIso) - ms).toISOString();

/** What becomes of what the guest waits for, by the message, the place and the conversation. */
async function verdictFor(
  { tx, orgId, crypto, clock }: Ctx,
  detail: ThreadDetail,
  answers: ThreadAnswers,
  turn: OpenTurn,
): Promise<AnswerVerdict> {
  const nowIso = clock.now().toString();
  const { autoAnswer } = await new DrizzleMessagingRepository(tx, orgId, crypto).inboxSettings(
    detail.propertyId,
  );
  const given = await new DrizzleAutoAnswerRepository(tx, orgId, crypto).given(
    detail.id,
    before(nowIso, REMEMBERED_MS),
  );
  return verdictOn(
    {
      needed: detail.answerNeeded,
      wroteMs: Date.parse(turn.wroteAt),
      asks: answers.read.asks,
      reasons: answers.reasons,
    },
    autoAnswer,
    { byHand: turn.byHand, given },
    detail.timezone,
    Date.parse(nowIso),
  );
}

/** Organizations with a reply due, an answer that waits or a place that answers by itself. */
export async function orgsWithInboxWork(db: Db, nowIso: string): Promise<string[]> {
  const rows = await withoutTenant(db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select org_id from message where delivery_state = 'scheduled' and scheduled_for <= ${nowIso}
        union select org_id from auto_answer where state = 'waiting'
        union select org_id from property where archived_at is null and (settings -> 'auto_answer' ->> 'on')::boolean is true`,
    ),
  );
  return rows.map((r) => r.org_id);
}

/**
 * The inbox's own minute (spec 09 §9.2b, §9.3): replies whose time has come go out, and so do the
 * answers nobody has to decide. A conversation that cannot be read holds up no other one.
 */
export async function runInbox(
  deps: MessagingDeps,
  orgId: string,
): Promise<{ released: number; answered: number }> {
  const { db, crypto, clock, log } = deps;
  const nowIso = clock.now().toString();
  const { released, threads } = await asSystem(db, orgId, async (tx) => {
    const record = new DrizzleAutoAnswerRepository(tx, orgId, crypto);
    const sent = await new DrizzleMessagingRepository(tx, orgId, crypto).releaseScheduled(nowIso);
    await record.settle(nowIso);
    return { released: sent, threads: await record.toLookAt(nowIso) };
  });
  let answered = 0;
  for (const threadId of threads)
    try {
      const sent = await asSystem(db, orgId, (tx) =>
        lookAt({ tx, orgId, crypto, clock }, threadId, nowIso),
      );
      if (sent) answered++;
    } catch (err) {
      log.error({ orgId, threadId, err }, "messages.auto_answer.failed");
    }
  if (released + answered > 0) await deliverOutbound(deps, orgId);
  return { released, answered };
}

/** One conversation: what becomes of it is written down, and an answer that is due goes out. */
export async function lookAt(ctx: Ctx, threadId: string, nowIso: string): Promise<boolean> {
  const { tx, orgId, crypto } = ctx;
  const record = new DrizzleAutoAnswerRepository(tx, orgId, crypto);
  await record.hold(threadId);
  // somebody may have answered between the list and this line
  const turn = await record.turn(threadId, nowIso);
  if (!turn?.here || !turn.waits) return false;
  if (turn.decided?.state === "stopped") {
    await record.follow(turn);
    return false;
  }
  const repo = new DrizzleMessagingRepository(tx, orgId, crypto);
  const detail = await repo.detail(threadId, nowIso);
  if (!detail) return false;
  const answers = await answersFor(ctx, detail);
  const verdict = await verdictFor(ctx, detail, answers, turn);
  const id = await record.decide(
    turn,
    verdict,
    { asks: askedFor(answers.read.asks), language: answers.read.language, unsure: answers.unsure },
    nowIso,
  );
  // somebody is at it: they come before the machine
  if (verdict.state !== "waiting" || verdict.dueMs > Date.parse(nowIso) || turn.writing)
    return false;
  await record.sent(id, await send(ctx, repo, detail, answers, nowIso), nowIso);
  return true;
}

async function send(
  { tx, orgId, crypto }: Ctx,
  repo: DrizzleMessagingRepository,
  detail: ThreadDetail,
  { cards, draft, language, currency }: ThreadAnswers,
  nowIso: string,
): Promise<string> {
  const messageId = await repo.queueGuestMessage(detail.id, {
    authorType: "automation",
    authorId: null,
    body: `${draft}\n\n${sayToGuest("automatic_note", {}, { language, currency })}`,
    sentAt: nowIso,
    assist: { by: "guide", asks: cards.map((c) => c.ask.kind), automatic: true },
  });
  if (detail.booking) {
    // the guest wrote when they come: it stands on the booking without anybody typing it (BK-12)
    const comes = cards.flatMap((c) => c.options).find((o) => o.recommended && o.expect);
    if (comes?.expect) await saveArrivalHour(tx, detail.booking.id, comes.expect);
    if (cards.some((c) => c.fact === "door_code"))
      await new DrizzleAccessRepository(tx, orgId, crypto).markTold(detail.booking.id);
  }
  return messageId;
}

/** What the conversation says about it to whoever reads it. */
export type AutoAnswerNow =
  /** ISO instant, UTC. */
  | { state: "goes"; at: string; writing: boolean }
  | { state: "left"; reasons: Reason[]; unsure: Doubt[] }
  | { state: "stopped"; by: string | null };

/**
 * Whether what stands in the reply box goes out by itself, and when, or what leaves it to a person.
 * Worked out as the worker will do it, so that nobody has to wait a minute to see it. Null where
 * there is nothing to say: the place does not answer by itself, or the guest waits for nothing.
 */
export async function autoAnswerNow(
  ctx: Ctx,
  detail: ThreadDetail,
  answers: ThreadAnswers,
  /** Whoever may not see door codes gets no answer with them, so theirs says nothing about it. */
  { covered = false }: { covered?: boolean } = {},
): Promise<AutoAnswerNow | null> {
  const nowIso = ctx.clock.now().toString();
  const turn = await new DrizzleAutoAnswerRepository(ctx.tx, ctx.orgId, ctx.crypto).turn(
    detail.id,
    nowIso,
  );
  if (!turn?.here || !turn.waits || !detail.answerNeeded) return null;
  const { decided } = turn;
  if (decided?.state === "stopped") return { state: "stopped", by: decided.by?.name ?? null };
  const known = decided?.current ? decided : null;
  if (known?.state === "left" && covered)
    return { state: "left", reasons: known.reasons, unsure: known.unsure };
  if (known?.state === "waiting" && covered)
    return { state: "goes", at: known.dueAt!, writing: turn.writing };
  // the worker looks at nothing that old
  const old = Date.parse(nowIso) - Date.parse(turn.wroteAt) > ANSWER_WITHIN_MS;
  if (covered || (!known && old)) return null;
  const verdict = await verdictFor(ctx, detail, answers, turn);
  if (verdict.state === "left")
    return { state: "left", reasons: verdict.reasons, unsure: answers.unsure };
  // what was once left to a person stays with them, even when the guide says it by now
  if (verdict.state === "closed" || known?.state === "left") return null;
  return { state: "goes", at: new Date(verdict.dueMs).toISOString(), writing: turn.writing };
}
