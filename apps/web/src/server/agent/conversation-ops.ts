import { z } from "zod";
import { answersFor } from "@pms/jobs";
import type { ThreadDetail, ThreadRow } from "@pms/db";
import type { ActorCtx } from "../with-permission";
import { assertInProperty } from "../booking-scope";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { agreeHours } from "../hours";
import { assertThreadInProperty, messaging, queueDelivery } from "../inbox";
import { reportProblem } from "../replies";
import { automaticHere } from "./answer-ops";
import { byProperty, hour, id, op } from "./op";

/**
 * What the inbox knows about a conversation, for the host's assistant (spec 04 §4.7a, spec 09
 * §9.2a): what the guest asks, the fact behind each answer, the reply already written, and the
 * things a reply promises (an hour, a repair).
 */

/** What the reading on arrival says, for a list: no text, so nothing sealed leaks into it. */
export const readingOf = (t: ThreadRow) => ({
  needsAnswer: t.answerNeeded,
  asks: (t.triage?.asks ?? []).map((a) => a.problem ?? a.kind),
  urgency: t.triage?.urgency ?? "normal",
  mood: t.triage?.mood ?? "neutral",
  replyScheduledAt: t.scheduledReplyAt,
  automaticAnswerAt: t.autoAnswerAt,
});

/** The open questions with the fact, the possible answers, and the whole reply as it would go out. */
export async function openQuestions(ctx: ActorCtx, detail: ThreadDetail) {
  const c = await container();
  // a door code never goes to a key (spec 08 §8.4a): it stays covered, and no reply is made of it
  const a = await answersFor(
    { tx: ctx.tx, orgId: ctx.orgId, crypto: c.crypto, clock: c.clock },
    detail,
    undefined,
    { covered: true },
  );
  return {
    hours: a.stay
      ? { checkIn: a.stay.checkIn, checkOut: a.stay.checkOut, house: a.stay.house }
      : null,
    asks: a.cards.map((card) => ({
      kind: card.ask.kind,
      quote: card.ask.quote,
      ...(card.ask.time ? { time: card.ask.time } : {}),
      ...(card.ask.problem ? { problem: card.ask.problem } : {}),
      fact: card.fact,
      details: card.params,
      hostDecides: card.state !== "ready",
      answers: card.options.map((o) => ({
        key: o.key,
        recommended: o.recommended,
        text: o.text,
        ...(o.agree ? { agreeHours: o.agree } : {}),
      })),
    })),
    suggestedReply: a.draft === "" ? null : { language: a.language, text: a.draft },
    automatic: await automaticHere(ctx, detail, a),
  };
}

/** The moment a reply leaves: at least a minute ahead, at most a year. */
export function departure(sendAt: string | undefined, now: Date): string | null {
  if (!sendAt) return null;
  const at = Date.parse(sendAt);
  if (at < now.getTime() + 60_000)
    throw new HttpProblem(422, "send_at", "sendAt is in the past", "Leave it out to send now");
  if (at > now.getTime() + 366 * 86_400_000)
    throw new HttpProblem(422, "send_at", "sendAt is more than a year away");
  return new Date(at).toISOString();
}

export const startConversation = op({
  name: "start_conversation",
  title: "Open a conversation with a guest",
  description:
    "Get the conversation of a reservation, opening it when the guest has not written yet. Nothing is sent: pass the conversationId to send_message, which goes out through the channel the guest booked on, or by email when they booked directly or their channel has no messages.",
  permission: "message:send",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "booking", id: i.reservationId }),
  schema: z.object({
    propertyId: id.describe("The property the guest is in"),
    reservationId: id,
  }),
  rest: { method: "POST", path: "/api/v1/reservations/{id}/conversation", idKey: "reservationId" },
  run: async (ctx, i) => {
    await assertInProperty(ctx, i.reservationId, i.propertyId);
    const conversationId = await (await messaging(ctx)).ensureThreadForBooking(i.reservationId);
    return { conversationId, propertyId: i.propertyId };
  },
});

