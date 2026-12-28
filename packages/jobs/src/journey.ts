import {
  acknowledgement,
  ACKNOWLEDGE_WITHIN_MS,
  answersAGuest,
  dueMoment,
  fieldsOf,
  isNotYet,
  LocalDate,
  localTime,
  messageStep,
  momentOf,
  openDirect,
  reachOf,
  ruleApplies,
  runKey,
  writeReason,
  writtenFor,
  type AutomationRule,
  type Crypto,
  type JourneyTalk,
  type Step,
  type TemplateContext,
  type WrittenMessage,
} from "@pms/core";
import {
  asSystem,
  DrizzleAccessRepository,
  DrizzleJourneyRepository,
  DrizzleMessagingRepository,
  DrizzlePropertyRepository,
  rawRows,
  sql,
  withoutTenant,
  type AutomaticMessage,
  type Db,
  type RunToWrite,
  type StayToWrite,
  type Tx,
  type WaitingGuest,
} from "@pms/db";
import { freeForGuest } from "./availability.js";
import { guestContact } from "./guest-contact.js";
import { deliverOutbound, type MessagingDeps } from "./messaging.js";

/**
 * The guest journey (spec 09 §9.5): the messages that go to guests by themselves. What happens to
 * each is decided by the rules in `@pms/core` (`messageStep`); this reads the stays, sends, and
 * tells the pages about it with the same answers.
 */

/** What waits for something (an open question, a value nobody filled in) is looked at this often. */
const LOOK_AGAIN_MS = 5 * 60_000;

