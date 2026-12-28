"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  detectLanguage,
  HOUSE_ASKS,
  interpolate,
  parseInquiry,
  promotionalWarnings,
  type AutomationTrigger,
  type InboxView,
  type MessageTemplate,
} from "@pms/core";
import {
  DrizzleChannelRepository,
  DrizzlePropertyRepository,
  rawRows,
  sql,
  type PropertyAnswerSettings,
  type RuleRow,
  type ReviewRow,
  type ThreadDetail,
  type ThreadRow,
} from "@pms/db";
import { firstResponseKpi, renderTemplate, type FirstResponseKpi } from "@pms/jobs";
import { withPermission, type ActorCtx } from "@/server/with-permission";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";
import {
  assertThreadInProperty,
  capabilitiesFor,
  currentUserEmail,
  messaging,
  queueDelivery,
  queueThreadClose,
  saveTemplateBody,
  TRIGGERS,
} from "@/server/inbox";
import { agreeHours } from "@/server/hours";
import { replyDesk, reportProblem, urgentFirst, type ReplyDesk } from "@/server/replies";
import { ofInterest, requestViews, type RequestView } from "@/server/requests";
import { rightsOf } from "@/server/rights";
import { sendAt } from "./send-time";
import { snoozeUntil } from "./snooze";

const VIEWS: InboxView[] = [
  "needs_reply",
  "breaching_sla",
  "assigned_to_me",
  "unassigned",
  "inquiries",
  "arriving",
  "in_house",
  "snoozed",
  "closed",
  "all",
];
const threadScope = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: String(fd.get("propertyId")) }),
  subject: (fd: FormData) => ({ kind: "message_thread", id: String(fd.get("threadId")) }),
};
const todayIso = () => new Date().toISOString().slice(0, 10);
/** What somebody typed. A form sends every line end as two characters; a text here has one. */
const typed = (fd: FormData, name = "body"): string =>
  String(fd.get(name) ?? "").replace(/\r\n?/g, "\n");

export interface InboxListing {
  rows: ThreadRow[];
  counts: {
    open: number;
    unread: number;
    needsReply: number;
    breaching: number;
    assignedToMe: number;
  };
  properties: Array<{ id: string; title: string }>;
  view: InboxView;
  /** Who is looking, to tell their own unsent draft from a colleague's. */
  me: string;
  /** The newest change this list was drawn with; the page asks for a newer one while it is open. */
  stamp: string;
}

/** CXMSG-1: the properties whose channel manager has no Messages application, so the inbox can say so. */
export const messagingGaps = withPermission<[], Array<{ propertyId: string; title: string }>>(
  "message:read",
  { scope: "organization", audit: false },
  async (ctx) => {
    const events = await new DrizzleChannelRepository(ctx.tx, ctx.orgId).listEvents({
      openOnly: true,
      limit: 200,
    });
    const ids = new Set(
      events.filter((e) => e.type === "messages_app_missing").map((e) => e.propertyId),
    );
    if (ids.size === 0) return [];
    const titles = await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).list();
    return titles.filter((p) => ids.has(p.id)).map((p) => ({ propertyId: p.id, title: p.title }));
  },
);

export const listInbox = withPermission<
  [{ view?: string; propertyId?: string | null; provider?: string | null; q?: string | null }],
  InboxListing
>("message:read", { scope: "organization", audit: false }, async (ctx, f) => {
  const repo = await messaging(ctx);
  const view = VIEWS.includes(f.view as InboxView) ? (f.view as InboxView) : "needs_reply";
  const nowIso = new Date().toISOString();
  const rows = await repo.list({
    view,
    userId: ctx.userId,
    nowIso,
    today: todayIso(),
    propertyId: f.propertyId ?? null,
    provider: f.provider ?? null,
    search: f.q ?? null,
  });
  return {
    rows: view === "needs_reply" || view === "breaching_sla" ? urgentFirst(rows) : rows,
    counts: await repo.counts(ctx.userId, nowIso),
    properties: await repo.propertyIds(),
    view,
    me: ctx.userId,
    stamp: (await repo.pulse(ctx.userId, null, nowIso)).stamp,
  };
});

