"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { READY_MESSAGES } from "@pms/jobs";
import {
  messageLibrary,
  previewTemplate,
  setReadyMessages,
  templateDesk,
} from "@/server/message-library";
import { withPermission } from "@/server/with-permission";

/** What nearly every guest has to hear, ready to be switched on (spec 09 §9.5a). */
export const loadMessageLibrary = withPermission(
  "template:read",
  { scope: "organization", audit: false },
  (ctx, wish: { listing: string | null; language: string | null }) => messageLibrary(ctx, wish),
);

const switches = z.object({
  keys: z.array(z.enum(READY_MESSAGES.map((m) => m.key))).min(1),
  on: z.boolean(),
});
export const setReadyMessagesAction = withPermission<[z.infer<typeof switches>], void>(
  "automation:manage",
  {
    scope: "organization",
    schema: switches,
    subject: (i) => ({ kind: "automation_rule", id: i.keys.join(",") }),
  },
  async (ctx, i) => {
    const t = await getTranslations("readyMessages.names");
    await setReadyMessages(ctx, i.keys, i.on, (key) => t(key));
    revalidatePath("/inbox/automation", "layout");
  },
);

const draft = z.object({
  body: z.string().max(8_000),
  language: z.string().min(2).max(5),
  listing: z.string().nullable(),
});
/** What a text looks like to a guest, while it is typed. */
export const previewTemplateAction = withPermission(
  "template:read",
  { scope: "organization", audit: false, schema: draft },
  (ctx, i: z.infer<typeof draft>) => previewTemplate(ctx, i),
);

/** The host's own texts with what sends them (spec 09 §9.3). */
export const loadTemplateDesk = withPermission(
  "template:read",
  { scope: "organization", audit: false },
  (ctx) => templateDesk(ctx),
);
