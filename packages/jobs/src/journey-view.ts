import {
  answersAGuest,
  channelCapabilities,
  CODE_FIELDS,
  credentialWindow,
  dueMoment,
  localTime,
  LocalDate,
  messageStep,
  momentOf,
  nothingToPay,
  plannedFor,
  reachOf,
  ruleApplies,
  runKey,
  writeReason,
  type AutomationRule,
  type Clock,
  type Crypto,
  type Step,
  type TemplateContext,
  type WrittenMessage,
} from "@pms/core";
import {
  BY_HAND,
  DrizzleAccessRepository,
  DrizzleJourneyRepository,
  DrizzleMessagingRepository,
  wayInNote,
  wayShown,
  type AutomaticMessage,
  type MessageRun,
  type StayToWrite,
  type Tx,
} from "@pms/db";
import { calm, readerOf, runOf, send, stepOf, wordsFor, type Reader } from "./journey.js";

/**
 * The guest journey as the pages show it (spec 09 §9.5): what one guest reads and when, what a
 * message would have done for the guests of the last weeks, and one message sent or left out by
 * hand. The answers come from the same rules the sender asks, so a page promises nothing that
 * will not happen.
 */
export interface JourneyDeps {
  tx: Tx;
  orgId: string;
  crypto: Crypto;
  clock: Clock;
}

/** One message in the journey of one guest: what became of it, or what will. */
export interface GuestMessage extends WrittenMessage {
  message: AutomaticMessage;
  key: string;
  run: MessageRun | null;
  /** What happens next; null once it went out or was dropped, and where no stay says when. */
  step: Step | null;
  /** Where it stands in the journey. */
  plannedMs: number;
  /** A draft is shown to any guest; this says whether it would go to this one. */
  applies: boolean;
}
export interface GuestJourney {
  /** Without a booking for the invented guest of a host nobody has booked with yet. */
  stay: StayToWrite;
  invented: boolean;
  threadId: string | null;
  messages: GuestMessage[];
}

/** An invented guest at a place, or at the first one. */
export interface InventedGuest {
  propertyId: string | null;
  name: string;
  language: string;
}

/** The whole conversation planned with one guest, in its order: sent and still to come. */
export async function guestJourney(
  deps: JourneyDeps,
  who: string | InventedGuest,
  /** Other messages than the ones kept: how a draft would reach this guest. */
  drafts?: readonly AutomaticMessage[],
): Promise<GuestJourney | null> {
  const { tx, orgId } = deps;
  const repo = new DrizzleJourneyRepository(tx, orgId, deps.crypto);
  const nowMs = deps.clock.now().epochMilliseconds;
  const found = typeof who === "string" ? await realGuest(deps, who) : await invented(deps, who);
  if (!found) return null;
  const { stay, reader } = found;
  const real = typeof who === "string";
  const { threadId, ...talk } = real ? await repo.talk(stay, nowMs) : { threadId: null, ...calm };
  const runs = real ? await repo.runsOf(stay.bookingId) : new Map<string, MessageRun>();
  const messages: GuestMessage[] = [];
  for (const message of drafts ?? (await repo.messages())) {
    const applies = !answersAGuest(message.trigger) && ruleApplies(message, stay);
    if (!applies && !drafts) continue;
    const key = runKey(message, stay);
    const run = runs.get(key) ?? null;
    const { usesCode: _, ...words } = wordsFor(message, reader);
    const input = { rule: message, stay, nowMs, talk, missing: words.missing };
    const over = run !== null && run.state !== "held";
    messages.push({
      message,
      key,
      run,
      ...words,
      // nights beside an invented stay are nobody's
      step:
        over || !applies ? null : real ? await stepOf(deps, tx, orgId, input) : inventedStep(input),
      plannedMs: plannedFor(message, stay),
      applies,
    });
  }
  messages.sort((a, b) => a.plannedMs - b.plannedMs);
  return { stay, invented: !real, threadId, messages };
}

