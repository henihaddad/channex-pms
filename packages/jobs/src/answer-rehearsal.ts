import {
  accessRevealOpen,
  asksSomething,
  credentialWindow,
  gapKey,
  gapsIn,
  GUEST_LANGUAGES,
  isWithin,
  localTime,
  LocalDate,
  median,
  NIGHT_HOURS,
  playAgain,
  stayStands,
  triage,
  verdictOn,
  type AnswerOption,
  type AskKind,
  type Clock,
  type Crypto,
  type Doubt,
  type Gap,
  type ReadThen,
  type Reason,
  type SaidThen,
  type StayFacts,
  type TurnThen,
  type Why,
} from "@pms/core";
import {
  DrizzleAnswersProofRepository,
  noteOf,
  placesSay,
  shownOf,
  waysIn,
  type InboxSettings,
  type PastStay,
  type PlaceSays,
  type Tx,
  type WayToShow,
} from "@pms/db";
import type { GuestAccess } from "./access.js";
import { saidByThePlace, soldOn } from "./answers.js";
import type { ReplyLanguage } from "./reply-phrases.js";
import { answeredIn, writeAnswers, type WrittenAnswer } from "./written-answers.js";

/**
 * What a place would say by itself, before anybody lets it (spec 09 §9.2c): last month played
 * again with what is written down today, and a question somebody types to try it. Nothing is sent
 * and nothing is written down. The words, the facts and the rules are those of the real answers.
 *
 * Personas: the `property_manager`, who decides whether to switch it on, and `guest_relations`,
 * who know the questions by heart and want to see what becomes of them.
 */

interface Deps {
  tx: Tx;
  orgId: string;
  crypto: Crypto;
  clock: Clock;
}

/** Who looks: what they read, and whether the way to the door is covered for them. */
export interface Looking {
  reader: string | null;
  covered: boolean;
}

// ---- one question at a place ----------------------------------------------------------------------

/** Somebody who writes: a guest of then, or one that is made up. */
interface Asker {
  name: string;
  /** What the channel says they read. */
  reads: string | null;
  stay: PastStay | null;
}

interface Place {
  says: PlaceSays;
  ways: readonly WayToShow[];
}

/** The stay as it was at that moment. How the calendar looked beside it, nobody has written down. */
function stayAt(stay: PastStay, { hours, timezone }: PlaceSays, atMs: number): StayFacts {
  const today = localTime(atMs, timezone).date;
  const { arrivalDate, departureDate } = stay;
  return {
    arrivalDate,
    departureDate,
    checkIn: stay.checkIn ?? hours.checkIn,
    checkOut: stay.checkOut ?? hours.checkOut,
    house: hours,
    // an earlier check-in or one more night is the host's to grant, whatever the calendar said
    before: { state: "unknown" },
    after: { state: "unknown" },
    extraNight: { free: true, priceMinor: null },
    guests: stay.guests,
    sleeps: null,
    phase: stayStands(
      {
        ...{ arrivalDate, departureDate },
        status: stay.offMs !== null && stay.offMs <= atMs ? "cancelled" : "new",
        stayStates: stay.nobodyCame && today > arrivalDate ? ["no_show"] : [],
      },
      today,
    ),
    channel: soldOn(stay.otaName),
  };
}

/** What stands in place of the host's words about the door, for somebody who may not read them. */
const COVERED = "•••";

