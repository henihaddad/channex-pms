import {
  channelCapabilities,
  GUEST_LANGUAGES,
  messageProblems,
  MOMENTS,
  READY_MADE,
  readyMade,
  tidyTexts,
  type AutomationTrigger,
  type Hours,
  type MessageProblem,
  type RuleConditions,
  type Step,
} from "@pms/core";
import {
  DrizzleJourneyRepository,
  DrizzleMessagingRepository,
  rawRows,
  sql,
  type AutomaticMessage,
  type JourneyGuest,
  type LoggedMessage,
  type MessageRun,
  type PropertyAnswerSettings,
} from "@pms/db";
import {
  guestJourney,
  momentPassed,
  tryMessage,
  type GuestJourney,
  type JourneyDeps,
  type Trial,
} from "@pms/jobs";
import { resolveLocale } from "@/i18n/request";
import { container } from "./container";
import { notFound } from "./errors";
import { currentUserEmail } from "./inbox";
import { portfolioToday } from "./portfolio-day";
import { rightsOf } from "./rights";
import type { ActorCtx } from "./with-permission";

/**
 * Automatic messages: the guest journey as its host writes it (spec 09 §9.5). Personas: the
 * property manager and guest relations. The page, its editor, the inbox and the API all read here.
 */

/** A message as the editor holds it. */
export interface DraftInput {
  name: string;
  trigger: AutomationTrigger;
  offsetDays: number | null;
  atLocalTime: string | null;
  conditions: RuleConditions;
  texts: Record<string, string>;
  mainLocale: string;
  quietHours: Hours | null;
}

export interface ListedMessage extends DraftInput {
  id: string;
  enabled: boolean;
  /** The last 30 days. */
  sent: number;
  failed: number;
  late: number;
  /** Waiting for something right now. */
  held: number;
}

/** One guest and what they read, in its order. */
export interface GuestLook {
  /** Null for the invented guest of a host nobody has booked with yet. */
  bookingId: string | null;
  name: string | null;
  propertyId: string;
  propertyTitle: string;
  provider: string;
  arrivalDate: string;
  departureDate: string;
  timezone: string;
  checkInTime: string;
  checkOutTime: string;
  threadId: string | null;
  messages: LookedMessage[];
}
export interface LookedMessage {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  enabled: boolean;
  text: string;
  locale: string;
  missing: string[];
  plannedMs: number;
  /** Its moment is behind us. */
  past: boolean;
  /** False only for a draft that would not go to this guest. */
  applies: boolean;
  run: Pick<MessageRun, "state" | "reason" | "at" | "delivery"> | null;
  step: Step | null;
}

export interface AutomaticPage {
  messages: ListedMessage[];
  /** Ready-made ones that are not among them. */
  offered: OfferedMessage[];
  places: Array<{ id: string; title: string }>;
  guests: JourneyGuest[];
  look: GuestLook | null;
  /** Held back for something somebody can fill in or put right. */
  waiting: LoggedMessage[];
  log: LoggedMessage[];
  answers: PropertyAnswerSettings[];
  may: { manage: boolean };
}
export interface OfferedMessage {
  key: string;
  trigger: AutomationTrigger;
  offsetDays: number | null;
  atLocalTime: string | null;
  quietHours: Hours | null;
  usual: boolean;
  /** In the language of whoever is looking. */
  text: string;
}

export interface MessageEditorPage {
  id: string | null;
  madeFrom: string | null;
  enabled: boolean;
  /** Deleted: whoever comes here by an old link can bring it back. */
  gone: boolean;
  draft: DraftInput;
  places: Array<{ id: string; title: string }>;
  guests: JourneyGuest[];
  /** The message as the first of them reads it whom it is for. */
  look: GuestLook | null;
  may: { manage: boolean };
}

/** Whoever the pages show the messages with: a booking, or somebody invented at a place. */
export interface Whose {
  guest: string | null;
  place: string | null;
}

const DAYS = 30;
/** The name of the invented guest; the same in all our languages. */
const INVENTED = "Ana";