export interface ThreadView {
  detail: ThreadDetail;
  capabilities: ReturnType<typeof capabilitiesFor>;
  templates: Array<MessageTemplate & { warnings: string[] }>;
  users: Array<{ id: string; name: string }>;
  inquiry: ReturnType<typeof parseInquiry> | null;
  /** The Airbnb request this conversation is about, with its answers (spec 09 §9.12). */
  request: RequestView | null;
  mayAnswerRequest: boolean;
  /** The property's time zone: deadlines and snooze times read in it. */
  timeZone: string;
  /** What was asked, the answers, the stay beside it and what is waiting (spec 09 §9.2a). */
  desk: ReplyDesk;
}

/** Opening a thread marks it read; bodies are opened under `message:read` and audited. */
export const loadThread = withPermission<[{ threadId: string }], ThreadView | null>(
  "message:read",
  { scope: "organization", subject: (i) => ({ kind: "message_thread", id: i.threadId }) },
  async (ctx, { threadId }) => {
    const repo = await messaging(ctx);
    const detail = await repo.detail(threadId, new Date().toISOString());
    if (!detail) return null;
    if (detail.unreadCount > 0) await repo.markRead(threadId);
    const system = detail.messages.find((m) => m.authorType === "system");
    const asked = await repo.requestForThread(threadId);
    const request =
      asked && ofInterest(asked, detail.bookingId !== null, Date.now())
        ? ((await requestViews(ctx, [asked]))[0] ?? null)
        : null;
    return {
      detail,
      timeZone: detail.timezone,
      desk: await replyDesk(ctx, detail),
      capabilities: capabilitiesFor(detail),
      templates: await repo.listTemplates(),
      users: await repo.users(),
      request,
      mayAnswerRequest: request !== null && (await rightsOf(ctx))("booking:modify"),
      // read off the channel's own message only while no request tells it better
      inquiry:
        detail.kind === "inquiry" && system && !asked
          ? parseInquiry(system.body, system.sentAt)
          : null,
    };
  },
);

/** What the composer's forms get back: the text clears only on `ok`, an error shows above the button. */
export interface ComposerState {
  ok?: boolean;
  error?: string;
  /** A fresh value per success, so two sends in a row each clear the box. */
  at?: number;
  /** When it leaves, for a reply that waits; null when it is on its way. */
  later?: string | null;
}

async function timeZoneOf(ctx: ActorCtx, propertyId: string): Promise<string> {
  const [zone] = await rawRows<{ timezone: string }>(
    ctx.tx,
    sql`select timezone from property where id = ${propertyId}`,
  );
  return zone?.timezone ?? "UTC";
}

async function queueReply(ctx: ActorCtx, fd: FormData): Promise<ComposerState> {
  const t = await getTranslations({ locale: ctx.locale, namespace: "inbox" });
  const threadId = String(fd.get("threadId"));
  await assertThreadInProperty(ctx, threadId, String(fd.get("propertyId")));
  const body = typed(fd).trim();
  if (body === "") return { error: t("errors.emptyMessage") };
  const repo = await messaging(ctx);
  const now = new Date();
  const field = (name: string): string => String(fd.get(name) ?? "");
  const wantsLater = field("preset") !== "" || field("until") !== "";
  const scheduledFor = sendAt(
    { preset: field("preset"), until: field("until") },
    now,
    wantsLater ? await timeZoneOf(ctx, String(fd.get("propertyId"))) : "UTC",
  );
  if (wantsLater && scheduledFor === null) return { error: t("errors.sendTimePast") };
  const asks = field("asks").split(",").filter(Boolean);
  const original = typed(fd, "original").trim();
  const byModel = field("by") === "model";
  const id = await repo.queueGuestMessage(threadId, {
    authorType: "staff",
    authorId: ctx.userId,
    body,
    sentAt: now.toISOString(),
    templateId: field("templateId") || null,
    scheduledFor,
    holdIfReply: field("hold") !== "0",
    original: original && original !== body ? original : null,
    assist:
      asks.length > 0 || original || byModel
        ? {
            by: byModel ? "model" : "guide",
            asks,
            ...(original ? { translatedFrom: detectLanguage(original) ?? ctx.locale } : {}),
          }
        : null,
  });
  await repo.saveDraft(threadId, ctx.userId, "");
  if (scheduledFor === null) await queueDelivery(ctx, id);
  revalidatePath("/inbox");
  return { ok: true, at: Date.now(), later: scheduledFor };
}

/** MSG-3/MSG-6: the guest composer. Its only output is a queued guest message; notes have their own action. */
export const sendReplyAction = withPermission<[FormData], void>(
  "message:send",
  { ...threadScope, redact: ["body"] },
  async (ctx, fd) => {
    await queueReply(ctx, fd);
  },
);

