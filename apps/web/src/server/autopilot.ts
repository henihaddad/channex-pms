import {
  AUTOPILOT_TOPICS,
  canAnswer,
  decide,
  replay,
  type AnswerPart,
  type AutopilotDecision,
  type AutopilotFacts,
  type AutopilotMode,
  type AutopilotSettings,
  type AutopilotSubject,
  type AutopilotTopic,
  type HoldKind,
  type HoldReason,
  type Reading,
  type Replayed,
} from "@pms/core";
import {
  DrizzleAutopilotRepository,
  type AutopilotDecisionDetail,
  type AutopilotPropertyRow,
  type AutopilotState,
  type AutopilotStats,
} from "@pms/db";
import { autopilotPhrases, sampleStay } from "@pms/jobs";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { messaging, queueDelivery } from "./inbox";

/**
 * The inbox autopilot for the console and the API (spec 09 §9.11). Every number on its page
 * comes from the same pure functions the worker runs, over the host's own conversations.
 */

/** How far back the page looks: a month has weekends, quiet weeks and a public holiday in it. */
export const LOOK_BACK_DAYS = 30;
const DAY = 86_400_000;

export async function autopilot(ctx: ActorCtx): Promise<DrizzleAutopilotRepository> {
  const c = await container();
  return new DrizzleAutopilotRepository(ctx.tx, ctx.orgId, c.crypto);
}
const nowIso = async (): Promise<string> => (await container()).clock.now().toString();
const monthAgo = (iso: string): string =>
  new Date(Date.parse(iso) - LOOK_BACK_DAYS * DAY).toISOString();

export interface AutopilotListing {
  id: string;
  title: string;
  /** What this listing does; `null` follows the setting for all listings. */
  own: AutopilotMode | null;
  mode: AutopilotMode;
  /** "Stop everything automatic" is on here (AUTO-6). */
  stopped: boolean;
  languages: string[];
  /** The topics its guide and settings can answer today. */
  topics: AutopilotTopic[];
}

type Part = Pick<AnswerPart, "topic" | "subject" | "source" | "section">;
const partOf = ({ topic, subject, source, section }: AnswerPart): Part => ({
  topic,
  subject,
  source,
  section,
});

/** One message and what became of it, as the log on its page and the API show it. */
export interface AutopilotLogLine {
  id: string;
  threadId: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  guestName: string | null;
  at: string;
  state: AutopilotState;
  question: string;
  reasons: HoldReason[];
  parts: Part[];
  /** A person sent its draft after changing it. */
  edited: boolean;
  wrong: boolean;
}

export interface AutopilotOverview {
  settings: AutopilotSettings;
  listings: AutopilotListing[];
  stats: AutopilotStats;
  log: AutopilotLogLine[];
}

const listingOf = (
  p: AutopilotPropertyRow,
  own: AutopilotSettings | undefined,
  portfolio: AutopilotSettings,
): AutopilotListing => ({
  id: p.id,
  title: p.title,
  own: own?.mode ?? null,
  mode: (own ?? portfolio).mode,
  stopped: p.killSwitch,
  languages: p.guides.filter((g) => g.published).map((g) => g.locale),
  topics: AUTOPILOT_TOPICS.filter((t) => canAnswer(t, { property: p, guides: p.guides })),
});

export async function autopilotOverview(ctx: ActorCtx): Promise<AutopilotOverview> {
  const repo = await autopilot(ctx);
  const since = monthAgo(await nowIso());
  const scope = await repo.settings();
  const properties = await repo.properties();
  return {
    settings: scope.portfolio,
    listings: [...properties.values()].map((p) =>
      listingOf(p, scope.own.get(p.id), scope.portfolio),
    ),
    stats: await repo.stats(since),
    log: (await repo.log({ sinceIso: since, limit: 40 })).map((d) => ({
      id: d.id,
      threadId: d.threadId,
      propertyId: d.propertyId,
      propertyTitle: d.propertyTitle,
      timezone: properties.get(d.propertyId)?.timezone ?? "UTC",
      guestName: d.guestName,
      at: d.createdAt,
      state: d.state,
      question: d.message.replace(/\s+/gu, " ").trim(),
      reasons: d.reasons,
      parts: d.parts.map(partOf),
      edited: d.edited === true,
      wrong: d.verdict === "wrong",
    })),
  };
}

