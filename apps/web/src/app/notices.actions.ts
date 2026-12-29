"use server";

import { z } from "zod";
import { NOTICE_TOPICS, pushPayload, testText, type PushOutcome } from "@pms/core";
import { container } from "@/server/container";
import { deviceToTest, MINE, noticeChoices, saveChoices } from "@/server/notices";
import { withPermission } from "@/server/with-permission";

export const loadNoticeChoices = withPermission(
  "notification:manage_own",
  { ...MINE },
  async (ctx) => ({
    choices: await noticeChoices(ctx),
    nowIso: (await container()).clock.now().toString(),
  }),
);

const hour = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const choices = z.object({
  topics: z.partialRecord(
    z.enum(NOTICE_TOPICS),
    z.object({ push: z.boolean(), mail: z.boolean() }),
  ),
  everyMessage: z.boolean().optional(),
  discreet: z.boolean().optional(),
  quiet: z.object({ on: z.boolean(), from: hour, to: hour }),
  zone: z.string().max(64).optional(),
});

/** Every switch of one's notification settings saves itself. */
export const saveNoticeChoicesAction = withPermission<[z.infer<typeof choices>], void>(
  "notification:manage_own",
  { ...MINE, schema: choices },
  (ctx, input) => saveChoices(ctx, input),
);

/** One notification to one of their own devices, right now, whatever the hour. */
export const testDeviceAction = withPermission.outside<
  [string],
  Awaited<ReturnType<typeof deviceToTest>>,
  PushOutcome
>(
  "notification:manage_own",
  { ...MINE, schema: z.uuid() },
  (ctx, id) => deviceToTest(ctx, id),
  async (found) => {
    if (!found) return "gone";
    const { push, config, clock } = await container();
    const { target, key, count, locale, path } = found;
    const what = { ...testText(locale), path, tag: "test", urgent: false };
    const at = clock.now().toString();
    const payload = pushPayload({ ...what, count, lang: locale, at }, config.NEXT_PUBLIC_APP_URL);
    return push.send(
      target,
      { payload: JSON.stringify(payload), urgent: true, ttlSeconds: 60 },
      key,
    );
  },
);