async function deps(ctx: ActorCtx): Promise<JourneyDeps> {
  const { crypto, clock } = await container();
  return { tx: ctx.tx, orgId: ctx.orgId, crypto, clock };
}
const journeys = async (ctx: ActorCtx): Promise<DrizzleJourneyRepository> =>
  new DrizzleJourneyRepository(ctx.tx, ctx.orgId, (await container()).crypto);

const nowIso = async (): Promise<string> => (await container()).clock.now().toString();

/** The language to write in first: the reader's own when guests can be written to in it. */
async function writingLanguage(): Promise<(typeof GUEST_LANGUAGES)[number]> {
  const own = await resolveLocale();
  return GUEST_LANGUAGES.find((l) => l === own) ?? "en";
}

const draftOf = (m: AutomaticMessage): DraftInput => ({
  name: m.name,
  trigger: m.trigger,
  offsetDays: m.offsetDays ?? null,
  atLocalTime: m.atLocalTime ?? null,
  conditions: m.conditions ?? {},
  texts: { ...m.texts },
  mainLocale: m.mainLocale,
  quietHours: m.quietHours ?? null,
});

/** A draft as the rules know a message; `id` null while it was never kept. */
const messageOf = (d: DraftInput, id: string | null): AutomaticMessage => ({
  id: id ?? "",
  name: d.name,
  version: 1,
  trigger: d.trigger,
  ...(d.offsetDays === null ? {} : { offsetDays: d.offsetDays }),
  ...(d.atLocalTime === null ? {} : { atLocalTime: d.atLocalTime }),
  conditions: d.conditions,
  texts: d.texts,
  mainLocale: d.mainLocale,
  ...(d.quietHours ? { quietHours: d.quietHours } : {}),
  enabled: true,
  since: null,
  madeFrom: null,
  createdAt: "",
  updatedAt: "",
});

const places = (ctx: ActorCtx): Promise<Array<{ id: string; title: string }>> =>
  rawRows<{ id: string; title: string }>(
    ctx.tx,
    sql`select id, title from property where org_id = ${ctx.orgId} and archived_at is null order by title, id`,
  );

const lookOf = (j: GuestJourney, name: string | null, nowMs: number): GuestLook => ({
  bookingId: j.invented ? null : j.stay.bookingId,
  name,
  propertyId: j.stay.propertyId,
  propertyTitle: j.stay.propertyTitle,
  provider: j.stay.provider,
  arrivalDate: j.stay.arrivalDate,
  departureDate: j.stay.departureDate,
  timezone: j.stay.timezone,
  checkInTime: j.stay.checkInTime,
  checkOutTime: j.stay.checkOutTime,
  threadId: j.threadId,
  messages: j.messages.map(({ message: m, run, ...r }) => ({
    id: m.id,
    name: m.name,
    trigger: m.trigger,
    enabled: m.enabled,
    text: r.text,
    locale: r.locale,
    missing: r.missing,
    plannedMs: r.plannedMs,
    past: r.plannedMs <= nowMs,
    applies: r.applies,
    run: run && { state: run.state, reason: run.reason, at: run.at, delivery: run.delivery },
    step: r.step,
  })),
});

/** What one guest reads: of the messages kept, or of one that is being written. */
export async function lookAt(
  ctx: ActorCtx,
  whose: Whose,
  draft?: { id: string | null; draft: DraftInput },
): Promise<GuestLook | null> {
  const d = await deps(ctx);
  const nowMs = d.clock.now().epochMilliseconds;
  // written over a message that is on: the moments since then count, as they do for that one
  const kept = draft?.id ? await (await journeys(ctx)).message(draft.id) : null;
  const drafts = draft && [
    {
      ...messageOf(draft.draft, draft.id),
      ...(kept?.enabled ? { since: kept.since ?? null } : { enabled: false }),
    },
  ];
  const real = whose.guest ? await guestJourney(d, whose.guest, drafts) : null;
  if (real) {
    const names = await (await journeys(ctx)).guestNames([real.stay.bookingId]);
    return lookOf(real, names.get(real.stay.bookingId) ?? null, nowMs);
  }
  const somebody = {
    propertyId: whose.place,
    name: INVENTED,
    language: await writingLanguage(),
  };
  const invented = await guestJourney(d, somebody, drafts);
  return invented && lookOf(invented, INVENTED, nowMs);
}