/** The inbox composer's send, for `useActionState`: an expected failure comes back as text. */
export const sendReplyFormAction = withPermission<[ComposerState, FormData], ComposerState>(
  "message:send",
  {
    scope: "property",
    resolveScope: (_p, fd) => threadScope.resolveScope(fd),
    subject: (_p, fd) => threadScope.subject(fd),
    auditInput: (_p, fd) => ({ threadId: fd.get("threadId"), templateId: fd.get("templateId") }),
  },
  async (ctx, _prev, fd) => queueReply(ctx, fd),
);

/** MSG-3: an internal note. It cannot produce a guest message. */
export const addNoteAction = withPermission<[ComposerState, FormData], ComposerState>(
  "message:read",
  {
    scope: "property",
    resolveScope: (_p, fd) => threadScope.resolveScope(fd),
    subject: (_p, fd) => threadScope.subject(fd),
    auditInput: (_p, fd) => ({ threadId: fd.get("threadId") }),
  },
  async (ctx, _prev, fd) => {
    const t = await getTranslations({ locale: ctx.locale, namespace: "inbox" });
    const threadId = String(fd.get("threadId"));
    await assertThreadInProperty(ctx, threadId, String(fd.get("propertyId")));
    const body = typed(fd).trim();
    if (body === "") return { error: t("errors.emptyNote") };
    await (await messaging(ctx)).addNote(threadId, ctx.userId, body, new Date().toISOString());
    revalidatePath("/inbox");
    return { ok: true, at: Date.now() };
  },
);

export const retryMessageAction = withPermission<[FormData], void>(
  "message:send",
  threadScope,
  async (ctx, fd) => {
    await assertThreadInProperty(ctx, String(fd.get("threadId")), String(fd.get("propertyId")));
    const messageId = String(fd.get("messageId"));
    await (await messaging(ctx)).retry(messageId);
    await queueDelivery(ctx, messageId);
    revalidatePath("/inbox");
  },
);

export const assignThreadAction = withPermission<[FormData], void>(
  "message:read",
  threadScope,
  async (ctx, fd) => {
    await assertThreadInProperty(ctx, String(fd.get("threadId")), String(fd.get("propertyId")));
    const who = String(fd.get("assigneeId") ?? "");
    await (
      await messaging(ctx)
    ).assign(String(fd.get("threadId")), who === "" ? null : who === "me" ? ctx.userId : who);
    revalidatePath("/inbox");
  },
);

export const snoozeThreadAction = withPermission<[FormData], void>(
  "message:read",
  threadScope,
  async (ctx, fd) => {
    const propertyId = String(fd.get("propertyId"));
    await assertThreadInProperty(ctx, String(fd.get("threadId")), propertyId);
    // a preset or a custom wall time, both read in the property's time zone
    const until = snoozeUntil(
      { preset: String(fd.get("preset") ?? ""), until: String(fd.get("until") ?? "") },
      new Date(),
      await timeZoneOf(ctx, propertyId),
    );
    await (await messaging(ctx)).snooze(String(fd.get("threadId")), until);
    revalidatePath("/inbox");
  },
);

const stateSchema = z.enum(["open", "closed", "no_reply_needed"]);
/** Close, reopen and Booking.com's "no reply needed" (spec 09 §9.4); the provider hears about it from the worker. */
export const setThreadStateAction = withPermission<[FormData], void>(
  "message:close_thread",
  threadScope,
  async (ctx, fd) => {
    const threadId = String(fd.get("threadId"));
    const t = await assertThreadInProperty(ctx, threadId, String(fd.get("propertyId")));
    const state = stateSchema.parse(fd.get("state"));
    const caps = capabilitiesFor({
      provider: t.provider,
      providerThreadId: t.providerThreadId,
    } as never);
    if (state === "no_reply_needed" && !caps.noReplyNeeded)
      throw new HttpProblem(422, "unsupported", "This channel has no 'no reply needed' control");
    await (await messaging(ctx)).setState(threadId, state, String(fd.get("reason") ?? "") || null);
    if (state !== "open" && caps.closeThread)
      await queueThreadClose(
        ctx,
        threadId,
        state === "no_reply_needed" ? "no_reply_needed" : "resolved",
      );
    revalidatePath("/inbox");
  },
);

