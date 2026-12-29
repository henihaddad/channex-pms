import { localTime } from "@pms/core";
import { DrizzleAutoAnswerRepository, type ThreadDetail } from "@pms/db";
import { autoAnswerNow, type AutoAnswerNow, type ThreadAnswers } from "@pms/jobs";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/**
 * Answers that go out without a person, as the console shows them (spec 09 §9.2b). What becomes of
 * a message is decided in `@pms/jobs`; this reads it for whoever has the conversation open.
 *
 * Personas: `guest_relations` and the `property_manager`.
 */

export async function autoAnswers(ctx: ActorCtx): Promise<DrizzleAutoAnswerRepository> {
  return new DrizzleAutoAnswerRepository(ctx.tx, ctx.orgId, (await container()).crypto);
}

/** What the conversation says about its automatic answer. */
export type AutoAnswerHere =
  | Exclude<AutoAnswerNow, { state: "goes" }>
  | (Extract<AutoAnswerNow, { state: "goes" }> & {
      /** The hour it goes out, there, and the day when that is not today's. */
      time: string;
      day: string | null;
      /** Its time has come: it goes with the next round of the worker. */
      soon: boolean;
    });

/** What an open conversation knows of it. */
export interface AutoAnswerDesk {
  now: AutoAnswerHere | null;
  /** The messages in it that went out by themselves. */
  given: Array<{ messageId: string; wrong: boolean }>;
}

export async function autoAnswerDesk(
  ctx: ActorCtx,
  detail: ThreadDetail,
  answers: ThreadAnswers,
  look: { covered: boolean },
): Promise<AutoAnswerDesk> {
  const { crypto, clock } = await container();
  const now = await autoAnswerNow(
    { tx: ctx.tx, orgId: ctx.orgId, crypto, clock },
    detail,
    answers,
    look,
  );
  const nowMs = clock.now().epochMilliseconds;
  const given = await (await autoAnswers(ctx)).answersIn(detail.id);
  if (now?.state !== "goes") return { now, given };
  const atMs = Date.parse(now.at);
  const there = localTime(atMs, detail.timezone);
  return {
    now: {
      ...now,
      time: there.time,
      day: there.date === localTime(nowMs, detail.timezone).date ? null : there.date,
      soon: atMs <= nowMs,
    },
    given,
  };
}

export const HERE = ["stop", "resume", "by_hand", "by_itself"] as const;

/**
 * The automatic answer of one conversation: held back, let go after all, or none here any more.
 * False when there is nothing left to hold back or to let go.
 */
export async function answerHere(
  ctx: ActorCtx,
  threadId: string,
  what: (typeof HERE)[number],
): Promise<boolean> {
  const record = await autoAnswers(ctx);
  const now = (await container()).clock.now().toString();
  switch (what) {
    case "stop":
      return record.stop(threadId, ctx.userId, now);
    case "resume":
      return record.resume(threadId, now);
    case "by_hand":
    case "by_itself":
      await record.setByHand(threadId, what === "by_hand", ctx.userId, now);
      return true;
  }
}
