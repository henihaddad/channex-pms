import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { SYSTEM_ROLE_TABLE, type Permission } from "@pms/authz";
import {
  assistantAddress,
  assistantSettings,
  DomainError,
  FakeAssistant,
  type AssistantAddress,
  type AssistantFailure,
  type AssistantFeature,
  type AssistantModel,
  type AssistantPort,
  type AssistantSettings,
  type Known,
  type Rewrite,
  rewriteText,
  translateText,
  writeDraft,
  type Written,
  type WritingStyle,
} from "@pms/core";
import {
  DrizzleAssistantRepository,
  DrizzleIdentityRepository,
  type AssistantConnection,
} from "@pms/db";
import { draftMaterial, type DraftMaterial } from "@pms/jobs";
import { container } from "./container";
import { notFound } from "./errors";
import { assertThreadInProperty, messaging } from "./inbox";
import { testHooksEnabled } from "./test-hooks";
import type { ActorCtx, AfterCtx } from "./with-permission";

/**
 * The organization's own model (spec 09 §9.3a). Everything here is split in two: what a request needs
 * is read behind the permission check, the request itself runs after that transaction has ended.
 */

/** `off`: nobody connected a model, or this use of it is switched off. */
export type AssistantReply = Written | { ok: false; why: "off" };

/** The connection with its key: lives for one request on the server, never in a response. */
export interface Connected {
  connection: AssistantConnection;
  key: string | null;
}

export async function assistantRepo(ctx: Pick<ActorCtx, "tx" | "orgId">) {
  return new DrizzleAssistantRepository(ctx.tx, ctx.orgId, (await container()).crypto);
}

export async function connectedFor(
  ctx: ActorCtx,
  feature: AssistantFeature | null,
): Promise<Connected | null> {
  const repo = await assistantRepo(ctx);
  const connection = await repo.get();
  if (!connection || (feature !== null && !connection.features.includes(feature))) return null;
  return { connection, key: await repo.key() };
}

/** The adapter, loaded only when somebody asks a model something. */
export async function openAssistant(
  at: AssistantAddress & { key: string | null },
): Promise<AssistantPort> {
  // the end-to-end tests connect a stand-in: no real key, no network
  if (testHooksEnabled() && at.key?.startsWith("demo-"))
    return new FakeAssistant(undefined, at.key === "demo-wrong" ? "bad_key" : undefined);
  const { ClaudeAssistant, CompatibleAssistant } = await import("@pms/connectivity/assistant");
  return at.provider === "claude"
    ? new ClaudeAssistant(at.key ?? "")
    : new CompatibleAssistant(at.baseUrl ?? "", at.key);
}

const styleOf = (c: AssistantConnection): WritingStyle => ({
  tone: c.tone,
  instructions: c.instructions,
});

/** One question to the model, and a note of how it went for the settings page. No text is logged. */
async function ask(
  c: Connected,
  after: AfterCtx,
  what: string,
  run: (port: AssistantPort, model: string) => Promise<Written>,
): Promise<Written> {
  const started = Date.now();
  let answer: Written;
  try {
    answer = await run(await openAssistant({ ...c.connection, key: c.key }), c.connection.model);
  } catch (e) {
    after.log.error({ what, err: e instanceof Error ? e.name : "unknown" }, "assistant.failed");
    answer = { ok: false, why: "unreachable" };
  }
  const why: AssistantFailure | null = answer.ok ? null : answer.why;
  after.log.info({ what, why, ms: Date.now() - started }, "assistant.asked");
  await after.write(async (tx) =>
    (await assistantRepo({ tx, orgId: after.orgId })).note(why, new Date().toISOString()),
  );
  return answer;
}

export interface InThread {
  threadId: string;
  propertyId: string;
}

async function detailOf(ctx: ActorCtx, at: InThread) {
  await assertThreadInProperty(ctx, at.threadId, at.propertyId);
  const detail = await (await messaging(ctx)).detail(at.threadId, new Date().toISOString());
  if (!detail) throw notFound();
  return detail;
}

/** What a reply is made of: gathered inside the transaction, written outside it. */
export async function readForDraft(
  ctx: ActorCtx,
  at: InThread & { decided: string[] },
): Promise<{ connected: Connected; material: DraftMaterial } | null> {
  const connected = await connectedFor(ctx, "draft");
  if (!connected) return null;
  const { crypto, clock } = await container();
  const deps = { tx: ctx.tx, orgId: ctx.orgId, crypto, clock };
  return {
    connected,
    material: await draftMaterial(deps, await detailOf(ctx, at), at.decided),
  };
}

export async function draftOutside(
  found: { connected: Connected; material: DraftMaterial } | null,
  after: AfterCtx,
): Promise<AssistantReply> {
  if (!found) return { ok: false, why: "off" };
  const { connected: c, material: m } = found;
  return ask(c, after, "draft", (port, model) =>
    writeDraft(port, model, m.facts, {
      known: m.known,
      language: m.language,
      sure: m.sure,
      staffLanguage: after.locale,
      style: styleOf(c.connection),
    }),
  );
}

interface ForText {
  connected: Connected;
  /** Who and what must stay here. */
  known: Known;
}

/** For changes to a text: the connection, and a guest's message when it is about one. */
export async function readForText<T extends object = object>(
  ctx: ActorCtx,
  at: InThread,
  feature: AssistantFeature,
  more?: (detail: Awaited<ReturnType<typeof detailOf>>) => T,
): Promise<(ForText & T) | null> {
  const connected = await connectedFor(ctx, feature);
  if (!connected) return null;
  const detail = await detailOf(ctx, at);
  const known = await (await assistantRepo(ctx)).known(at.propertyId, detail.booking?.id ?? null);
  return {
    connected,
    known: { ...known, names: [detail.guestName, ...known.names] },
    ...(more ? more(detail) : ({} as T)),
  };
}