export const cancelMessage = op({
  name: "cancel_message",
  title: "Stop a scheduled message",
  description:
    "Take back a reply that is waiting for its time, or was held because the guest wrote first: it is removed and its text returned. A message that has already left cannot be taken back.",
  permission: "message:send",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "message_thread", id: i.conversationId }),
  schema: z.object({ messageId: id, conversationId: id, propertyId: id }),
  rest: { method: "POST", path: "/api/v1/messages/{id}/cancel", idKey: "messageId" },
  run: async (ctx, i) => {
    await assertThreadInProperty(ctx, i.conversationId, i.propertyId);
    const repo = await messaging(ctx);
    const m = (await repo.detail(i.conversationId, new Date().toISOString()))?.messages.find(
      (x) => x.id === i.messageId,
    );
    const taken = m && (await repo.withdrawScheduled(m.id));
    if (!taken)
      throw new HttpProblem(
        409,
        "not_waiting",
        "This message is not waiting any more",
        "It has already left, or somebody took it back",
      );
    return { messageId: i.messageId, cancelled: true, text: taken.body };
  },
});

const agreed = hour.nullable().optional();

export const agreeHoursOp = op({
  name: "agree_hours",
  title: "Agree an arrival or departure hour",
  description:
    "Put an early check-in or late check-out you agreed with a guest on their reservation (HH:MM, property time). The cleaning plan, the door code, the guest page and the automatic messages follow. null goes back to the house time; an hour you leave out stays as it is. It sends nothing: tell the guest with send_message.",
  permission: "booking:modify",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "booking", id: i.reservationId }),
  schema: z.object({
    propertyId: id,
    reservationId: id,
    checkIn: agreed.describe('Earliest arrival agreed, "12:00"; null for the house time'),
    checkOut: agreed.describe('Latest departure agreed, "13:00"; null for the house time'),
  }),
  rest: { method: "POST", path: "/api/v1/reservations/{id}/hours", idKey: "reservationId" },
  run: async (ctx, i) => {
    if (i.checkIn === undefined && i.checkOut === undefined)
      throw new HttpProblem(422, "hours", "Give checkIn, checkOut or both");
    const before = await agreeHours(ctx, i.propertyId, i.reservationId, i);
    return {
      reservationId: i.reservationId,
      checkIn: i.checkIn === undefined ? before.checkIn : i.checkIn,
      checkOut: i.checkOut === undefined ? before.checkOut : i.checkOut,
      before,
    };
  },
});

export const reportProblemOp = op({
  name: "report_problem",
  title: "Open a repair from a conversation",
  description:
    "Something a guest reported (no hot water, a broken lock) becomes a repair job for the team, linked to the room, the reservation and the conversation. It sends nothing to the guest. When the repair is closed, the inbox offers the host a message that says so.",
  permission: "maintenance:create",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "message_thread", id: i.conversationId }),
  redact: ["description"],
  schema: z.object({
    conversationId: id,
    propertyId: id,
    category: z.string().trim().min(1).max(60).describe('What it concerns: "hot water", "lock"'),
    severity: z
      .enum(["low", "normal", "high", "urgent"])
      .default("normal")
      .describe("urgent: the guest cannot stay or get in; high: today; normal: this week"),
    description: z.string().trim().min(1).max(2000),
  }),
  rest: {
    method: "POST",
    path: "/api/v1/conversations/{id}/problems",
    idKey: "conversationId",
    status: 201,
  },
  run: async (ctx, i) => {
    await assertThreadInProperty(ctx, i.conversationId, i.propertyId);
    const issueId = await reportProblem(ctx, { ...i, threadId: i.conversationId });
    return { problemId: issueId, severity: i.severity, state: "open" };
  },
});

export const CONVERSATION_OPS = [
  startConversation,
  cancelMessage,
  agreeHoursOp,
  reportProblemOp,
] as const;

/** Queue it now, or let the minute tick send it at its time. */
export async function deliverOrWait(
  ctx: ActorCtx,
  messageId: string,
  scheduledFor: string | null,
): Promise<"queued" | "scheduled"> {
  if (scheduledFor) return "scheduled";
  await queueDelivery(ctx, messageId);
  return "queued";
}