/** How they get in, as far as they could know at that moment, by how it is set up today. */
function wayAt(
  { says, ways }: Place,
  asker: Asker,
  facts: StayFacts | null,
  language: string,
  atMs: number,
  covered: boolean,
): { access: GuestAccess; guideOpen: boolean } {
  if (!facts || !asker.stay) return { access: { state: "none" }, guideOpen: false };
  const { validFrom, validTo } = credentialWindow({
    ...{ arrivalDate: facts.arrivalDate, departureDate: facts.departureDate },
    ...{ timezone: says.timezone, checkInTime: facts.checkIn, checkOutTime: facts.checkOut },
  });
  const off = facts.phase === "cancelled" || facts.phase === "no_show";
  if (off || atMs > Date.parse(validTo))
    return { access: { state: "over", off }, guideOpen: false };
  const at = new Date(atMs).toISOString();
  const guideOpen = accessRevealOpen(at, validFrom, validTo, says.revealHours);
  const { way, codes } = shownOf(ways, asker.stay.unitIds);
  if (way === null) return { access: { state: "none" }, guideOpen };
  const met = way === "met";
  if (!guideOpen) return { access: { state: "hidden", met, opensAt: validFrom }, guideOpen };
  const note = noteOf(ways, asker.stay.unitIds, language);
  return {
    access: {
      ...{ state: "revealed", met, codes, validFrom, validTo },
      note: note && covered ? COVERED : (note?.text ?? null),
      foreign: note?.foreign ?? false,
    },
    guideOpen,
  };
}

/** What was read in a message, and the answer to it. */
interface Answered extends ReadThen {
  written: WrittenAnswer;
  language: ReplyLanguage;
  /** What they write in; null while no message has said it. */
  wrote: string | null;
}

function answerAt(
  place: Place,
  asker: Asker,
  said: readonly Pick<SaidThen, "text" | "files">[],
  at: { atMs: number; ours: string | null; wrote: string | null },
  { reader, covered }: Looking,
): Answered {
  const texts = said.slice(-20).map((m) => m.text);
  const asked = asksSomething(at.ours ?? "");
  const read = triage(texts, {
    files: said.some((m) => m.files),
    before: at.wrote ?? asker.reads,
    asked,
  });
  const wrote = read.language ?? at.wrote;
  const who = {
    name: asker.name,
    ...answeredIn(wrote, asker.reads),
    currency: asker.stay?.currency ?? place.says.currency,
    asked,
  };
  const { language } = who;
  const stay = asker.stay && stayAt(asker.stay, place.says, at.atMs);
  const way = wayAt(place, asker, stay, language, at.atMs, covered);
  const facts = { ...saidByThePlace(place.says, way, read, language), stay };
  const written = writeAnswers(texts, read, who, facts, reader);
  return {
    needed: read.answerNeeded,
    asks: read.asks,
    reasons: written.reasons,
    ...{ written, language, wrote },
  };
}

/** The answer in the reader's own language, where the guest gets it in another one. */
function meaningOf({ cards }: WrittenAnswer): string | null {
  const chosen = cards.flatMap((c) => c.options.filter((o) => o.recommended));
  return chosen.some((o) => o.meaning)
    ? [...new Set(chosen.map((o) => o.meaning ?? o.text))].join("\n\n")
    : null;
}

// ---- last month, played again ---------------------------------------------------------------------

/** One time a guest waited last month, and what they would have read. */
export interface PlayedQuestion {
  threadId: string;
  propertyTitle: string;
  timezone: string;
  /** Empty where nobody knows it. */
  guestName: string;
  /** When they wrote, ISO, UTC. */
  at: string;
  /** All they wrote before anybody answered. */
  said: string;
  asks: AskKind[];
  /** What they would have read; empty where a person has to write it. */
  answer: string;
  meaning: string | null;
  /** Why it is left to a person. */
  reasons: Reason[];
  unsure: Doubt[];
  /** After how many minutes people answered; null when they never did. */
  took: number | null;
}

/** A line nobody has written, and how many guests asked for it. */
export interface AskedNowhere {
  gap: Gap;
  /** Times, over all places. */
  n: number;
  places: Array<{ id: string; title: string; n: number }>;
  /** How the last of them put it. */
  quote: string;
}