const inventedStep = (i: Parameters<typeof stepOf>[3]): Step =>
  messageStep({ ...i, stopped: i.stay.stopped, free: { before: true, after: true } });

interface Found {
  stay: StayToWrite;
  reader: Reader;
}

async function realGuest(deps: JourneyDeps, bookingId: string): Promise<Found | null> {
  const stay = await new DrizzleJourneyRepository(deps.tx, deps.orgId, deps.crypto).stay(bookingId);
  if (!stay) return null;
  return { stay, reader: await readerOf(deps, deps.tx, deps.orgId, stay, { covered: true }) };
}

const DAY = 86_400_000;

/** How far off the invented guest arrives, and for how long: every message has its turn. */
const ARRIVES_IN_DAYS = 6;
const STAYS_NIGHTS = 4;

/** Somebody who has just booked, so that a host reads the messages before anybody gets one. */
async function invented(deps: JourneyDeps, who: InventedGuest): Promise<Found | null> {
  const repo = new DrizzleJourneyRepository(deps.tx, deps.orgId, deps.crypto);
  const place = await repo.placeToShow(who.propertyId);
  if (!place) return null;
  const nowMs = deps.clock.now().epochMilliseconds;
  const messaging = new DrizzleMessagingRepository(deps.tx, deps.orgId, deps.crypto);
  const about = await messaging.placeContext(
    place.propertyId,
    who.language,
    place.attributes,
    who.name,
  );
  const arrival = LocalDate.parse(localTime(nowMs, place.timezone).date).plusDays(ARRIVES_IN_DAYS);
  const arrivalDate = arrival.toString();
  const departureDate = arrival.plusDays(STAYS_NIGHTS).toString();
  const at = new Date(nowMs).toISOString();
  const money = (minor: number) => ({ minor, currency: place.currency });
  const hours = {
    checkInTime: about.property.check_in_time ?? "15:00",
    checkOutTime: about.property.check_out_time ?? "11:00",
  };
  const window = credentialWindow({
    arrivalDate,
    departureDate,
    timezone: place.timezone,
    ...hours,
  });
  const units = place.unitId ? [place.unitId] : [];
  const { way, codes } = await wayShown(deps.tx, place.propertyId, units);
  const note = await wayInNote(deps.tx, place.propertyId, units, who.language);
  const ctx: TemplateContext = {
    ...about,
    guest: { ...about.guest, first_name: who.name, language: who.language },
    booking: {
      arrival: arrivalDate,
      departure: departureDate,
      nights: STAYS_NIGHTS,
      total: money(48_000),
      balance: money(12_000),
      reference: "ABC12345",
    },
    unit: {
      ...about.unit,
      ...(place.unitName ? { name: place.unitName } : {}),
      ...(note ? { access_instructions: note.text } : {}),
    },
    ...(way === "door"
      ? { access: { codes, valid_from: window.validFrom, valid_to: window.validTo } }
      : {}),
    ...(way === "met" ? { unneeded: CODE_FIELDS } : {}),
  };
  const stay: StayToWrite = {
    bookingId: "",
    propertyId: place.propertyId,
    propertyTitle: place.title,
    provider: "airbnb",
    status: "new",
    noShow: false,
    arrivalDate,
    departureDate,
    timezone: place.timezone,
    ...hours,
    bookedAt: at,
    changedAt: at,
    checkedInAt: null,
    wayIn: way === null ? "no_way_in" : { id: "", validFrom: window.validFrom, since: at },
    readyAt: null,
    imported: false,
    stopped: false,
  };
  return { stay, reader: { ctx, unreachable: false } };
}

// ---- a trial run ---------------------------------------------------------------------------------

/** Read for real, one by one: enough to know, few enough to wait for. */
const MOST_READ = 60;