const iso = (ms: number): string => new Date(ms).toISOString();
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Organizations with an automatic message that is switched on: the ones the minute tick visits. */
export async function orgsWithAutomation(db: Db): Promise<string[]> {
  const rows = await withoutTenant(db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select distinct org_id from automation_rule where enabled and archived_at is null`,
    ),
  );
  return rows.map((r) => r.org_id);
}

/** A message whose moment is now. */
export interface Due {
  rule: AutomaticMessage;
  stay: StayToWrite;
  key: string;
  plannedMs: number;
}

/** Somebody who has not written a word. */
export const calm: JourneyTalk = {
  questionOpen: false,
  friendlyToday: 0,
  friendlyInStay: 0,
  hadProblem: false,
};

/**
 * A minute of the guest journey. Everything whose moment has come goes out, one message per guest
 * at a time: somebody who books an hour before they arrive reads three in their order, a minute
 * apart. Each is a transaction of its own, so one that fails holds up nobody else.
 */
export async function runAutomation(
  deps: MessagingDeps,
  orgId: string,
): Promise<{ sent: number; held: number; skipped: number }> {
  const nowMs = deps.clock.now().epochMilliseconds;
  const out = { sent: 0, held: 0, skipped: 0 };
  const { on, due } = await asSystem(deps.db, orgId, (tx) => dueMessages(deps, tx, orgId, nowMs));
  const told = new Set<string>();
  for (const d of due) {
    if (told.has(d.stay.bookingId)) continue;
    const what = await attempt(deps, orgId, d, nowMs);
    if (what === "sent") told.add(d.stay.bookingId);
    if (what !== "waits") out[what]++;
  }
  out.sent += await acknowledge(deps, orgId, on, nowMs);
  if (out.sent > 0) await deliverOutbound(deps, orgId);
  return out;
}

async function dueMessages(
  deps: MessagingDeps,
  tx: Tx,
  orgId: string,
  nowMs: number,
): Promise<{ on: AutomaticMessage[]; due: Due[] }> {
  const repo = new DrizzleJourneyRepository(tx, orgId, deps.crypto);
  const on = (await repo.messages()).filter((m) => m.enabled);
  const rules = on.filter((m) => !answersAGuest(m.trigger));
  if (rules.length === 0) return { on, due: [] };
  const nowIso = iso(nowMs);
  const stays = await repo.stays({
    nowIso,
    today: nowIso.slice(0, 10),
    ...reachOf(rules),
    ready: rules.some((r) => r.trigger === "place_ready") ? 1 : null,
  });
  const now: Due[] = [];
  for (const stay of stays)
    for (const rule of rules) {
      const moment = ruleApplies(rule, stay) ? dueMoment(rule, stay, nowMs) : null;
      if (moment) now.push({ rule, stay, key: runKey(rule, stay), plannedMs: moment.plannedMs });
    }
  const runs = await repo.runs(now.map((d) => d.key));
  await settle(repo, rules, stays, new Set(now.map((d) => d.key)), nowMs);
  const open = now.filter((d) => {
    const run = runs.get(d.key);
    if (run && (run.state !== "held" || nowMs - Date.parse(run.at) < LOOK_AGAIN_MS)) return false;
    // whoever sleeps now is not looked up in the database every minute of the night
    const { do: what } = messageStep({ ...d, nowMs, talk: calm, stopped: false, missing: [] });
    return what !== "wait";
  });
  return { on, due: open.sort((a, b) => a.plannedMs - b.plannedMs) };
}

/** Messages that waited for something, and whose moment is over: too late, or about nothing any more. */
async function settle(
  repo: DrizzleJourneyRepository,
  rules: readonly AutomaticMessage[],
  stays: readonly StayToWrite[],
  due: ReadonlySet<string>,
  nowMs: number,
): Promise<void> {
  for (const h of await repo.held()) {
    const rule = rules.find((r) => r.id === h.ruleId);
    if (!rule || due.has(h.key)) continue;
    const stay = stays.find((s) => s.bookingId === h.bookingId) ?? (await repo.stay(h.bookingId));
    const moment =
      stay && ruleApplies(rule, stay) && runKey(rule, stay) === h.key ? momentOf(rule, stay) : null;
    if (typeof moment === "string" ? isNotYet(moment) : moment && nowMs <= moment.untilMs) continue;
    if (moment === null || typeof moment === "string") await repo.forget(h.key);
    else
      await repo.giveUp(
        h.key,
        writeReason(h.reason?.why ?? "error", h.reason?.fields, true),
        iso(nowMs),
      );
  }
}

type Outcome = "sent" | "held" | "skipped" | "waits";

export const runOf = (d: Due, nowMs: number): Omit<RunToWrite, "state" | "reason"> => ({
  ruleId: d.rule.id,
  ruleVersion: d.rule.version,
  propertyId: d.stay.propertyId,
  bookingId: d.stay.bookingId,
  threadId: null,
  key: d.key,
  plannedFor: iso(d.plannedMs),
  at: iso(nowMs),
});

async function attempt(
  deps: MessagingDeps,
  orgId: string,
  d: Due,
  nowMs: number,
): Promise<Outcome> {
  try {
    return await asSystem(deps.db, orgId, (tx) => carryOut(deps, tx, orgId, d, nowMs));
  } catch (e) {
    deps.log.error(
      { ruleId: d.rule.id, bookingId: d.stay.bookingId, err: errorText(e) },
      "automation.message.failed",
    );
    await asSystem(deps.db, orgId, (tx) =>
      new DrizzleJourneyRepository(tx, orgId, deps.crypto).claim({
        ...runOf(d, nowMs),
        state: "held",
        reason: writeReason("error"),
      }),
    );
    return "held";
  }
}

async function carryOut(
  deps: MessagingDeps,
  tx: Tx,
  orgId: string,
  d: Due,
  nowMs: number,
): Promise<Outcome> {
  const { rule, stay } = d;
  const repo = new DrizzleJourneyRepository(tx, orgId, deps.crypto);
  const { threadId, ...talk } = await repo.talk(stay, nowMs);
  const words = wordsFor(rule, await readerOf(deps, tx, orgId, stay));
  const step = await stepOf(deps, tx, orgId, { rule, stay, nowMs, talk, missing: words.missing });
  const run = { ...runOf(d, nowMs), threadId };
  switch (step.do) {
    case "wait":
    case "expect":
      return "waits";
    case "hold":
      await repo.claim({ ...run, state: "held", reason: writeReason(step.why, step.fields) });
      return "held";
    case "never":
      return (await repo.claim({ ...run, state: "skipped", reason: writeReason(step.why) }))
        ? "skipped"
        : "waits";
    case "send":
      return (await send(deps, tx, orgId, rule, run, words, stay)) ? "sent" : "waits";
  }
}

/** What happens to a message now, with the nights beside the stay looked up where it is about them. */
export async function stepOf(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  i: {
    rule: AutomationRule;
    stay: StayToWrite;
    nowMs: number;
    talk: JourneyTalk;
    missing: readonly string[];
  },
): Promise<Step> {
  const input = { ...i, stopped: i.stay.stopped };
  const step = messageStep(input);
  const { freeBefore, freeAfter } = i.rule.conditions ?? {};
  if ((!freeBefore && !freeAfter) || (step.do !== "send" && step.do !== "hold")) return step;
  return messageStep({ ...input, free: await freeNights(deps, tx, orgId, i) });
}

/** Could this guest have the same kind of room for one more night, before their stay or after it? */
async function freeNights(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  { rule, stay, nowMs }: { rule: AutomationRule; stay: StayToWrite; nowMs: number },
): Promise<{ before: boolean; after: boolean }> {
  const rooms = await new DrizzleJourneyRepository(tx, orgId, deps.crypto).rooms(stay.bookingId);
  const mine = new Set(rooms.map((r) => r.id));
  const prices = new DrizzlePropertyRepository(tx, orgId);
  const today = localTime(nowMs, stay.timezone).date;
  const free = async (night: string): Promise<boolean> => {
    if (rooms.length === 0 || night < today) return false;
    for (const roomTypeId of new Set(rooms.map((r) => r.roomTypeId))) {
      if (roomTypeId === null) return false;
      const q = { propertyId: stay.propertyId, roomTypeId, from: night, to: night, nowMs };
      const [n] = await freeForGuest(tx, orgId, q, mine);
      const needed = rooms.filter((r) => r.roomTypeId === roomTypeId).length;
      if (!n || openDirect(n) < needed) return false;
    }
    for (const plan of new Set(rooms.map((r) => r.ratePlanId))) {
      const [cell] = plan ? await prices.rateCells(plan, night, night) : [];
      if (cell?.values.stopSell) return false;
    }
    return true;
  };
  const dayBefore = LocalDate.parse(stay.arrivalDate).minusDays(1).toString();
  return {
    before: rule.conditions?.freeBefore ? await free(dayBefore) : false,
    after: rule.conditions?.freeAfter ? await free(stay.departureDate) : false,
  };
}

/** Who reads the messages of a stay, with everything a text can say to them. */
export interface Reader {
  ctx: TemplateContext;
  /** A guest of our own is written to by mail, and this one gave no address. */
  unreachable: boolean;
}

export async function readerOf(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  stay: Pick<StayToWrite, "bookingId" | "provider">,
  /** On a page the door code stays covered. */
  look: { covered?: boolean } = {},
): Promise<Reader> {
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const ctx = await messaging.templateContext(stay.bookingId, look);
  if (!ctx) throw new Error("no message without its booking");
  const unreachable =
    stay.provider === "direct" &&
    !(await guestContact({ crypto: deps.crypto }, tx, orgId, stay.bookingId))?.email;
  return { ctx, unreachable };
}

export interface Words extends WrittenMessage {
  usesCode: boolean;
}

/** The text of a message for one stay, in the language its guest reads, and what it lacks. */
export function wordsFor(
  message: Pick<AutomationRule, "texts" | "mainLocale">,
  { ctx, unreachable }: Reader,
): Words {
  const words = writtenFor(message, ctx);
  return {
    ...words,
    missing: unreachable ? [...words.missing, "guest.email"] : words.missing,
    usesCode: fieldsOf(message.texts[words.locale] ?? "").some((f) => f.name === "access.code"),
  };
}

/** Into the conversation it goes; whoever claims it first is the only one to send it (AUTO-4). */
export async function send(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  rule: AutomaticMessage,
  run: Omit<RunToWrite, "state" | "reason">,
  words: Words,
  stay: StayToWrite,
  asked = false,
): Promise<{ messageId: string; threadId: string } | null> {
  const repo = new DrizzleJourneyRepository(tx, orgId, deps.crypto);
  const runId = await repo.claim({ ...run, state: "sent", reason: null }, asked);
  if (runId === null) return null;
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const threadId = run.threadId ?? (await messaging.ensureThreadForBooking(stay.bookingId));
  const messageId = await queue(messaging, threadId, rule, words.text, run.at);
  await repo.carried(runId, threadId, messageId);
  if (words.usesCode)
    await new DrizzleAccessRepository(tx, orgId, deps.crypto).markTold(stay.bookingId);
  return { messageId, threadId };
}

const queue = (
  messaging: DrizzleMessagingRepository,
  threadId: string,
  rule: AutomaticMessage,
  body: string,
  sentAt: string,
): Promise<string> =>
  messaging.queueGuestMessage(threadId, {
    authorType: "automation",
    authorId: null,
    body,
    sentAt,
    automation: { ruleId: rule.id, version: rule.version, name: rule.name },
  });

// ---- guests who write ----------------------------------------------------------------------------

/** "We are asleep, you will hear from us in the morning", and "thank you for asking". */
async function acknowledge(
  deps: MessagingDeps,
  orgId: string,
  on: readonly AutomaticMessage[],
  nowMs: number,
): Promise<number> {
  const notes = on.filter((m) => answersAGuest(m.trigger));
  if (notes.length === 0) return 0;
  const guests = await asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzleJourneyRepository(tx, orgId, deps.crypto);
    const all = (await repo.waitingGuests(iso(nowMs - ACKNOWLEDGE_WITHIN_MS)))
      .filter((g) => !g.stopped)
      .flatMap((guest) => {
        const note = acknowledgement(notes, guest, nowMs);
        return note ? [{ guest, ...note }] : [];
      });
    const told = await repo.runs(all.map((a) => a.key));
    return all.filter((a) => !told.has(a.key));
  });
  let sent = 0;
  for (const { guest, rule, key } of guests)
    try {
      const run = {
        ruleId: rule.id,
        ruleVersion: rule.version,
        propertyId: guest.propertyId,
        bookingId: guest.bookingId,
        threadId: guest.threadId,
        key,
        plannedFor: guest.lastInboundAt,
        at: iso(nowMs),
      };
      sent += await asSystem(deps.db, orgId, (tx) => note(deps, tx, orgId, rule, guest, run));
    } catch (e) {
      deps.log.error(
        { ruleId: rule.id, threadId: guest.threadId, err: errorText(e) },
        "automation.note.failed",
      );
    }
  return sent;
}

async function note(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  rule: AutomaticMessage,
  guest: WaitingGuest,
  run: Omit<RunToWrite, "state" | "reason"> & { threadId: string },
): Promise<number> {
  const repo = new DrizzleJourneyRepository(tx, orgId, deps.crypto);
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const ctx =
    (guest.bookingId ? await messaging.templateContext(guest.bookingId) : null) ??
    (await messaging.placeContext(guest.propertyId, guest.language, {}, guest.guestName));
  const { text, missing } = writtenFor(rule, ctx);
  if (missing.length > 0) {
    // it is about this minute: filled in tomorrow, nobody wants it any more
    await repo.claim({ ...run, state: "skipped", reason: writeReason("missing", missing) });
    return 0;
  }
  const runId = await repo.claim({ ...run, state: "sent", reason: null });
  if (runId === null) return 0;
  await repo.carried(runId, run.threadId, await queue(messaging, run.threadId, rule, text, run.at));
  return 1;
}