/** Whose messages a page opens with: the next guest who can be written to at all. */
const firstOf = (guests: readonly JourneyGuest[]): string | null =>
  (guests.find((g) => g.when === "next") ?? guests[0])?.bookingId ?? null;

/** Guests looked at before the next one is taken as they are. */
const LOOKED_AT = 8;

/** A draft as somebody reads it whom it is for: a message for Airbnb with a guest of Airbnb. */
async function firstLook(
  ctx: ActorCtx,
  guests: readonly JourneyGuest[],
  draft: { id: string | null; draft: DraftInput },
): Promise<GuestLook | null> {
  const next = guests.filter((g) => g.when !== "left").slice(0, LOOKED_AT);
  let theirs: GuestLook | null = null;
  for (const { bookingId } of next) {
    const look = await lookAt(ctx, { guest: bookingId, place: null }, draft);
    const m = look?.messages[0];
    if (m?.applies && m.step?.do !== "never") return look;
    if (m?.applies) theirs ??= look;
  }
  return theirs ?? lookAt(ctx, { guest: firstOf(guests), place: null }, draft);
}

export async function automaticPage(ctx: ActorCtx, whose: Whose): Promise<AutomaticPage> {
  const may = await rightsOf(ctx);
  const { crypto } = await container();
  const repo = await journeys(ctx);
  const now = await nowIso();
  const kept = await repo.messages();
  const figures = await repo.figures(new Date(Date.parse(now) - DAYS * 86_400_000).toISOString());
  const held = await repo.log({ limit: 200, state: "held" });
  const count = new Map<string, number>();
  for (const h of held) count.set(h.ruleId, (count.get(h.ruleId) ?? 0) + 1);
  const guests = await writable(ctx, repo);
  const used = new Set(kept.map((m) => m.madeFrom));
  const language = await writingLanguage();
  return {
    messages: kept.map((m) => {
      const f = figures.get(m.id);
      return {
        ...draftOf(m),
        id: m.id,
        enabled: m.enabled,
        sent: f?.sent ?? 0,
        failed: f?.failed ?? 0,
        late: f?.late ?? 0,
        held: count.get(m.id) ?? 0,
      };
    }),
    offered: READY_MADE.filter((r) => !used.has(r.key)).map((r) => ({
      key: r.key,
      trigger: r.trigger,
      offsetDays: r.offsetDays ?? null,
      atLocalTime: r.atLocalTime ?? null,
      quietHours: r.quietHours ?? null,
      usual: r.usual,
      text: r.texts[language],
    })),
    places: await places(ctx),
    guests,
    look:
      kept.length > 0 || whose.guest || whose.place
        ? await lookAt(ctx, {
            ...whose,
            guest: whose.guest ?? (whose.place ? null : firstOf(guests)),
          })
        : null,
    waiting: held.filter((h) => h.reason?.why === "missing" || h.reason?.why === "error"),
    log: await repo.log({ limit: 40 }),
    answers: await new DrizzleMessagingRepository(ctx.tx, ctx.orgId, crypto).answerSettings(),
    may: { manage: may("automation:manage") },
  };
}

/** The message guests get after they left, and how many of them left a review (spec 09 §9.7). */
export interface ReviewAsk {
  message:
    | (Pick<DraftInput, "name" | "trigger" | "offsetDays" | "atLocalTime" | "quietHours"> & {
        id: string;
        enabled: boolean;
      })
    | null;
  asked: number;
  reviewed: number;
}
export async function reviewAsk(ctx: ActorCtx): Promise<ReviewAsk> {
  const repo = await journeys(ctx);
  const after = (await repo.messages()).filter((m) => m.trigger === "after_departure");
  const m = after.find((x) => x.enabled) ?? after[0];
  const since = new Date(Date.parse(await nowIso()) - DAYS * 86_400_000).toISOString();
  return {
    message: m ? { ...draftOf(m), id: m.id, enabled: m.enabled } : null,
    ...(await repo.askedAfterwards(since)),
  };
}