export interface Trial {
  days: number;
  /** Guests whose moment for this message fell into these days. */
  guests: number;
  /** Of those, how many texts were written out to see what they lack. */
  read: number;
  complete: number;
  /** What was not filled in, and where. */
  missing: Array<{ field: string; guests: number; places: Array<{ id: string; title: string }> }>;
  /** Who does not get it at all, and why. */
  without: Array<{ why: string; guests: number }>;
  /** What they read, and in what they would rather have read it. */
  languages: Array<{ language: string; guests: number; written: boolean }>;
  /** Who gets it next. */
  next: TrialGuest[];
  /** Guests whose moment has passed and who can still use it: they get it at once, if wanted. */
  passed: TrialGuest[];
}
export interface TrialGuest {
  bookingId: string;
  name: string | null;
  propertyTitle: string;
  arrivalDate: string;
  departureDate: string;
  timezone: string;
  atMs: number;
}

/**
 * What a message would have done in the last weeks, on the stays as they really were. Null for the
 * two that answer somebody who writes: no stay says when that happens.
 */
export async function tryMessage(
  deps: JourneyDeps,
  draft: AutomaticMessage,
  days = 30,
): Promise<Trial | null> {
  if (answersAGuest(draft.trigger)) return null;
  const { tx, orgId } = deps;
  const repo = new DrizzleJourneyRepository(tx, orgId, deps.crypto);
  const nowMs = deps.clock.now().epochMilliseconds;
  const from = nowMs - days * DAY;
  const rule: AutomaticMessage = { ...draft, enabled: true, since: null };
  const reach = reachOf([rule]);
  const nowIso = new Date(nowMs).toISOString();
  const stays = await repo.stays({
    nowIso,
    today: nowIso.slice(0, 10),
    behind: reach.behind + days,
    ahead: reach.ahead + days,
    ready: rule.trigger === "place_ready" ? days : null,
  });
  const had: Array<{ stay: StayToWrite; atMs: number }> = [];
  const coming: typeof had = [];
  const passed: typeof had = [];
  const without = new Map<string, number>();
  const codes = await codesOfToday(deps, stays);
  for (const read of stays) {
    if (!ruleApplies(rule, read)) continue;
    const window = codes.has(read.bookingId) ? credentialWindow(read) : null;
    const stay = window
      ? { ...read, wayIn: { id: "", validFrom: window.validFrom, since: read.bookedAt } }
      : read;
    const planned = plannedFor(rule, stay);
    const then = planned >= from && planned <= nowMs;
    const moment = channelCapabilities(stay.provider).messaging
      ? momentOf(rule, stay)
      : ("no_messages" as const);
    if (typeof moment === "string") {
      if (then) without.set(moment, (without.get(moment) ?? 0) + 1);
      continue;
    }
    const one = { stay, atMs: moment.atMs };
    if (moment.atMs > nowMs) coming.push(one);
    else {
      if (moment.atMs >= from) had.push(one);
      if (nowMs <= moment.untilMs) passed.push(one);
    }
  }
  const gone = await repo.runs(passed.map((p) => runKey(rule, p.stay)));
  const still = passed.filter((p) => !gone.has(runKey(rule, p.stay)));
  const byTime = (a: { atMs: number }, b: { atMs: number }): number => a.atMs - b.atMs;
  const next = coming.sort(byTime).slice(0, 3);
  const names = await repo.guestNames([...next, ...still].map((x) => x.stay.bookingId));
  const guestOf = ({ stay, atMs }: { stay: StayToWrite; atMs: number }): TrialGuest => ({
    bookingId: stay.bookingId,
    name: names.get(stay.bookingId) ?? null,
    propertyTitle: stay.propertyTitle,
    arrivalDate: stay.arrivalDate,
    departureDate: stay.departureDate,
    timezone: stay.timezone,
    atMs,
  });
  const { paid, ...words } = await readAll(
    deps,
    rule,
    had.sort((a, b) => byTime(b, a)).slice(0, MOST_READ),
    codes,
  );
  if (paid > 0) without.set("nothing_to_pay", paid);
  return {
    days,
    guests: had.length - paid,
    ...words,
    without: [...without]
      .map(([why, guests]) => ({ why, guests }))
      .sort((a, b) => b.guests - a.guests),
    next: next.map(guestOf),
    passed: still.sort(byTime).map(guestOf),
  };
}