export interface LookBack {
  days: number;
  /** Conversations that were read, the newest ones, and whether there were more. */
  talks: number;
  more: boolean;
  /** Times a guest waited of which the record knows nothing. */
  waited: number;
  byItself: {
    n: number;
    /** Of those, written while people sleep. */
    atNight: number;
    /** The middle one of the times people took for them, in minutes. */
    took: number | null;
    /** Nobody ever answered them. */
    never: number;
    some: PlayedQuestion[];
  };
  /** People were quicker than the place would have been. */
  quicker: number;
  left: { n: number; why: Array<{ why: Why; n: number }>; some: PlayedQuestion[] };
  /** Place by place, the one with the most questions first. */
  places: Array<{ id: string; title: string; waited: number; byItself: number }>;
  /** Asked, and written nowhere to this day: also where a place answers by itself already. */
  nowhere: AskedNowhere[];
}

const DAY_MS = 86_400_000;
export const LOOK_BACK_DAYS = 30;
/** Conversations that are read: enough to judge by, few enough to wait for. */
const MOST_TALKS = 200;
/** Examples of what would have gone out, and of what would not. */
const SOME = 6;
const cut = (s: string, most: number): string =>
  s.length > most ? `${s.slice(0, most).trimEnd()}…` : s;

/** One place alone, and what it does not say or do yet. */
export interface Rehearsed {
  propertyId: string;
  /** With these every question counts, also one of which the record knows what became. */
  asIf?: Partial<InboxSettings>;
}

export async function lookBack(
  deps: Deps,
  look: Looking,
  { propertyId, asIf }: Partial<Rehearsed> = {},
): Promise<LookBack> {
  const { tx, orgId, crypto, clock } = deps;
  const nowMs = clock.now().epochMilliseconds;
  const sinceMs = nowMs - LOOK_BACK_DAYS * DAY_MS;
  const proof = new DrizzleAnswersProofRepository(tx, orgId, crypto);
  const { talks, more } = await proof.talks(
    new Date(sinceMs).toISOString(),
    MOST_TALKS,
    propertyId,
  );
  const ids = [...new Set(talks.map((t) => t.propertyId))];
  const places = await placesSay(tx, orgId, ids);
  const ways = await waysIn(tx, ids);

  const all: Played[] = [];
  const nowhere = new Map<string, AskedNowhere>();
  for (const [i, talk] of talks.entries()) {
    // reading them all takes a second of a process that others wait for as well
    if (i % 20 === 19) await new Promise((next) => setTimeout(next, 0));
    const found = places.get(talk.propertyId);
    if (!found) continue;
    const says = { ...found, ...asIf };
    // by other rules, nothing has gone out by itself yet
    const heard = asIf ? talk.said.filter((m) => m.by !== "itself") : talk.said;
    const place: Place = { says, ways: ways.get(says.id) ?? [] };
    const asker: Asker = { name: talk.guestName, reads: talk.guestLanguage, stay: talk.stay };
    let wrote: string | null = null;
    const turns = playAgain(heard, says.autoAnswer, says.timezone, nowMs, (said, ours) => {
      const answered: Answered = answerAt(
        place,
        asker,
        said,
        { atMs: said.at(-1)!.atMs, ours, wrote },
        look,
      );
      wrote = answered.wrote;
      return answered;
    });
    for (const turn of turns) {
      if (turn.said[0]!.atMs < sinceMs || turn.outcome === "closed") continue;
      for (const [gap, quote] of missingIn(turn.read, says)) count(nowhere, gap, quote, says);
      // what the record knows, and what went out by itself before there was one, is told there
      const known = !asIf && turn.said.some((m) => talk.recorded.has(m.id));
      if (!known && turn.outcome !== "waiting" && turn.answered?.by !== "itself")
        all.push({ turn, says, threadId: talk.threadId, guestName: talk.guestName });
    }
  }
  all.sort((a, b) => wroteAt(b) - wroteAt(a));
  return {
    ...{ days: LOOK_BACK_DAYS, talks: talks.length, more },
    ...summedUp(all, nowMs),
    nowhere: [...nowhere.values()].sort((a, b) => b.n - a.n),
  };
}