// ---- what it would have done --------------------------------------------------------------------

export interface LookBackExample {
  threadId: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  guestName: string | null;
  at: string;
  question: string[];
  answer: string | null;
  parts: Part[];
  /** What a person would have had to write down for it to answer. */
  missing: { topic: AutopilotTopic; subject: AutopilotSubject | null }[];
  reasons: HoldReason[];
  /** Who really answered, after how many minutes; `null` when nobody did. */
  really: Replayed["answer"];
  /** Nobody answered, and nobody said that it needs no answer. */
  waiting: boolean;
}

export interface MissingThing {
  topic: AutopilotTopic;
  subject: AutopilotSubject | null;
  count: number;
  listings: { id: string; title: string; count: number }[];
}

export interface LookBack {
  /** Messages guests sent, a burst counted once. */
  messages: number;
  answered: number;
  /** "Thank you!": taken off the list without an answer. */
  closed: number;
  left: number;
  /** How long guests really waited for the answers it would have given; the middle one. */
  teamMinutes: number | null;
  /** Of those, how many nobody ever answered. */
  neverAnswered: number;
  examples: LookBackExample[];
  leftExamples: LookBackExample[];
  reasons: { kind: HoldKind; count: number }[];
  missing: MissingThing[];
}

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

/** One of each kind first: ten Wi-Fi questions prove less than one Wi-Fi, one parking, one pets. */
function varied<T>(items: readonly T[], kindOf: (item: T) => string, limit: number): T[] {
  const seen = new Set<string>();
  const first = items.filter((i) => {
    const kind = kindOf(i);
    return !seen.has(kind) && seen.add(kind);
  });
  return [...first, ...items.filter((i) => !first.includes(i))].slice(0, limit);
}

/**
 * The last month's messages, answered by today's guide and the settings as they are: what it
 * would have sent, what it would have left alone, and how long the guests really waited.
 */
export async function autopilotLookBack(ctx: ActorCtx): Promise<LookBack> {
  const repo = await autopilot(ctx);
  const since = monthAgo(await nowIso());
  const settings: AutopilotSettings = { ...(await repo.settings()).portfolio, mode: "send" };
  const properties = await repo.properties();
  const threads = await repo.threads(await repo.threadsSince(since));
  const guestNames = new Map(threads.map((t) => [t.id, t.guestName]));
  const played: Replayed[] = threads
    .flatMap((t) => {
      const p = properties.get(t.propertyId);
      return p ? replay(t, p, since, settings, autopilotPhrases) : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at));
  const answered = played.filter((r) => r.decision.action === "answer" && r.decision.send);
  const closed = played.filter((r) => r.decision.action === "close");
  const left = played.filter((r) => !answered.includes(r) && !closed.includes(r));
  const example = (r: Replayed): LookBackExample => ({
    threadId: r.threadId,
    propertyId: r.propertyId,
    propertyTitle: properties.get(r.propertyId)?.title ?? "",
    timezone: properties.get(r.propertyId)?.timezone ?? "UTC",
    guestName: guestNames.get(r.threadId) ?? null,
    at: r.at,
    question: [...r.messages],
    answer: r.decision.draft,
    parts: r.decision.parts.map(partOf),
    missing: [...r.decision.missing],
    reasons: [...r.decision.reasons],
    really: r.answer,
    waiting: r.waiting,
  });
  const reasons = new Map<HoldKind, number>();
  for (const r of left) {
    const kind = r.decision.reasons[0]?.kind;
    if (kind) reasons.set(kind, (reasons.get(kind) ?? 0) + 1);
  }
  return {
    messages: played.length,
    answered: answered.length,
    closed: closed.length,
    left: left.length,
    teamMinutes: median(
      answered.flatMap((r) => (r.answer?.by === "team" ? [r.answer.minutes] : [])),
    ),
    neverAnswered: answered.filter((r) => r.waiting).length,
    examples: varied(answered, (r) => r.decision.parts.map((p) => p.topic).join(), 6).map(example),
    leftExamples: varied(
      left,
      (r) => {
        const first = r.decision.reasons[0];
        return first ? `${first.kind}:${"topic" in first ? first.topic : ""}` : "";
      },
      6,
    ).map(example),
    reasons: [...reasons]
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => b.count - a.count),
    missing: missingFrom(played, properties),
  };
}