export const tagThreadAction = withPermission<[FormData], void>(
  "message:read",
  threadScope,
  async (ctx, fd) => {
    await assertThreadInProperty(ctx, String(fd.get("threadId")), String(fd.get("propertyId")));
    const tags = String(fd.get("tags") ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    await (await messaging(ctx)).setTags(String(fd.get("threadId")), tags);
    revalidatePath("/inbox");
  },
);

/** Composer preview with real values (spec 09 §9.3): what the guest will read, before send. */
export const previewTemplateAction = withPermission<
  [{ templateId: string; bookingId: string | null }],
  { text: string; missing: string[] } | null
>("template:read", { scope: "organization", audit: false }, async (ctx, i) => {
  const c = await container();
  return renderTemplate(ctx.tx, ctx.orgId, c.crypto, i.templateId, i.bookingId);
});

// ---- the reply desk (spec 09 §9.2a, §9.3, §9.4) ------------------------------------------------

interface InThread {
  threadId: string;
  propertyId: string;
}
const inThread = {
  scope: "property" as const,
  resolveScope: (i: InThread) => ({ kind: "property" as const, id: i.propertyId }),
  subject: (i: InThread) => ({ kind: "message_thread", id: i.threadId }),
};

/** Keep what a person has typed, for them and as a sign to colleagues that somebody is answering. */
export const saveDraftAction = withPermission<[InThread & { body: string }], void>(
  "message:send",
  { ...inThread, audit: false },
  async (ctx, i) => {
    await assertThreadInProperty(ctx, i.threadId, i.propertyId);
    await (await messaging(ctx)).saveDraft(i.threadId, ctx.userId, i.body);
  },
);

/** Send a waiting reply now, or take it back into the reply box. */
export const waitingReplyAction = withPermission<
  [InThread & { messageId: string; what: "now" | "back" }],
  { body: string } | null
>("message:send", inThread, async (ctx, i) => {
  await assertThreadInProperty(ctx, i.threadId, i.propertyId);
  const repo = await messaging(ctx);
  const m = (await repo.detail(i.threadId, new Date().toISOString()))?.messages.find(
    (x) => x.id === i.messageId,
  );
  // it left in the meantime, or a colleague took it back
  if (!m || (m.deliveryState !== "scheduled" && m.deliveryState !== "held")) return null;
  if (i.what === "now") {
    await repo.sendScheduledNow(m.id, new Date().toISOString());
    await queueDelivery(ctx, m.id);
  } else await repo.withdrawScheduled(m.id);
  revalidatePath("/inbox");
  return { body: m.original ?? m.body };
});

/** The reading was wrong: this does need a reply, or it does not. */
export const answerNeededAction = withPermission<[FormData], void>(
  "message:read",
  threadScope,
  async (ctx, fd) => {
    const threadId = String(fd.get("threadId"));
    await assertThreadInProperty(ctx, threadId, String(fd.get("propertyId")));
    await (await messaging(ctx)).setAnswerNeeded(threadId, fd.get("needed") === "1");
    revalidatePath("/inbox");
  },
);

const hour = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable()
  .optional();
const hoursSchema = z.object({
  propertyId: z.uuid(),
  bookingId: z.uuid(),
  checkIn: hour,
  checkOut: hour,
});
/** The hour a reply promised goes on the booking, and the cleaning and the door code follow. */
export const agreeHoursAction = withPermission<
  [z.infer<typeof hoursSchema>],
  { checkIn: string | null; checkOut: string | null }
>(
  "booking:modify",
  {
    schema: hoursSchema,
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    subject: (i) => ({ kind: "booking", id: i.bookingId }),
  },
  async (ctx, i) => {
    const was = await agreeHours(ctx, i.propertyId, i.bookingId, i);
    revalidatePath("/inbox");
    revalidatePath(`/reservations/${i.bookingId}`);
    return was;
  },
);

const houseSchema = z.object({
  propertyId: z.uuid(),
  ask: z.enum(HOUSE_ASKS),
  answer: z.enum(["yes", "no"]).nullable(),
});
/** An answer that holds for every guest of a property, given once. */
export const houseAnswerAction = withPermission<[z.infer<typeof houseSchema>], void>(
  "template:manage",
  {
    schema: houseSchema,
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
  },
  async (ctx, i) => {
    await (await messaging(ctx)).setHouseAnswer(i.propertyId, i.ask, i.answer);
    revalidatePath("/inbox");
    revalidatePath("/inbox/automation");
  },
);

const autoSchema = z.object({
  propertyId: z.uuid(),
  on: z.boolean(),
  minutes: z.number().int().min(1).max(120),
});
/** Whether a property answers by itself what its guide already says, and after how long. */
export const autoAnswerAction = withPermission<[z.infer<typeof autoSchema>], void>(
  "automation:manage",
  {
    schema: autoSchema,
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
  },
  async (ctx, i) => {
    await (await messaging(ctx)).setAutoAnswer(i.propertyId, i);
    revalidatePath("/inbox/automation");
  },
);

/** One property's answers for all the others: with thirty places, nobody sets this thirty times. */
export const copyAnswersAction = withPermission<[{ fromPropertyId: string }], number>(
  "automation:manage",
  {
    schema: z.object({ fromPropertyId: z.uuid() }),
    scope: "organization",
    subject: (i) => ({ kind: "property", id: i.fromPropertyId }),
  },
  async (ctx, i) => {
    const n = await (await messaging(ctx)).copyAnswerSettings(i.fromPropertyId);
    revalidatePath("/inbox/automation");
    return n;
  },
);

const problemSchema = z.object({
  threadId: z.uuid(),
  propertyId: z.uuid(),
  category: z.string().trim().min(1).max(60),
  severity: z.enum(["low", "normal", "high", "urgent"]),
  description: z.string().trim().min(1).max(2000),
});
/** What a guest reported becomes a repair job that knows the room, the stay and the conversation. */
export const reportProblemAction = withPermission<[z.infer<typeof problemSchema>], void>(
  "maintenance:create",
  { ...inThread, schema: problemSchema, redact: ["description"] },
  async (ctx, i) => {
    await assertThreadInProperty(ctx, i.threadId, i.propertyId);
    await reportProblem(ctx, i);
    revalidatePath("/inbox");
    revalidatePath("/operations");
  },
);

/** Asked every few seconds while the inbox is open: has anything moved, and who is typing here? */
export const inboxPulseAction = withPermission<
  [{ threadId: string | null }],
  { stamp: string; writing: string[] }
>("message:read", { scope: "organization", audit: false }, async (ctx, i) =>
  (await messaging(ctx)).pulse(ctx.userId, i.threadId, new Date().toISOString()),
);

// ---- templates ------------------------------------------------------------------------------

export const listTemplates = withPermission<[], Array<MessageTemplate & { warnings: string[] }>>(
  "template:read",
  { scope: "organization", audit: false },
  async (ctx) => (await messaging(ctx)).listTemplates(),
);

const templateSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  category: z.string().min(1),
  locale: z.string().min(2).max(5),
  channelScope: z.array(z.string()).nullable(),
  body: z.string().min(1),
});
/** AUTO-7: the editor warns on promotional patterns; the warning is stored with the template. */
export const saveTemplateAction = withPermission<[FormData], void>(
  "template:manage",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "message_template", id: String(fd.get("id") ?? "new") }),
  },
  async (ctx, fd) => {
    const scope = fd.getAll("channelScope").map(String).filter(Boolean);
    const t = templateSchema.parse({
      id: String(fd.get("id") ?? "") || undefined,
      name: fd.get("name"),
      category: fd.get("category"),
      locale: fd.get("locale"),
      channelScope: scope.length ? scope : null,
      body: typed(fd),
    });
    await (
      await messaging(ctx)
    ).saveTemplate({
      ...t,
      id: t.id ?? null,
      warnings: promotionalWarnings(t.body),
      createdBy: ctx.userId,
    });
    revalidatePath("/inbox/templates");
  },
);