interface Played {
  turn: TurnThen<Answered>;
  says: PlaceSays;
  threadId: string;
  guestName: string;
}
const wroteAt = ({ turn }: Played): number => turn.said.at(-1)!.atMs;
/** From the first thing they wrote until people answered, in minutes. */
const took = ({ turn }: Played): number | null =>
  turn.answered && Math.round((turn.answered.atMs - turn.said[0]!.atMs) / 60_000);

/** What is missing in the answer to it, each with the sentence that asked for it. */
function missingIn(
  { written: { cards }, reasons, language }: Answered,
  says: PlaceSays,
): Array<[Gap, string]> {
  const lines = cards.flatMap((c) => gapsIn([c]).map((g): [Gap, string] => [g, c.ask.quote]));
  // the guide says it, in a language that is not theirs; somebody comes about a problem anyway
  const told = cards.find(
    (c) => c.ask.kind !== "problem" && c.options.some((o) => o.recommended && fromGuide(o)),
  );
  const there = says.guides.some((g) => g.locale.slice(0, 2) === language);
  const foreign = !there && reasons.some((r) => r.why === "other_language");
  if (told && foreign && canBeWritten(language))
    lines.push([{ at: "translation", language }, told.ask.quote]);
  return lines;
}
const fromGuide = (o: AnswerOption): boolean => o.quotes?.includes("guide") ?? false;
const canBeWritten = (language: string): boolean =>
  (GUEST_LANGUAGES as readonly string[]).includes(language);

function count(
  into: Map<string, AskedNowhere>,
  gap: Gap,
  quote: string,
  { id, title }: PlaceSays,
): void {
  const key = gapKey(gap);
  const known = into.get(key) ?? { gap, n: 0, places: [], quote: cut(quote, 160) };
  into.set(key, known);
  known.n++;
  const here = known.places.find((p) => p.id === id);
  if (here) here.n++;
  else known.places.push({ id, title, n: 1 });
}

function summedUp(
  all: readonly Played[],
  nowMs: number,
): Pick<LookBack, "waited" | "byItself" | "quicker" | "left" | "places"> {
  const sent = all.filter((p) => p.turn.outcome === "sent");
  const left = all.filter((p) => p.turn.outcome === "left");
  const places = new Map<string, LookBack["places"][number]>();
  for (const { says, turn } of all) {
    const p = places.get(says.id) ?? { id: says.id, title: says.title, waited: 0, byItself: 0 };
    places.set(says.id, p);
    p.waited++;
    if (turn.outcome === "sent") p.byItself++;
  }
  const why = new Map<Why, number>();
  for (const { turn } of left)
    why.set(turn.reasons[0]!.why, (why.get(turn.reasons[0]!.why) ?? 0) + 1);
  const kinds = (p: Played) => p.turn.read.asks.map((a) => a.kind).join();
  return {
    waited: all.length,
    byItself: {
      n: sent.length,
      atNight: sent.filter((p) => isWithin(wroteAt(p), NIGHT_HOURS, p.says.timezone)).length,
      took: median(sent.flatMap((p) => took(p) ?? [])),
      never: sent.filter((p) => !p.turn.answered && nowMs - wroteAt(p) > DAY_MS).length,
      some: varied(sent, kinds, SOME).map(questionOf),
    },
    quicker: all.filter((p) => p.turn.outcome === "passed").length,
    left: {
      n: left.length,
      why: [...why].map(([w, n]) => ({ why: w, n })).sort((a, b) => b.n - a.n),
      some: varied(left, (p) => p.turn.reasons[0]!.why, SOME).map(questionOf),
    },
    places: [...places.values()].sort((a, b) => b.waited - a.waited),
  };
}

/** One of every kind first, then the newest of the others, and all of them in their order. */
function varied<T>(items: readonly T[], kindOf: (item: T) => string, most: number): T[] {
  const first = new Map<string, T>();
  for (const x of items) if (!first.has(kindOf(x))) first.set(kindOf(x), x);
  const firsts = new Set(first.values());
  const others = items.filter((x) => !firsts.has(x));
  const taken = new Set([...firsts, ...others].slice(0, most));
  return items.filter((x) => taken.has(x));
}