function missingFrom(
  played: readonly Replayed[],
  properties: ReadonlyMap<string, AutopilotPropertyRow>,
): MissingThing[] {
  const out = new Map<string, MissingThing>();
  for (const r of played)
    for (const m of r.decision.missing) {
      const key = `${m.topic}:${m.subject ?? ""}`;
      const thing = out.get(key) ?? { ...m, count: 0, listings: [] };
      thing.count++;
      const at = thing.listings.find((l) => l.id === r.propertyId);
      if (at) at.count++;
      else
        thing.listings.push({
          id: r.propertyId,
          title: properties.get(r.propertyId)?.title ?? "",
          count: 1,
        });
      out.set(key, thing);
    }
  const things = [...out.values()].sort((a, b) => b.count - a.count);
  for (const t of things) t.listings.sort((a, b) => b.count - a.count);
  return things.slice(0, 8);
}

// ---- try it ---------------------------------------------------------------------------------------

export interface TryResult {
  action: AutopilotDecision["action"];
  send: boolean;
  draft: string | null;
  partial: boolean;
  language: string | null;
  reasons: HoldReason[];
  readings: Reading[];
  parts: Part[];
  issue: AutopilotDecision["issue"];
  acknowledgement: string | null;
}

/** What it would do with a message the host makes up: a guest who is there now, or who comes later. */
export async function tryAutopilot(
  ctx: ActorCtx,
  i: { propertyId: string; text: string; moment: "before" | "during" },
): Promise<TryResult> {
  const repo = await autopilot(ctx);
  const property = (await repo.properties()).get(i.propertyId);
  if (!property) throw new HttpProblem(404, "not_found", "Property not found");
  const c = await container();
  const { arrivalDate, departureDate, offers } = await sampleStay(
    { clock: c.clock, crypto: c.crypto, appUrl: c.config.NEXT_PUBLIC_APP_URL },
    ctx.tx,
    ctx.orgId,
    { propertyId: property.id, timezone: property.timezone, moment: i.moment },
  );
  const facts: AutopilotFacts = {
    nowIso: await nowIso(),
    timezone: property.timezone,
    messages: [{ text: i.text }],
    guestLanguage: null,
    guestFirstName: "",
    stay: { arrivalDate, departureDate, guests: 2, cancelled: false },
    offers,
    property,
    guides: property.guides,
    // a code nobody uses: the answer shows where the real one goes
    access: { open: i.moment === "during", code: "0000" },
    answeredBefore: true,
    answered: [],
    sentToday: 0,
    teamWroteAt: null,
    acknowledged: false,
    paused: false,
  };
  const settings = (await repo.settings()).portfolio;
  // the hours and the step on the ladder are about when it sends, not about what it understands
  const d = decide(facts, { ...settings, mode: "send", hours: null }, autopilotPhrases);
  return {
    action: d.action,
    send: d.send,
    draft: d.draft,
    partial: d.partial,
    language: d.language,
    reasons: [...d.reasons],
    readings: [...d.readings],
    parts: d.parts.map(partOf),
    issue: d.issue,
    acknowledgement: d.acknowledgement,
  };
}

// ---- settings -------------------------------------------------------------------------------------

export async function setAutopilotMode(
  ctx: ActorCtx,
  propertyId: string | null,
  mode: AutopilotMode | null,
): Promise<void> {
  const repo = await autopilot(ctx);
  // a foreign key does not know about tenants: only a listing this organization can see
  if (propertyId && !(await repo.properties()).has(propertyId))
    throw new HttpProblem(404, "not_found", "Property not found");
  if (propertyId && mode === null) return repo.clearSettings(propertyId);
  const scope = await repo.settings();
  const base = (propertyId ? scope.own.get(propertyId) : undefined) ?? scope.portfolio;
  await repo.saveSettings(propertyId, { ...base, mode: mode ?? "off" }, ctx.userId);
}

/** The rules are the same everywhere: a listing's own row keeps only its step on the ladder. */
export async function saveAutopilotRules(
  ctx: ActorCtx,
  rules: Omit<AutopilotSettings, "mode">,
): Promise<void> {
  const repo = await autopilot(ctx);
  const scope = await repo.settings();
  await repo.saveSettings(null, { ...rules, mode: scope.portfolio.mode }, ctx.userId);
  for (const [propertyId, own] of scope.own)
    await repo.saveSettings(propertyId, { ...rules, mode: own.mode }, ctx.userId);
}