/**
 * Guests who came before their place said how they get in never had a code. They are read as if
 * the place had always said it: whoever has just set it up wants to see the message as it will be.
 */
async function codesOfToday(
  deps: JourneyDeps,
  stays: readonly StayToWrite[],
): Promise<ReadonlyMap<string, NonNullable<TemplateContext["access"]>>> {
  const without = stays.filter((stay) => stay.wayIn === "code_not_set");
  const places = [...new Set(without.map((stay) => stay.propertyId))];
  const said = await new DrizzleAccessRepository(deps.tx, deps.orgId, deps.crypto).saidSince(
    places,
  );
  const covered = new Map<string, Awaited<ReturnType<typeof wayShown>>["codes"]>();
  for (const id of said.keys()) covered.set(id, (await wayShown(deps.tx, id, [])).codes);
  const out = new Map<string, NonNullable<TemplateContext["access"]>>();
  for (const stay of without) {
    const since = said.get(stay.propertyId);
    const codes = covered.get(stay.propertyId) ?? [];
    const window = credentialWindow(stay);
    if (!since || codes.length === 0 || Date.parse(window.validFrom) >= Date.parse(since)) continue;
    out.set(stay.bookingId, { codes, valid_from: window.validFrom, valid_to: window.validTo });
  }
  return out;
}

/** Write the message out for these guests and count what it lacks. */
async function readAll(
  deps: JourneyDeps,
  rule: AutomaticMessage,
  guests: ReadonlyArray<{ stay: StayToWrite }>,
  codes: ReadonlyMap<string, NonNullable<TemplateContext["access"]>>,
): Promise<Pick<Trial, "read" | "complete" | "missing" | "languages"> & { paid: number }> {
  const lacks = new Map<string, { guests: number; places: Map<string, string> }>();
  const languages = new Map<string, { guests: number; written: boolean }>();
  let complete = 0;
  let paid = 0;
  for (const { stay } of guests) {
    const read = await readerOf(deps, deps.tx, deps.orgId, stay, { covered: true });
    const access = codes.get(stay.bookingId);
    const reader = access ? { ...read, ctx: { ...read.ctx, access } } : read;
    const words = wordsFor(rule, reader);
    if (nothingToPay(words.missing)) {
      paid++;
      continue;
    }
    if (words.missing.length === 0) complete++;
    for (const field of words.missing) {
      const l = lacks.get(field) ?? { guests: 0, places: new Map<string, string>() };
      l.guests++;
      l.places.set(stay.propertyId, stay.propertyTitle);
      lacks.set(field, l);
    }
    const language = (reader.ctx.guest.language ?? words.locale).slice(0, 2).toLowerCase();
    const written = words.locale.slice(0, 2) === language;
    const seen = languages.get(language) ?? { guests: 0, written };
    languages.set(language, { ...seen, guests: seen.guests + 1 });
  }
  const most = <T extends { guests: number }>(list: T[]): T[] =>
    list.sort((a, b) => b.guests - a.guests);
  return {
    paid,
    read: guests.length - paid,
    complete,
    missing: most(
      [...lacks].map(([field, l]) => ({
        field,
        guests: l.guests,
        places: [...l.places].map(([id, title]) => ({ id, title })),
      })),
    ),
    languages: most([...languages].map(([language, l]) => ({ language, ...l }))),
  };
}

