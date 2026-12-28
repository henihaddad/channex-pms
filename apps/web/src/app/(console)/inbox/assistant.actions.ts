"use server";

import { z } from "zod";
import { REWRITES } from "@pms/core";
import {
  draftOutside,
  readForDraft,
  readForText,
  readGuestMessage,
  rewriteOutside,
  translateMessageOutside,
  translateOutside,
  type AssistantReply,
} from "@/server/assistant";
import { withPermission } from "@/server/with-permission";

/**
 * A model at the reply box (spec 09 §9.3a). Each of these returns words for a person to read, change
 * and send, or a reason there are none; nothing here can send. The audit log keeps who asked for
 * what in which conversation, never the text.
 */

const inThread = { threadId: z.string().uuid(), propertyId: z.string().uuid() };
const words = z.string().trim().min(1).max(8000);
const language = z.string().regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/);
const draft = z.object({ ...inThread, decided: z.array(z.string().max(4000)).max(20) });
const rewrite = z.object({ ...inThread, text: words, how: z.enum(REWRITES) });
const translate = z.object({ ...inThread, text: words, to: language });
const message = z.object({ ...inThread, messageId: z.string().uuid() });

type At = { threadId: string; propertyId: string };
const scoped = {
  scope: "property" as const,
  resolveScope: (i: At) => ({ kind: "property" as const, id: i.propertyId }),
  subject: (i: At) => ({ kind: "message_thread", id: i.threadId }),
};

export const draftReplyAction = withPermission.outside<
  [z.infer<typeof draft>],
  Awaited<ReturnType<typeof readForDraft>>,
  AssistantReply
>(
  "message:send",
  { ...scoped, schema: draft, auditInput: (i) => ({ threadId: i.threadId, asked: "draft" }) },
  readForDraft,
  draftOutside,
);

export const rewriteReplyAction = withPermission.outside<
  [z.infer<typeof rewrite>],
  Awaited<ReturnType<typeof readForText>>,
  AssistantReply
>(
  "message:send",
  { ...scoped, schema: rewrite, auditInput: (i) => ({ threadId: i.threadId, asked: i.how }) },
  (ctx, i) => readForText(ctx, i, "rewrite"),
  (found, after, i) => rewriteOutside(found, after, i.text, i.how),
);

export const translateReplyAction = withPermission.outside<
  [z.infer<typeof translate>],
  Awaited<ReturnType<typeof readForText>>,
  AssistantReply
>(
  "message:send",
  {
    ...scoped,
    schema: translate,
    auditInput: (i) => ({ threadId: i.threadId, asked: "translate", to: i.to }),
  },
  (ctx, i) => readForText(ctx, i, "translate"),
  (found, after, i) => translateOutside(found, after, i.text, i.to),
);

/** A guest's message in the reader's language, kept with the message for everybody after them. */
export const translateMessageAction = withPermission.outside<
  [z.infer<typeof message>],
  Awaited<ReturnType<typeof readGuestMessage>>,
  AssistantReply
>(
  "message:read",
  {
    ...scoped,
    schema: message,
    auditInput: (i) => ({ threadId: i.threadId, messageId: i.messageId, asked: "translate" }),
  },
  readGuestMessage,
  translateMessageOutside,
);
