import type { HouseAnswers } from "@pms/core";
import { answersFor, waitingMessages, type ThreadAnswers } from "@pms/jobs";
import type { SentFile } from "@/components/sent-files";
import type { ActorCtx } from "../with-permission";
import { mayDo } from "../assistant";
import { container } from "../container";
import { guestNames } from "../guest-name";
import { assertThreadInProperty, messaging, providerLabel } from "../inbox";
import { sentFiles } from "../message-files";
import { urgentFirst } from "../replies";

/** Guests waiting for an answer (spec 09 §9.2a), with the reply already written. */

export interface GuestsNeed {
  waiting: number;
  /** Past the time a channel gives us. */
  late: number;
  since: string | null;
  names: string[];
}

export async function guestsNeed(ctx: ActorCtx): Promise<GuestsNeed> {
  const rows = await waitingThreads(ctx);
  const { named } = await guestNames();
  return {
    waiting: rows.length,
    late: rows.filter((r) => r.sla.breached).length,
    since: rows.reduce<string | null>(
      (min, r) => (r.lastInboundAt && (!min || r.lastInboundAt < min) ? r.lastInboundAt : min),
      null,
    ),
    names: rows.slice(0, 3).map((r) => named(r.guestName)),
  };
}

async function waitingThreads(ctx: ActorCtx) {
  const c = await container();
  const repo = await messaging(ctx);
  return urgentFirst(
    await repo.list({
      view: "needs_reply",
      userId: ctx.userId,
      nowIso: c.clock.now().toString(),
      propertyId: null,
      provider: null,
      search: null,
    }),
  );
}

export interface WaitingGuest {
  threadId: string;
  propertyId: string;
  bookingId: string | null;
  guest: string;
  place: string;
  channel: string;
  /** What they wrote last, whole; empty when they only sent files. */
  said: string;
  /** What they sent since the last answer. */
  files: SentFile[];
  at: string;
  urgency: "now" | "today" | "normal";
  answers: ThreadAnswers;
  /** What this place already answers the same way for every guest. */
  known: HouseAnswers;
}
const GUESTS_HERE = 3;

/** The most urgent conversations with the reply already written, to answer without leaving Today. */
export async function waitingGuests(ctx: ActorCtx): Promise<WaitingGuest[]> {
  const c = await container();
  const repo = await messaging(ctx);
  const nowIso = c.clock.now().toString();
  const covered = !(await mayDo(ctx, "access_credential:read"));
  const { named } = await guestNames();
  const out: WaitingGuest[] = [];
  for (const row of (await waitingThreads(ctx)).slice(0, GUESTS_HERE)) {
    const detail = await repo.detail(row.id, nowIso);
    const last = detail?.messages.filter((m) => m.direction === "inbound").at(-1);
    if (!detail || !last) continue;
    const waiting = waitingMessages(detail.messages);
    // a photo comes without words, often right after them
    const said = [last, ...waiting.toReversed()].find((m) => m.body.trim() !== "");
    out.push({
      threadId: row.id,
      propertyId: row.propertyId,
      bookingId: row.bookingId,
      guest: named(row.guestName),
      place: row.propertyTitle,
      channel: providerLabel(row.provider),
      said: said?.body ?? "",
      files: sentFiles(waiting.flatMap((m) => m.attachments)),
      at: last.sentAt,
      urgency: row.triage?.urgency ?? "normal",
      answers: await answersFor(
        { tx: ctx.tx, orgId: ctx.orgId, crypto: c.crypto, clock: c.clock },
        detail,
        ctx.locale,
        { covered },
      ),
      known: (await repo.inboxSettings(row.propertyId)).houseAnswers,
    });
  }
  return out;
}

/** How long a reply sent from Today can be called back before it leaves. */
const SECOND_THOUGHT_MS = 30_000;

/**
 * Queue a message that waits half a minute first, so "Undo" is a real one. The page lets it go when
 * the time is over; with the page closed, the worker's next minute does.
 */
export async function writeWithSecondThought(
  ctx: ActorCtx,
  threadId: string,
  body: string,
  assist: { by: "guide"; asks: string[] } | null = null,
): Promise<{ messageId: string }> {
  const now = (await container()).clock.now().toString();
  const messageId = await (
    await messaging(ctx)
  ).queueGuestMessage(threadId, {
    authorType: "staff",
    authorId: ctx.userId,
    body,
    sentAt: now,
    scheduledFor: new Date(Date.parse(now) + SECOND_THOUGHT_MS).toISOString(),
    holdIfReply: true,
    assist,
  });
  return { messageId };
}

/** The answer to a guest who waits. */
export async function answerGuest(
  ctx: ActorCtx,
  i: { threadId: string; propertyId: string; body: string; asks: string[] },
): Promise<{ messageId: string }> {
  await assertThreadInProperty(ctx, i.threadId, i.propertyId);
  const assist = i.asks.length > 0 ? { by: "guide" as const, asks: i.asks } : null;
  const sent = await writeWithSecondThought(ctx, i.threadId, i.body, assist);
  await (await messaging(ctx)).saveDraft(i.threadId, ctx.userId, "");
  return sent;
}