export async function rewriteOutside(
  found: ForText | null,
  after: AfterCtx,
  text: string,
  how: Rewrite,
): Promise<AssistantReply> {
  if (!found) return { ok: false, why: "off" };
  const { connected: c, known } = found;
  return ask(c, after, "rewrite", (port, model) =>
    rewriteText(port, model, text, how, { known, style: styleOf(c.connection) }),
  );
}

export async function translateOutside(
  found: ForText | null,
  after: AfterCtx,
  text: string,
  to: string,
): Promise<AssistantReply> {
  if (!found) return { ok: false, why: "off" };
  return ask(found.connected, after, "translate", (port, model) =>
    translateText(port, model, text, to, { known: found.known }),
  );
}

/** A guest's message for translating: only one of theirs, in this conversation. */
export const readGuestMessage = (
  ctx: ActorCtx,
  at: InThread & { messageId: string },
): Promise<(ForText & { text: string }) | null> =>
  readForText(ctx, at, "translate", (detail) => {
    const m = detail.messages.find((x) => x.id === at.messageId && x.direction === "inbound");
    if (!m) throw notFound();
    return { text: m.body };
  });

/** The translation is kept with the message, so a colleague does not ask again. */
export async function translateMessageOutside(
  found: (ForText & { text: string }) | null,
  after: AfterCtx,
  at: InThread & { messageId: string },
): Promise<AssistantReply> {
  const answer = await translateOutside(found, after, found?.text ?? "", after.locale);
  if (answer.ok)
    await after.write(async (tx) =>
      (await messaging({ tx, orgId: after.orgId })).saveTranslation(at.threadId, at.messageId, {
        language: after.locale,
        text: answer.text,
      }),
    );
  return answer;
}

/** Whether to offer somebody a setting they could actually change. */
export async function mayDo(ctx: ActorCtx, permission: Permission): Promise<boolean> {
  const grants = await new DrizzleIdentityRepository(ctx.tx).listGrantsForSubject(
    "user",
    ctx.userId,
  );
  return grants.some(
    (g) =>
      g.scopeType === "organization" &&
      g.roleKey !== null &&
      SYSTEM_ROLE_TABLE[g.roleKey as keyof typeof SYSTEM_ROLE_TABLE]?.allow.has(permission),
  );
}

// ---- Settings → AI assistant ---------------------------------------------------------------

/** `address`: what was typed is not one; `off`: nothing is connected. */
export type ModelsAnswer =
  { ok: true; models: AssistantModel[] } | { ok: false; why: AssistantFailure | "address" | "off" };
export type ConnectAnswer = { ok: true } | { ok: false; why: AssistantFailure | "address" };

export interface AssistantPage {
  connection: AssistantConnection | null;
  /** Many organizations share this server, so only Claude can be chosen. */
  shared: boolean;
  mayChange: boolean;
}

export async function loadAssistantPage(ctx: ActorCtx): Promise<AssistantPage> {
  return {
    connection: await (await assistantRepo(ctx)).get(),
    shared: (await container()).hosted,
    mayChange: await mayDo(ctx, "org:update"),
  };
}

interface Typed {
  provider: string;
  baseUrl: string | null;
  key: string | null;
}

/** What a key can use. The check a person sees before anything is saved. */
export async function modelsAt(typed: Typed): Promise<ModelsAnswer> {
  try {
    const at = assistantAddress(typed, { shared: (await container()).hosted });
    const key = typed.key || null;
    if (at.provider === "claude" && !key) return { ok: false, why: "bad_key" };
    return await (await openAssistant({ ...at, key })).models();
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, why: "address" };
    throw e;
  }
}

/** Checks the key once more and saves the connection with who accepted it. */
export async function connectOutside(
  _found: null,
  after: AfterCtx,
  input: Typed & AssistantSettings,
): Promise<ConnectAnswer> {
  const answer = await modelsAt(input);
  if (!answer.ok) return { ok: false, why: answer.why === "off" ? "unreachable" : answer.why };
  const model = answer.models.find((m) => m.id === input.model);
  if (!model) return { ok: false, why: "no_model" };
  const at = assistantAddress(input, { shared: (await container()).hosted });
  await after.write(async (tx) =>
    (await assistantRepo({ tx, orgId: after.orgId })).connect(
      { ...at, ...assistantSettings({ ...input, modelName: model.name }), key: input.key || null },
      after.userId,
      new Date().toISOString(),
    ),
  );
  revalidatePath("/settings/assistant");
  return { ok: true };
}

/** A guest who does not exist asks about a place that does not either: nothing real is sent. */
export async function tryOutside(c: Connected | null, after: AfterCtx): Promise<AssistantReply> {
  if (!c) return { ok: false, why: "off" };
  const t = await getTranslations({ locale: after.locale, namespace: "assistant.sample" });
  return ask(c, after, "sample", (port, model) =>
    writeDraft(
      port,
      model,
      {
        guest: [t("question")],
        guestName: "Ana",
        before: null,
        decided: [t("decided")],
        guide: [{ kind: t("guideTitle"), text: t("guide") }],
        stay: [],
        propertyName: "Casa Azul",
      },
      {
        known: { names: ["Ana"], secrets: [] },
        language: after.locale,
        staffLanguage: after.locale,
        style: styleOf(c.connection),
      },
    ),
  );
}
