"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  ASSISTANT_FEATURES,
  ASSISTANT_NOTE_MAX,
  ASSISTANT_PROVIDERS,
  ASSISTANT_TONES,
  assistantSettings,
} from "@pms/core";
import {
  assistantRepo,
  connectedFor,
  connectOutside,
  loadAssistantPage,
  modelsAt,
  tryOutside,
  type AssistantPage,
  type AssistantReply,
  type Connected,
  type ConnectAnswer,
  type ModelsAnswer,
} from "@/server/assistant";
import { withPermission } from "@/server/with-permission";

const address = z.object({
  provider: z.enum(ASSISTANT_PROVIDERS),
  baseUrl: z.string().trim().max(300).nullable(),
  key: z.string().trim().max(400).nullable(),
});
const settings = z.object({
  model: z.string().trim().min(1).max(200),
  modelName: z.string().trim().max(200),
  features: z.array(z.enum(ASSISTANT_FEATURES)),
  tone: z.enum(ASSISTANT_TONES),
  instructions: z.string().max(ASSISTANT_NOTE_MAX).nullable(),
});
// "accepted" is what the person ticked: without it there is no connection (spec 09 §9.3a, Q12)
const connection = address.extend(settings.shape).extend({ accepted: z.literal(true) });

export type AssistantAddressInput = z.infer<typeof address>;
export type AssistantSettingsInput = z.infer<typeof settings>;
export type AssistantConnectionInput = z.infer<typeof connection>;

const change = { scope: "organization" as const, redact: ["key"] };

export const loadAssistantAction = withPermission<[], AssistantPage>(
  "org:read",
  { scope: "organization", audit: false },
  loadAssistantPage,
);

/** Is this key any good? Lists the models it may use; nothing is saved. */
export const checkAssistantAction = withPermission.outside<
  [AssistantAddressInput],
  null,
  ModelsAnswer
>(
  "org:update",
  { ...change, schema: address },
  async () => null,
  (_found, _after, input) => modelsAt(input),
);

/** The models of the key that is already here, to pick another one. */
export const assistantModelsAction = withPermission.outside<[], Connected | null, ModelsAnswer>(
  "org:update",
  { ...change, audit: false },
  (ctx) => connectedFor(ctx, null),
  async (c) => (c ? modelsAt({ ...c.connection, key: c.key }) : { ok: false, why: "off" }),
);

export const connectAssistantAction = withPermission.outside<
  [AssistantConnectionInput],
  null,
  ConnectAnswer
>("org:update", { ...change, schema: connection }, async () => null, connectOutside);

export const saveAssistantAction = withPermission<[AssistantSettingsInput], void>(
  "org:update",
  { ...change, schema: settings },
  async (ctx, input) => {
    await (await assistantRepo(ctx)).settings(assistantSettings(input), new Date().toISOString());
    revalidatePath("/settings/assistant");
  },
);

export const disconnectAssistantAction = withPermission<[], void>(
  "org:update",
  { ...change, auditInput: () => ({ disconnected: true }) },
  async (ctx) => {
    await (await assistantRepo(ctx)).disconnect();
    revalidatePath("/settings/assistant");
  },
);

/** One made-up question answered with the saved settings, so the tone can be heard before a guest does. */
export const tryAssistantAction = withPermission.outside<[], Connected | null, AssistantReply>(
  "org:update",
  { ...change, auditInput: () => ({ asked: "sample" }) },
  (ctx) => connectedFor(ctx, null),
  tryOutside,
);
