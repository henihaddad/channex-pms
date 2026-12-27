"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AUTOPILOT_MODES, AUTOPILOT_TOPICS, type AutopilotTopic } from "@pms/core";
import {
  autopilotLookBack,
  autopilotOverview,
  decisionAt,
  holdDraft,
  markWrong,
  pauseAutopilot,
  saveAutopilotRules,
  sendDraft,
  setAutopilotMode,
  tryAutopilot,
  type AutopilotOverview,
  type LookBack,
  type TryResult,
} from "@/server/autopilot";
import { HttpProblem } from "@/server/errors";
import { assertThreadInProperty } from "@/server/inbox";
import { withPermission } from "@/server/with-permission";

const id = z.string().uuid();
const mode = z.enum(AUTOPILOT_MODES as unknown as ["off", "draft", "send"]);
const atProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};

/** What the page shows: done, or which rule said no. */
export type Outcome<T> = ({ ok: true } & T) | { ok: false; code: string };
async function outcome<T extends object>(fn: () => Promise<T>): Promise<Outcome<T>> {
  try {
    const r = await fn();
    revalidatePath("/inbox", "layout");
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof HttpProblem && e.status < 500) return { ok: false, code: e.code };
    throw e;
  }
}

export const loadAutopilot = withPermission<[], AutopilotOverview>(
  "message:read",
  { scope: "organization", audit: false },
  (ctx) => autopilotOverview(ctx),
);

/** Reads a month of guests' messages to answer them again, so it is written in the activity log. */
export const loadLookBack = withPermission<[], LookBack>(
  "message:read",
  { scope: "organization", subject: () => ({ kind: "autopilot", id: "look_back" }) },
  (ctx) => autopilotLookBack(ctx),
);

const portfolioMode = z.object({ mode });
/** One step on the ladder, for every listing without its own. */
export const setPortfolioModeAction = withPermission<
  [z.infer<typeof portfolioMode>],
  Outcome<object>
>(
  "automation:manage",
  {
    scope: "organization",
    schema: portfolioMode,
    subject: () => ({ kind: "autopilot", id: "portfolio" }),
  },
  (ctx, i) =>
    outcome(async () => {
      await setAutopilotMode(ctx, null, i.mode);
      return {};
    }),
);

const listingMode = z.object({ propertyId: id, mode: mode.nullable() });
/** One listing on its own step; `null` follows the others again. */
export const setListingModeAction = withPermission<[z.infer<typeof listingMode>], Outcome<object>>(
  "automation:manage",
  { ...atProperty, schema: listingMode },
  (ctx, i) =>
    outcome(async () => {
      await setAutopilotMode(ctx, i.propertyId, i.mode);
      return {};
    }),
);

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const rules = z.object({
  topics: z.array(z.enum(AUTOPILOT_TOPICS as unknown as [AutopilotTopic, ...AutopilotTopic[]])),
  hours: z.object({ from: time, to: time }).nullable(),
  waitMinutes: z.number().int().min(0).max(60),
  openIssues: z.boolean(),
  acknowledge: z.boolean(),
  otherLanguage: z.boolean(),
  signature: z.string().trim().max(200),
});
export type AutopilotRulesInput = z.infer<typeof rules>;
export const saveRulesAction = withPermission<[AutopilotRulesInput], Outcome<object>>(
  "automation:manage",
  {
    scope: "organization",
    schema: rules,
    subject: () => ({ kind: "autopilot", id: "portfolio" }),
  },
  (ctx, i) =>
    outcome(async () => {
      await saveAutopilotRules(ctx, i);
      return {};
    }),
);

const tryInput = z.object({
  propertyId: id,
  text: z.string().trim().min(1).max(2000),
  moment: z.enum(["before", "during"]),
});
export const tryAutopilotAction = withPermission<[z.infer<typeof tryInput>], TryResult>(
  "message:read",
  { ...atProperty, schema: tryInput, audit: false },
  (ctx, i) => tryAutopilot(ctx, i),
);

const decision = z.object({ propertyId: id, decisionId: id });
const aboutDecision = {
  ...atProperty,
  subject: (i: { decisionId: string }) => ({ kind: "autopilot_decision", id: i.decisionId }),
};

/** "Send now": the person read it, so it goes out as their message. */
export const sendDraftAction = withPermission<[z.infer<typeof decision>], Outcome<object>>(
  "message:send",
  { ...aboutDecision, schema: decision },
  (ctx, i) =>
    outcome(async () => {
      await sendDraft(ctx, await decisionAt(ctx, i.decisionId, i.propertyId));
      return {};
    }),
);

const hold = decision.extend({ how: z.enum(["edit", "stop"]) });
/** Off the clock: to change it first, or not to send it at all. */
export const holdDraftAction = withPermission<[z.infer<typeof hold>], Outcome<{ held: boolean }>>(
  "message:send",
  { ...aboutDecision, schema: hold },
  (ctx, i) =>
    outcome(async () => ({
      held: await holdDraft(ctx, await decisionAt(ctx, i.decisionId, i.propertyId), i.how),
    })),
);

/** "That was wrong": noted in the log, and it stays out of this conversation. */
export const wrongAnswerAction = withPermission<[z.infer<typeof decision>], Outcome<object>>(
  "message:send",
  { ...aboutDecision, schema: decision },
  (ctx, i) =>
    outcome(async () => {
      await markWrong(ctx, await decisionAt(ctx, i.decisionId, i.propertyId));
      return {};
    }),
);

const pause = z.object({
  propertyId: id,
  threadId: id,
  hours: z.number().int().min(1).max(720).nullable(),
});
/** `null` lets it answer here again. */
export const pauseAutopilotAction = withPermission<[z.infer<typeof pause>], Outcome<object>>(
  "message:send",
  {
    ...atProperty,
    schema: pause,
    subject: (i) => ({ kind: "message_thread", id: i.threadId }),
  },
  (ctx, i) =>
    outcome(async () => {
      await assertThreadInProperty(ctx, i.threadId, i.propertyId);
      await pauseAutopilot(ctx, i.threadId, i.hours);
      return {};
    }),
);
