"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { AUTOMATION_TRIGGERS, type MessageProblem } from "@pms/core";
import type { Trial } from "@pms/jobs";
import {
  addReadyMade,
  automaticPage,
  bringBack,
  editorPage,
  keepMessage,
  lookAt,
  putAway,
  stopPlace,
  switchBack,
  switchMessages,
  testMail,
  tryDraft,
  type AutomaticPage,
  type DraftInput,
  type EditorStart,
  type GuestLook,
  type MessageEditorPage,
  type NewNames,
  type Switched,
  type WasOn,
  type Whose,
} from "@/server/automatic";
import { resolveLocale } from "@/i18n/request";
import { lackWords } from "@/components/automatic/words";
import { container } from "@/server/container";
import { withPermission } from "@/server/with-permission";

/** Automatic messages (spec 09 §9.5), for the property manager and guest relations. */
const uuid = z.uuid();
const everywhere = { scope: "organization" as const };
const reading = { ...everywhere, audit: false };
const hour = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const language = z.string().regex(/^[a-z]{2}(-[A-Za-z]{2,4})?$/);
const nights = z.int().min(1).max(365).optional();
const draft = z.object({
  name: z.string().max(80),
  trigger: z.enum(AUTOMATION_TRIGGERS),
  offsetDays: z.int().min(0).max(90).nullable(),
  atLocalTime: hour.nullable(),
  conditions: z.object({
    providers: z.array(z.string().max(40)).max(40).optional(),
    propertyIds: z.array(uuid).max(5_000).optional(),
    minNights: nights,
    maxNights: nights,
    skipLate: z.boolean().optional(),
    freeBefore: z.boolean().optional(),
    freeAfter: z.boolean().optional(),
  }),
  texts: z.record(language, z.string().max(6_000)),
  mainLocale: language,
  quietHours: z.object({ from: hour, to: hour }).nullable(),
}) as unknown as z.ZodType<DraftInput>;
const whose = z.object({ guest: uuid.nullable(), place: uuid.nullable() });
const wasOn = z.object({ id: uuid, enabled: z.boolean(), since: z.string().max(40).nullable() });
const written = { id: uuid.nullable(), draft };
const one = (id: string | null) => ({ kind: "automation_rule", id: id ?? "new" });
/** The words stay out of the activity log; what changed about the message goes in. */
const without = ({ texts, ...d }: DraftInput) => ({ ...d, languages: Object.keys(texts) });
const changed = () => revalidatePath("/inbox/automation", "layout");

/** The words of the person who acts, whatever they are for. */
const words = async () =>
  getTranslations({ locale: await resolveLocale(), namespace: "automatic" });
async function names(): Promise<NewNames> {
  const t = await words();
  return {
    ready: (key) => t(`ready.${key}`),
    copyOf: (name) => t("editor.copyOf", { name }),
  };
}

export const loadAutomatic = withPermission<[Whose], AutomaticPage>(
  "template:read",
  { ...reading, schema: whose },
  (ctx, w) => automaticPage(ctx, w),
);

export const loadMessage = withPermission<[EditorStart], MessageEditorPage>(
  "template:read",
  reading,
  async (ctx, from) => editorPage(ctx, from, await names()),
);

/** What one guest would read of a message that is being written. */
export const lookAtDraftAction = withPermission<
  [{ id: string | null; draft: DraftInput; whose: Whose }],
  GuestLook | null
>("template:read", { ...reading, schema: z.object({ ...written, whose }) }, (ctx, i) =>
  lookAt(ctx, i.whose, i),
);

export const tryDraftAction = withPermission<
  [{ id: string | null; draft: DraftInput }],
  Trial | null
>("template:read", { ...reading, schema: z.object(written) }, (ctx, i) => tryDraft(ctx, i));

export const addReadyMadeAction = withPermission<[string[]], string[]>(
  "automation:manage",
  { ...everywhere, schema: z.array(z.string().max(40)).min(1).max(20), subject: () => one(null) },
  async (ctx, keys) => {
    const ids = await addReadyMade(ctx, keys, (await names()).ready);
    changed();
    return ids;
  },
);

export const keepMessageAction = withPermission<
  [{ id: string | null; draft: DraftInput; madeFrom: string | null }],
  { id: string } | { problems: MessageProblem[] }
>(
  "automation:manage",
  {
    ...everywhere,
    schema: z.object({ ...written, madeFrom: z.string().max(40).nullable() }),
    subject: (i) => one(i.id),
    auditInput: (i) => without(i.draft),
  },
  async (ctx, i) => {
    const r = await keepMessage(ctx, i);
    changed();
    return r;
  },
);

export const switchMessagesAction = withPermission<
  [{ ids: string[]; on: boolean; late: boolean | null }],
  Switched
>(
  "automation:manage",
  {
    ...everywhere,
    schema: z.object({
      ids: z.array(uuid).min(1).max(200),
      on: z.boolean(),
      late: z.boolean().nullable(),
    }),
    subject: (i) => one(i.ids.length === 1 ? i.ids[0]! : null),
  },
  async (ctx, i) => {
    const r = await switchMessages(ctx, i);
    if (r.done) changed();
    return r;
  },
);

export const switchBackAction = withPermission<[WasOn[]], void>(
  "automation:manage",
  { ...everywhere, schema: z.array(wasOn).max(200), subject: (w) => one(w[0]?.id ?? null) },
  async (ctx, was) => {
    await switchBack(ctx, was);
    changed();
  },
);

export const putAwayAction = withPermission<[string[]], WasOn[]>(
  "automation:manage",
  { ...everywhere, schema: z.array(uuid).min(1).max(200), subject: (ids) => one(ids[0] ?? null) },
  async (ctx, ids) => {
    const was: WasOn[] = [];
    for (const id of ids) was.push(await putAway(ctx, id));
    changed();
    return was;
  },
);

export const bringBackAction = withPermission<[WasOn[]], void>(
  "automation:manage",
  { ...everywhere, schema: z.array(wasOn).max(200), subject: (w) => one(w[0]?.id ?? null) },
  async (ctx, was) => {
    for (const w of was) await bringBack(ctx, w);
    changed();
  },
);

/** AUTO-5: the message to one's own mailbox, as the guest on the page would read it. */
export const testMailAction = withPermission.outside<
  [{ id: string | null; draft: DraftInput; whose: Whose }],
  Awaited<ReturnType<typeof testMail>>,
  { to: string | null }
>(
  "automation:manage",
  {
    ...everywhere,
    schema: z.object({ ...written, whose }),
    subject: (i) => one(i.id),
    auditInput: (i) => without(i.draft),
  },
  (ctx, i) => testMail(ctx, i),
  async (mail, _after, i) => {
    if (!mail) return { to: null };
    const locale = await resolveLocale();
    const missing = mail.missing.length > 0 ? lackWords(await words(), mail.missing, locale) : "";
    await (
      await container()
    ).mailer.send({
      to: mail.to,
      template: "automation_test",
      locale,
      params: { rule: i.draft.name, body: mail.body, missing },
    });
    return { to: mail.to };
  },
);

/** AUTO-6: a place that sends nothing by itself, until somebody lets it again. */
export const stopPlaceAction = withPermission<[{ propertyId: string; on: boolean }], void>(
  "automation:manage",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    schema: z.object({ propertyId: uuid, on: z.boolean() }),
  },
  async (ctx, i) => {
    await stopPlace(ctx, i);
    changed();
  },
);