/** Guests whose channel hands on messages. */
async function writable(ctx: ActorCtx, repo: DrizzleJourneyRepository): Promise<JourneyGuest[]> {
  return (await repo.guests(await portfolioToday(ctx))).filter(
    (g) => channelCapabilities(g.provider).messaging,
  );
}

/** What the editor opens: a message to change, a copy of one, a ready-made one or an empty page. */
export type EditorStart = { id: string } | { copyOf: string } | { kind: string | null };
/** The names given to new messages, in the language of whoever makes them. */
export interface NewNames {
  ready: (key: string) => string;
  copyOf: (name: string) => string;
}

export async function editorPage(
  ctx: ActorCtx,
  from: EditorStart,
  names: NewNames,
): Promise<MessageEditorPage> {
  const may = await rightsOf(ctx);
  const repo = await journeys(ctx);
  const guests = await writable(ctx, repo);
  const start = await startOf(repo, from, names);
  return {
    ...start,
    places: await places(ctx),
    guests,
    look: await firstLook(ctx, guests, start),
    may: { manage: may("automation:manage") },
  };
}

async function startOf(
  repo: DrizzleJourneyRepository,
  from: EditorStart,
  names: NewNames,
): Promise<Pick<MessageEditorPage, "id" | "madeFrom" | "enabled" | "gone" | "draft">> {
  const fresh = { id: null, madeFrom: null, enabled: false, gone: false };
  if ("id" in from) {
    const kept = await repo.message(from.id);
    const m = kept ?? (await repo.deleted(from.id));
    if (!m) throw notFound();
    const { id, madeFrom, enabled } = m;
    return { id, madeFrom, enabled, gone: kept === null, draft: draftOf(m) };
  }
  if ("copyOf" in from) {
    const m = await repo.message(from.copyOf);
    if (!m) throw notFound();
    return { ...fresh, draft: { ...draftOf(m), name: names.copyOf(m.name).slice(0, 80) } };
  }
  const language = await writingLanguage();
  if (from.kind && readyMade(from.kind))
    return {
      ...fresh,
      madeFrom: from.kind,
      draft: fromReady(from.kind, names.ready(from.kind), language),
    };
  return {
    ...fresh,
    draft: {
      name: "",
      trigger: "before_arrival",
      offsetDays: MOMENTS.before_arrival.days!.usual,
      atLocalTime: MOMENTS.before_arrival.time,
      conditions: {},
      texts: { [language]: "" },
      mainLocale: language,
      quietHours: null,
    },
  };
}

function fromReady(key: string, name: string, mainLocale: string): DraftInput {
  const r = readyMade(key);
  if (!r) throw notFound();
  return {
    name,
    trigger: r.trigger,
    offsetDays: r.offsetDays ?? null,
    atLocalTime: r.atLocalTime ?? null,
    conditions: { ...r.conditions },
    texts: { ...r.texts },
    mainLocale,
    quietHours: r.quietHours ?? null,
  };
}

/** Add ready-made messages, switched off: the host reads them before a guest does. */
export async function addReadyMade(
  ctx: ActorCtx,
  keys: readonly string[],
  nameOf: (key: string) => string,
): Promise<string[]> {
  const repo = await journeys(ctx);
  const now = await nowIso();
  const there = new Set((await repo.messages()).map((m) => m.madeFrom));
  const language = await writingLanguage();
  const ids: string[] = [];
  for (const key of keys) {
    if (there.has(key)) continue;
    const draft = fromReady(key, nameOf(key), language);
    const id = await repo.save(null, { ...draft, madeFrom: key }, now);
    if (id) ids.push(id);
  }
  return ids;
}