function questionOf(p: Played): PlayedQuestion {
  const { turn, says, threadId, guestName } = p;
  const { written, asks } = turn.read;
  return {
    ...{ threadId, guestName, propertyTitle: says.title, timezone: says.timezone },
    at: new Date(wroteAt(p)).toISOString(),
    said: cut(turn.said.map((m) => m.text).join("\n"), 600),
    asks: asks.map((a) => a.kind),
    answer: written.draft,
    meaning: meaningOf(written),
    reasons: turn.reasons,
    unsure: written.unsure,
    took: took(p),
  };
}

// ---- a question somebody types -------------------------------------------------------------------

/** Who is asking: somebody who has not booked, who comes in two weeks, or who is there now. */
export const ASKERS = ["asking", "coming", "there"] as const;
export type AskerKind = (typeof ASKERS)[number];

export interface TriedAnswer {
  asks: AskKind[];
  /** The language of the answer. */
  language: ReplyLanguage;
  /** When it goes out, ISO, UTC; null when it does not go out by itself. */
  goesAt: string | null;
  timezone: string;
  /** Nobody waits for anything: "Thank you, see you on Friday!" */
  closed: boolean;
  /** The answer, or what a person finds in the reply box; empty when they start from nothing. */
  answer: string;
  meaning: string | null;
  reasons: Reason[];
  unsure: Doubt[];
  /** What would have to be written down for it. */
  nowhere: Gap[];
}

const STAYS: Record<Exclude<AskerKind, "asking">, readonly [from: number, nights: number]> = {
  coming: [14, 4],
  there: [-1, 4],
};

/** What a guest who writes this now would get, and why not by itself. Null for a place that is gone. */
export async function tryAnswer(
  { tx, orgId, clock }: Deps,
  i: { propertyId: string; text: string; asker: AskerKind; name: string; language: string },
  look: Looking,
): Promise<TriedAnswer | null> {
  const says = (await placesSay(tx, orgId, [i.propertyId])).get(i.propertyId);
  if (!says) return null;
  const ways = (await waysIn(tx, [says.id])).get(says.id) ?? [];
  const atMs = clock.now().epochMilliseconds;
  const [from, nights] = i.asker === "asking" ? [0, 0] : STAYS[i.asker];
  const arrival = LocalDate.parse(localTime(atMs, says.timezone).date).plusDays(from);
  const room = ways.find((w) => w.unitId !== null)?.unitId;
  const stay: PastStay | null =
    i.asker === "asking"
      ? null
      : {
          arrivalDate: arrival.toString(),
          departureDate: arrival.plusDays(nights).toString(),
          ...{ checkIn: null, checkOut: null, currency: says.currency, otaName: null, guests: 2 },
          ...{ unitIds: room ? [room] : [], offMs: null, nobodyCame: false },
        };
  const read = answerAt(
    { says, ways },
    { name: i.name, reads: i.language, stay },
    [{ text: i.text, files: false }],
    { atMs, ours: null, wrote: null },
    look,
  );
  const { written, language } = read;
  const verdict = verdictOn(
    { ...read, wroteMs: atMs },
    says.autoAnswer,
    { byHand: false, given: [] },
    says.timezone,
    atMs,
  );
  return {
    asks: read.asks.map((a) => a.kind),
    language,
    goesAt: verdict.state === "waiting" ? new Date(verdict.dueMs).toISOString() : null,
    timezone: says.timezone,
    closed: verdict.state === "closed",
    answer: written.draft,
    meaning: meaningOf(written),
    reasons: verdict.state === "left" ? verdict.reasons : [],
    unsure: written.unsure,
    nowhere: missingIn(read, says).map(([gap]) => gap),
  };
}