export const archiveTemplateAction = withPermission<[FormData], void>(
  "template:manage",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "message_template", id: String(fd.get("id")) }),
  },
  async (ctx, fd) => {
    await (await messaging(ctx)).archiveTemplate(String(fd.get("id")));
    revalidatePath("/inbox/templates");
  },
);

// ---- automation (spec 09 §9.5) --------------------------------------------------------------

export interface AutomationView {
  rules: RuleRow[];
  templates: MessageTemplate[];
  properties: PropertyAnswerSettings[];
  runs: Awaited<ReturnType<Awaited<ReturnType<typeof messaging>>["runs"]>>;
  stats: Awaited<ReturnType<Awaited<ReturnType<typeof messaging>>["automationStats"]>>;
}

export const loadAutomation = withPermission<[], AutomationView>(
  "template:read",
  { scope: "organization", audit: false },
  async (ctx) => {
    const repo = await messaging(ctx);
    return {
      rules: await repo.listRules(),
      templates: await repo.listTemplates(),
      properties: await repo.answerSettings(),
      runs: await repo.runs(),
      stats: await repo.automationStats(new Date(Date.now() - 30 * 86_400_000).toISOString()),
    };
  },
);

const ruleSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  trigger: z.enum(TRIGGERS as [AutomationTrigger, ...AutomationTrigger[]]),
  offsetDays: z.coerce.number().int().nullable(),
  atLocalTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable(),
  templateId: z.string().min(1),
  quietFrom: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable(),
  quietTo: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable(),
  providers: z.array(z.string()),
  minNights: z.coerce.number().int().nullable(),
});
export const saveRuleAction = withPermission<[FormData], void>(
  "automation:manage",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "automation_rule", id: String(fd.get("id") ?? "new") }),
  },
  async (ctx, fd) => {
    const opt = (k: string) => (String(fd.get(k) ?? "").trim() === "" ? null : String(fd.get(k)));
    const r = ruleSchema.parse({
      id: String(fd.get("id") ?? "") || undefined,
      name: fd.get("name"),
      trigger: fd.get("trigger"),
      offsetDays: opt("offsetDays"),
      atLocalTime: opt("atLocalTime"),
      templateId: fd.get("templateId"),
      quietFrom: opt("quietFrom"),
      quietTo: opt("quietTo"),
      providers: fd.getAll("providers").map(String).filter(Boolean),
      minNights: opt("minNights"),
    });
    const conditions: Record<string, unknown> = {};
    if (r.providers.length) conditions.providers = r.providers;
    if (r.minNights !== null) conditions.minNights = r.minNights;
    const propertyIds = fd.getAll("propertyIds").map(String).filter(Boolean);
    if (propertyIds.length) conditions.propertyIds = propertyIds;
    const repo = await messaging(ctx);
    // the board edits a rule and its message together: a changed body updates the rule's template
    await saveTemplateBody(repo, r.templateId, typed(fd), ctx.userId);
    await repo.saveRule({ ...r, id: r.id ?? null, conditions, createdBy: ctx.userId });
    revalidatePath("/inbox/automation");
  },
);