/** Guests for whom the moment of one of these messages has passed, and who can still use it. */
export async function momentPassed(
  deps: JourneyDeps,
  messages: readonly AutomaticMessage[],
): Promise<Array<{ messageId: string; bookingId: string; name: string | null }>> {
  const rules = messages
    .filter((m) => !answersAGuest(m.trigger))
    .map((m) => ({ ...m, enabled: true, since: null }));
  if (rules.length === 0) return [];
  const repo = new DrizzleJourneyRepository(deps.tx, deps.orgId, deps.crypto);
  const nowMs = deps.clock.now().epochMilliseconds;
  const nowIso = new Date(nowMs).toISOString();
  const stays = await repo.stays({
    nowIso,
    today: nowIso.slice(0, 10),
    ...reachOf(rules),
    ready: rules.some((r) => r.trigger === "place_ready") ? 1 : null,
  });
  const due = stays.flatMap((stay) =>
    channelCapabilities(stay.provider).messaging
      ? rules
          .filter((r) => ruleApplies(r, stay) && dueMoment(r, stay, nowMs) !== null)
          .map((rule) => ({ rule, stay, key: runKey(rule, stay) }))
      : [],
  );
  const gone = await repo.runs(due.map((d) => d.key));
  const open = due.filter((d) => !gone.has(d.key));
  const names = await repo.guestNames(open.map((d) => d.stay.bookingId));
  return open.map(({ rule, stay }) => ({
    messageId: rule.id,
    bookingId: stay.bookingId,
    name: names.get(stay.bookingId) ?? null,
  }));
}

// ---- one message by hand -------------------------------------------------------------------------

export type AskedNow =
  | { done: true; messageId: string; threadId: string }
  | { done: false; why: "gone" | "sent" | "no_messages" }
  | { done: false; why: "missing"; fields: string[] };

/**
 * Send one message of a guest's journey now, because a person says so: no hour, limit or open
 * question holds it back, only words that are not complete (MSG-19). The caller has it delivered.
 */
export async function sendAutomaticNow(
  deps: JourneyDeps,
  messageId: string,
  bookingId: string,
): Promise<AskedNow> {
  const { tx, orgId } = deps;
  const repo = new DrizzleJourneyRepository(tx, orgId, deps.crypto);
  const rule = await repo.message(messageId);
  const stay = await repo.stay(bookingId);
  if (!rule || !stay) return { done: false, why: "gone" };
  const nowMs = deps.clock.now().epochMilliseconds;
  const { threadId } = await repo.talk(stay, nowMs);
  if (!channelCapabilities(stay.provider).messaging) return { done: false, why: "no_messages" };
  const words = wordsFor(rule, await readerOf(deps, tx, orgId, stay));
  if (words.missing.length > 0) return { done: false, why: "missing", fields: words.missing };
  const run = { ...runOf(dueNow(rule, stay), nowMs), threadId };
  const gone = await send(deps, tx, orgId, rule, run, words, stay, true);
  return gone ? { done: true, ...gone } : { done: false, why: "sent" };
}

/** Leave one message out for this guest, or take that back. False when it has gone already. */
export async function dropAutomatic(
  deps: JourneyDeps,
  messageId: string,
  bookingId: string,
  drop: boolean,
): Promise<boolean> {
  const repo = new DrizzleJourneyRepository(deps.tx, deps.orgId, deps.crypto);
  const rule = await repo.message(messageId);
  const stay = await repo.stay(bookingId);
  if (!rule || !stay) return false;
  const d = dueNow(rule, stay);
  if (!drop) return repo.forget(d.key, true);
  const run = runOf(d, deps.clock.now().epochMilliseconds);
  return (await repo.claim({ ...run, state: "skipped", reason: writeReason(BY_HAND) })) !== null;
}

const dueNow = (rule: AutomaticMessage & AutomationRule, stay: StayToWrite) => ({
  rule,
  stay,
  key: runKey(rule, stay),
  plannedMs: plannedFor(rule, stay),
});
