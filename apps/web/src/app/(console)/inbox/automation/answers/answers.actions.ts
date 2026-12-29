"use server";

import { z } from "zod";
import { ASKERS, type AskerKind, type TriedAnswer } from "@pms/jobs";
import { answersPage, tryQuestion, type AnswersPage } from "@/server/answers-page";
import { withPermission } from "@/server/with-permission";

/** The page behind the automatic answers (spec 09 §9.2c), for managers and guest relations. */
const reading = { scope: "organization" as const, audit: false };

export const loadAnswers = withPermission<[], AnswersPage>("template:read", reading, (ctx) =>
  answersPage(ctx),
);

const question = z.object({
  propertyId: z.uuid(),
  text: z.string().trim().min(1).max(2_000),
  asker: z.enum(ASKERS),
});
export const tryAnswerAction = withPermission<
  [{ propertyId: string; text: string; asker: AskerKind }],
  TriedAnswer | null
>("template:read", { ...reading, schema: question }, (ctx, i) => tryQuestion(ctx, i));