export const toggleRuleAction = withPermission<[FormData], void>(
  "automation:manage",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "automation_rule", id: String(fd.get("id")) }),
  },
  async (ctx, fd) => {
    await (await messaging(ctx)).setRuleEnabled(String(fd.get("id")), fd.get("enabled") === "1");
    revalidatePath("/inbox/automation");
  },
);

/** AUTO-6: the per-property kill switch. */
export const killSwitchAction = withPermission<[FormData], void>(
  "automation:manage",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
  },
  async (ctx, fd) => {
    await (await messaging(ctx)).setKillSwitch(String(fd.get("propertyId")), fd.get("on") === "1");
    revalidatePath("/inbox/automation");
  },
);

/** AUTO-5: render the rule's template against the next upcoming booking and mail it to the signed-in user. */
export const testSendAction = withPermission<
  [FormData],
  { text: string; missing: string[]; sentTo: string | null; bookingId: string | null }
>(
  "automation:manage",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "automation_rule", id: String(fd.get("id")) }),
  },
  async (ctx, fd) => {
    const c = await container();
    const repo = await messaging(ctx);
    const rule = (await repo.listRules()).find((r) => r.id === String(fd.get("id")));
    if (!rule) throw new HttpProblem(404, "not_found", "Rule not found");
    const next = await repo.nextUpcomingBooking(todayIso());
    const rendered = await renderTemplate(
      ctx.tx,
      ctx.orgId,
      c.crypto,
      rule.templateId,
      next?.id ?? null,
    );
    if (!rendered) throw new HttpProblem(404, "not_found", "Template not found");
    const to = await currentUserEmail(ctx);
    if (to)
      await c.mailer.send({
        to,
        template: "automation_test",
        locale: ctx.locale,
        params: { rule: rule.name, body: rendered.text, missing: rendered.missing.join(", ") },
      });
    return {
      text: rendered.text,
      missing: rendered.missing,
      sentTo: to,
      bookingId: next?.id ?? null,
    };
  },
);