/** Keep a message; a wrong one is refused with everything that is wrong about it. */
export async function keepMessage(
  ctx: ActorCtx,
  i: { id: string | null; draft: DraftInput; madeFrom: string | null },
): Promise<{ id: string } | { problems: MessageProblem[] }> {
  const draft = { ...i.draft, name: i.draft.name.trim(), texts: tidyTexts(i.draft.texts) };
  const problems = messageProblems(messageOf(draft, i.id));
  if (problems.length > 0) return { problems };
  const id = await (
    await journeys(ctx)
  ).save(i.id, { ...draft, madeFrom: i.madeFrom }, await nowIso());
  if (!id) throw notFound();
  return { id };
}

export interface WasOn {
  id: string;
  enabled: boolean;
  since: string | null;
}
export type Switched =
  | { done: true; was: WasOn[] }
  /** Guests whose moment has passed and who could still use it: shall they get it too? */
  | { done: false; guests: Array<{ bookingId: string; name: string | null }> };

/**
 * Switch messages on or off. Switched on, a message starts with the moments to come; guests whose
 * moment has passed and who could still use it are asked about first (`late` null), because they
 * would get it within the minute (AUTO-10).
 */
export async function switchMessages(
  ctx: ActorCtx,
  i: { ids: readonly string[]; on: boolean; late: boolean | null },
): Promise<Switched> {
  const repo = await journeys(ctx);
  const messages = (await repo.messages()).filter((m) => i.ids.includes(m.id));
  if (messages.length !== new Set(i.ids).size) throw notFound();
  if (i.on && i.late === null) {
    const passed = await momentPassed(await deps(ctx), messages);
    if (passed.length > 0) {
      const guests = new Map(passed.map(({ bookingId, name }) => [bookingId, { bookingId, name }]));
      return { done: false, guests: [...guests.values()] };
    }
  }
  const since = i.late === true ? null : await nowIso();
  const was: WasOn[] = [];
  for (const m of messages) {
    if (m.enabled === i.on) continue;
    const before = await repo.setEnabled(m.id, i.on, since);
    if (before) was.push({ id: m.id, ...before });
  }
  return { done: true, was };
}

/** Take a switch back, exactly as it was. */
export async function switchBack(ctx: ActorCtx, was: readonly WasOn[]): Promise<void> {
  const repo = await journeys(ctx);
  for (const w of was) await repo.setEnabled(w.id, w.enabled, w.since);
}

export async function putAway(ctx: ActorCtx, id: string): Promise<WasOn> {
  const repo = await journeys(ctx);
  const m = await repo.message(id);
  if (!m || !(await repo.archive(id))) throw notFound();
  return { id, enabled: m.enabled, since: m.since ?? null };
}
export async function bringBack(ctx: ActorCtx, was: WasOn): Promise<void> {
  if (!(await (await journeys(ctx)).bringBack(was.id, was))) throw notFound();
}

export async function tryDraft(
  ctx: ActorCtx,
  i: { id: string | null; draft: DraftInput },
): Promise<Trial | null> {
  return tryMessage(await deps(ctx), messageOf(i.draft, i.id), DAYS);
}

/** AUTO-6: a place that sends nothing by itself, until somebody lets it again. */
export async function stopPlace(
  ctx: ActorCtx,
  i: { propertyId: string; on: boolean },
): Promise<void> {
  const { crypto } = await container();
  await new DrizzleMessagingRepository(ctx.tx, ctx.orgId, crypto).setKillSwitch(i.propertyId, i.on);
}

/**
 * What the test mail says: the message as the guest on the page would read it. Null for somebody
 * without an address to send it to.
 */
export async function testMail(
  ctx: ActorCtx,
  i: { id: string | null; draft: DraftInput; whose: Whose },
): Promise<{ to: string; body: string; missing: string[] } | null> {
  const to = await currentUserEmail(ctx);
  if (!to) return null;
  const look = await lookAt(ctx, i.whose, i);
  const one = look?.messages[0];
  if (one) return { to, body: one.text, missing: one.missing };
  // not a message for this guest: read as it stands
  return { to, body: i.draft.texts[i.draft.mainLocale] ?? "", missing: [] };
}