// ---- in a conversation ------------------------------------------------------------------------------

export interface ThreadAutopilot {
  mode: AutopilotMode;
  pausedUntil: string | null;
  /** The answer that waits, the draft that is ready, or the reason there is none. */
  open: AutopilotDecisionDetail | null;
  /** Its own messages, by message id: what they were made from, and whether somebody objected. */
  sent: Record<string, Pick<AutopilotDecisionDetail, "id" | "parts" | "verdict">>;
}

export async function threadAutopilot(
  ctx: ActorCtx,
  threadId: string,
  propertyId: string,
): Promise<ThreadAutopilot> {
  const repo = await autopilot(ctx);
  const scope = await repo.settings();
  const all = await repo.forThread(threadId);
  const until = await repo.pausedUntil(threadId);
  const now = await nowIso();
  const mode = (scope.own.get(propertyId) ?? scope.portfolio).mode;
  return {
    mode,
    pausedUntil: until && Date.parse(until) > Date.parse(now) ? until : null,
    // switched off means out of the way; an answer still on the clock is shown until it is not
    open:
      all.findLast(
        (d) => d.state === "waiting" || (mode !== "off" && ["ready", "held"].includes(d.state)),
      ) ?? null,
    sent: Object.fromEntries(
      all.flatMap((d) =>
        d.sentMessageId && d.state === "sent"
          ? [[d.sentMessageId, { id: d.id, parts: d.parts, verdict: d.verdict }]]
          : [],
      ),
    ),
  };
}

/** A decision of this very property, or 404: ids come from a form. */
export async function decisionAt(
  ctx: ActorCtx,
  decisionId: string,
  propertyId: string,
): Promise<AutopilotDecisionDetail> {
  const d = await (await autopilot(ctx)).get(decisionId);
  if (!d || d.propertyId !== propertyId)
    throw new HttpProblem(404, "not_found", "Answer not found in this property");
  return d;
}

/** A person read the answer and sends it as it is: from now on it is theirs. */
export async function sendDraft(ctx: ActorCtx, d: AutopilotDecisionDetail): Promise<string> {
  if (!d.draft || !["waiting", "ready"].includes(d.state))
    throw new HttpProblem(409, "already_settled", "This answer has already been dealt with");
  const id = await (
    await messaging(ctx)
  ).queueGuestMessage(d.threadId, {
    authorType: "staff",
    authorId: ctx.userId,
    body: d.draft,
    sentAt: await nowIso(),
    draftOf: d.id,
  });
  await queueDelivery(ctx, id);
  return id;
}

/** Takes a waiting answer off the clock: to change it first, or not to send it at all. */
export async function holdDraft(
  ctx: ActorCtx,
  d: AutopilotDecisionDetail,
  how: "edit" | "stop",
): Promise<boolean> {
  return (await autopilot(ctx)).settle(
    d.id,
    how === "edit" ? ["waiting"] : ["waiting", "ready"],
    how === "edit" ? "ready" : "stopped",
    { nowIso: await nowIso(), by: ctx.userId },
  );
}

/** Long enough for the stay it went wrong in. */
const WRONG_PAUSE_DAYS = 14;

/** "That was wrong": noted, and it stays out of this conversation. */
export async function markWrong(ctx: ActorCtx, d: AutopilotDecisionDetail): Promise<void> {
  const repo = await autopilot(ctx);
  if (!(await repo.setVerdict(d.id, "wrong")))
    throw new HttpProblem(409, "already_settled", "Only an answer it sent can be marked");
  await repo.pause(
    d.threadId,
    new Date(Date.parse(await nowIso()) + WRONG_PAUSE_DAYS * DAY).toISOString(),
  );
}

export async function pauseAutopilot(
  ctx: ActorCtx,
  threadId: string,
  hours: number | null,
): Promise<void> {
  const until = hours
    ? new Date(Date.parse(await nowIso()) + hours * 3_600_000).toISOString()
    : null;
  await (await autopilot(ctx)).pause(threadId, until);
}