export const loadKpi = withPermission<[{ days: number }], FirstResponseKpi>(
  "message:read",
  { scope: "organization", audit: false },
  async (ctx, { days }) => {
    const c = await container();
    const now = Date.now();
    return firstResponseKpi(ctx.tx, ctx.orgId, c.crypto, {
      sinceIso: new Date(now - days * 86_400_000).toISOString(),
      nowIso: new Date(now).toISOString(),
    });
  },
);

// ---- reviews (spec 09 §9.7) ----------------------------------------------------------------

export const listReviews = withPermission<
  [
    {
      propertyId?: string | null;
      provider?: string | null;
      minRating?: number | null;
      responseState?: string | null;
    },
  ],
  { rows: ReviewRow[]; properties: Array<{ id: string; title: string }> }
>("review:read", { scope: "organization", audit: false }, async (ctx, f) => {
  const repo = await messaging(ctx);
  return { rows: await repo.listReviews(f), properties: await repo.propertyIds() };
});

export const respondReviewAction = withPermission<[FormData], void>(
  "review:respond",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (fd) => ({ kind: "review", id: String(fd.get("reviewId")) }),
  },
  async (ctx, fd) => {
    const repo = await messaging(ctx);
    const review = (await repo.listReviews({ propertyId: String(fd.get("propertyId")) })).find(
      (r) => r.id === String(fd.get("reviewId")),
    );
    if (!review) throw new HttpProblem(404, "not_found", "Review not found");
    if (!review.canRespond)
      throw new HttpProblem(422, "unsupported", "This channel does not accept responses");
    const body = typed(fd).trim();
    if (body === "") throw new HttpProblem(422, "empty", "Write something first");
    const id = await repo.queueReviewResponse(review.id, body, ctx.userId);
    await queueDelivery(ctx, `review:${id}`);
    revalidatePath("/reviews");
  },
);

const guestReviewSchema = z.object({
  cleanliness: z.coerce.number().int().min(1).max(5),
  respect_house_rules: z.coerce.number().int().min(1).max(5),
  communication: z.coerce.number().int().min(1).max(5),
  publicReview: z.string().trim().min(1).max(2000),
  privateReview: z.string().trim().max(2000),
  isRecommended: z.boolean(),
});
/** Airbnb: review the guest, which also reveals their review of the stay (spec 09 §9.7). Queued; the worker delivers. */
export const reviewGuestAction = withPermission<[FormData], void>(
  "review:respond",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (fd) => ({ kind: "review", id: String(fd.get("reviewId")) }),
    redact: ["publicReview", "privateReview"],
  },
  async (ctx, fd) => {
    const repo = await messaging(ctx);
    const review = (await repo.listReviews({ propertyId: String(fd.get("propertyId")) })).find(
      (r) => r.id === String(fd.get("reviewId")),
    );
    if (!review) throw new HttpProblem(404, "not_found", "Review not found");
    if (!review.provider.toLowerCase().includes("airbnb"))
      throw new HttpProblem(422, "unsupported", "Only Airbnb asks hosts to review guests");
    const g = guestReviewSchema.parse({
      cleanliness: fd.get("cleanliness"),
      respect_house_rules: fd.get("respect_house_rules"),
      communication: fd.get("communication"),
      publicReview: fd.get("publicReview") ?? "",
      privateReview: fd.get("privateReview") ?? "",
      isRecommended: fd.get("isRecommended") === "1",
    });
    const queued = await repo.queueGuestReview(review.id, {
      scores: [
        { category: "cleanliness", rating: g.cleanliness },
        { category: "respect_house_rules", rating: g.respect_house_rules },
        { category: "communication", rating: g.communication },
      ],
      publicReview: g.publicReview,
      ...(g.privateReview ? { privateReview: g.privateReview } : {}),
      isRecommended: g.isRecommended,
    });
    if (!queued) throw new HttpProblem(409, "already_reviewed", "Already reviewed");
    await queueDelivery(ctx, `guest_review:${review.id}`);
    revalidatePath("/reviews");
  },
);

/** Used by the composer to show what a template says for this thread; wraps interpolate for clients without a booking. */
export const interpolatePreview = withPermission<
  [{ body: string; guestName: string; propertyTitle: string }],
  { text: string; missing: string[] }
>("template:read", { scope: "organization", audit: false }, async (_ctx, i) => {
  const first = i.guestName.split(" ")[0] ?? "there";
  return interpolate(i.body, { guest: { first_name: first }, property: { name: i.propertyTitle } });
});
