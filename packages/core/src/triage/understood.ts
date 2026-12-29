import { latinDigits } from "../shared/digits.js";
import { cameFrom, means, onlyManners, saysSomething, turns } from "./manners.js";
import { bareText, tonguesOf, type Tongue } from "./notation.js";
import { CLOSING, COURTESY, IDLE_QUESTION, LACKING, LANDING, REQUESTS } from "./phrases.js";
import { readSentences, type Sentence } from "./sentence.js";
import { speaksOf, THINGS, thingsNamed, type Thing } from "./things.js";
import { cover, tokensOf, typedAsName, type Token, type Tokens } from "./tokens.js";
import type { Ask, AskKind } from "./types.js";
import { WANT_WORDS } from "./wants.js";
import {
  ABOUT,
  BESIDE,
  CLOCK,
  COUNTED,
  DAYS,
  GREETING,
  NUMBERS,
  ORDINARY,
  PLEASANTRIES,
  PRAISE,
  ROOMS,
  SIGNING,
  TALK,
  THE_PLACE,
  TURNING,
  WISH,
} from "./words.js";

/**
 * Before an answer leaves without a person, the message is read once more the other way round: not
 * what it seems to ask, but whether anything stands in it that nobody understood (spec 09 §9.2b).
 * "Is there parking for a caravan?" asks for the parking, and the caravan is why the answer about
 * the parking is not one. The rule is that every word is known, or stands in the reply.
 *
 * It costs a person a look now and then that was not needed, and never costs a guest a wrong reply
 * that nobody saw. The words nobody knew are kept, so whoever looks sees why at a glance.
 */

/** One paragraph of the reply, and what it answers. */
export interface Answered {
  ask: Ask;
  text: string;
  /** The house has said yes or no: "Pets are welcome" need not name the cat. */
  settled?: boolean;
}

export interface Doubt {
  /** The sentence, as the guest wrote it. */
  quote: string;
  /** What in it nobody is sure of, in the guest's own spelling; none when it is all of it. */
  words: string[];
}

export interface Whose {
  language: string | null;
  /** Names a message may hold and still be understood: the guest's, the place's, its town's. */
  names?: readonly string[];
  /** Our last message asked them something. */
  asked?: boolean;
  /** What a person answers in any case: they read those sentences themselves. */
  waits?: readonly AskKind[];
}

/** Asks that a "we have not received it yet" is another way to ask for. */
const TOLD_TO_GUESTS: ReadonlySet<AskKind> = new Set<AskKind>([
  "wifi",
  "arrival",
  "departure",
  "parking",
  "address",
  "hours_in",
  "hours_out",
  "booking",
  "emergency_number",
]);

const COMING: ReadonlySet<AskKind> = new Set<AskKind>(["arrival_time", "early_checkin"]);

export function doubts(
  messages: readonly string[],
  told: readonly Answered[],
  { language, names: called = [], asked = false, waits = [] }: Whose,
): Doubt[] {
  const tongues = tonguesOf(language);
  const reply = new Reply(told);
  // a guest may write "Casa Atlântico"; the "garden" of "The Garden House" stays a question
  const names = new Set(
    called
      .flatMap((n) => tokensOf(n).list.map((t) => t.bare))
      .filter((w) => !saysSomething(w, tongues)),
  );
  const out: Doubt[] = [];
  for (const s of readSentences(messages, tongues)) {
    // a sentence read together with the one before it had every word known already
    if (s.signature || s.joined || s.asks.some((a) => waits.includes(a.kind))) continue;
    if (onlyManners(s.typed, { tongues, asked })) continue;
    const words = unsureOf(s, reply, tongues, names);
    if (words !== null) out.push({ quote: s.typed, words });
  }
  return out;
}

/** The reply as a guest reads it, asked whether a word or a thing stands in it. */
class Reply {
  readonly asks: ReadonlyMap<AskKind, Ask>;
  readonly settled: ReadonlySet<AskKind>;
  readonly #text: string;
  readonly #words: readonly string[];

  constructor(told: readonly Answered[]) {
    this.asks = new Map(told.map((t) => [t.ask.kind, t.ask]));
    this.settled = new Set(told.filter((t) => t.settled).map((t) => t.ask.kind));
    this.#text = told.map((t) => t.text).join("\n");
    this.#words = bareText(latinDigits(this.#text)).trim().split(" ");
  }

  /** The word, or another form of it: "caravans" for "caravan". A number has to be the same one. */
  has(word: string): boolean {
    if (/\d/u.test(word)) return this.#words.includes(latinDigits(word));
    const start = word.slice(0, Math.max(4, word.length - 2));
    return this.#words.some((w) => (word.length < 4 ? w === word : w.startsWith(start)));
  }

  speaksOf(thing: Thing, tongues: readonly Tongue[]): boolean {
    return speaksOf(thing, this.#text, tongues);
  }
}

/** The words of a sentence nobody is sure of; `null` when there is no doubt about it. */
function unsureOf(
  s: Sentence,
  reply: Reply,
  tongues: readonly Tongue[],
  names: ReadonlySet<string>,
): string[] | null {
  const said = tokensOf(s.typed);
  const known = new Set<number>();
  const hello = cover(said, GREETING, known);
  const thanks = [COURTESY, SIGNING].map((l) => cover(said, l, known)).some(Boolean);
  for (const l of [CLOSING, PLEASANTRIES, IDLE_QUESTION]) cover(said, l, known);
  if (known.size === said.list.length) return null;
  if (hello) nameAfter(said, known, tongues);
  dates(s.typed, said, known);

  const kinds = s.asks.map((a) => a.kind);
  const missing = kinds.filter((k) => !reply.asks.has(k));
  // a wish that nobody read as one: "I would like to book your flat"
  const wish = !thanks && s.asks.length === 0 && said.list.some((t) => WISH.has(t.bare, tongues));
  const open = missing.length > 0 || wish || (s.asking && s.asks.length === 0);

  if (kinds.some((k) => TOLD_TO_GUESTS.has(k))) cover(said, LACKING, known);
  // "our flight lands at 21:40": how they come, and all they said is when
  const coming = kinds.length > 0 && kinds.every((k) => COMING.has(k));
  if (coming) cover(said, LANDING, known);
  // a sentence that only tells something may speak of whatever the others ask
  const asks = s.asks.length > 0 ? s.asks : [...reply.asks.values()];
  const named = thingsNamed(s.typed, tongues);
  const settled = kinds.some((k) => reply.settled.has(k));
  const inTown = named.some((t) => THINGS[t].in[0] === "local_tips");
  // "is there a TV in the room?": in which one, where a flat has three of them
  const inside = asks.some((a) => a.kind === "amenities" || a.kind === "heating");
  const hour = asks.some((a) => a.time !== undefined);

  const unsure = said.list.filter((t, i) => {
    if (known.has(i) || names.has(t.bare)) return false;
    if (asks.some((a) => belongsTo(a, t, named, tongues))) return false;
    if (hour && (tellsTheTime(t, asks, said) || CLOCK.has(t.bare, tongues))) return false;
    // "after check-out": the house's own answer about the bags says before and after
    if (turns(t.bare, tongues)) return !(settled && reply.has(t.bare));
    if (counts(said.list, i, tongues)) return false;
    if (
      ORDINARY.has(t.bare, tongues) ||
      THE_PLACE.has(t.bare, tongues) ||
      (!inside && ROOMS.has(t.bare, tongues)) ||
      BESIDE.has(t.bare, tongues) ||
      (s.asks.length === 0 && (TALK.has(t.bare, tongues) || PRAISE.has(t.bare, tongues)))
    )
      return false;
    // "is the museum open on Monday?": which day is the question
    if (DAYS.has(t.bare, tongues) && !inTown) return false;
    if (cameFrom(said.list, i, tongues)) return false;
    return TURNING.has(t.bare, tongues) || !reply.has(t.bare);
  });
  const words = [...new Set(unsure.map((t) => t.typed))];

  // what is named has to stand in the reply, or it answers something else
  const passedOver = settled
    ? []
    : named.filter(
        (t) => !(coming && THINGS[t].in[0] === "local_tips") && !reply.speaksOf(t, tongues),
      );
  for (const thing of passedOver)
    for (const t of said.list)
      if (THINGS[thing].names.has(t.bare, tongues) && !words.includes(t.typed)) words.push(t.typed);

  return open || words.length > 0 || passedOver.length > 0 ? words : null;
}

/** Whether a word is one a guest needs to ask this. */
function belongsTo(
  ask: Ask,
  { bare, word }: Token,
  named: readonly Thing[],
  tongues: readonly Tongue[],
): boolean {
  const list = REQUESTS.find(([k]) => k === ask.kind)?.[1];
  return (
    (ABOUT[ask.kind]?.has(bare, tongues) ?? false) ||
    list?.has(word) === true ||
    (ask.wants ?? []).some((w) => WANT_WORDS[w].has(bare)) ||
    [...named, ...(ask.things ?? [])].some((t) => THINGS[t].names.has(bare, tongues))
  );
}

/** The numbers of the hour that was read, as they stand in the sentence: "6pm", "18h30", "18" "30". */
function tellsTheTime(t: Token, asks: readonly Ask[], { text }: Tokens): boolean {
  const m = /^(\d{1,2})(?:h|hs|am|pm|uhr|uur)?(\d{2})?$/u.exec(latinDigits(t.word));
  if (!m) return false;
  // "we land at 21:15 and should be there at 22:30": both hours were read
  if (LANDING.in(text)) return true;
  return asks.some((a) => {
    const [h = 0, min = 0] = (a.time ?? "").split(":").map(Number);
    const n = Number(m[1]);
    return a.time !== undefined && (n === h || n === h % 12 || n === min || (n === 12 && h === 0));
  });
}

/** Dates and head counts: numbers that say when and how many, never what. */
function counts(list: readonly Token[], i: number, tongues: readonly Tongue[]): boolean {
  const word = (j: number): string => list[j]?.bare ?? "";
  const digits = /^\d{1,4}(?:st|nd|rd|th|er|e|de|ste)?$/u.test(word(i));
  if (!digits && !NUMBERS.has(word(i), tongues))
    return COUNTED.has(word(i), tongues) && i > 0 && isNumber(word(i - 1), tongues);
  if (COUNTED.has(word(i + 1), tongues)) return true;
  if (!digits) return false;
  // "12 January", "January 12", "from the 12th to the 15th of January"
  for (let j = i + 1; j < Math.min(list.length, i + 6); j++) {
    if (DAYS.has(word(j), tongues)) return true;
    if (!/^(?:\d.*|to|the|of|and|au|du|de|et|al|a|y|ao|e|bis|zum|und|tot|en|الى|و)$/u.test(word(j)))
      break;
  }
  return (
    DAYS.has(word(i - 1), tongues) ||
    /^(?:the|le|el|dia|den|am|il|dal|al|du|au|op|يوم)$/u.test(word(i - 1))
  );
}
const isNumber = (w: string, tongues: readonly Tongue[]): boolean =>
  /^\d/u.test(w) || NUMBERS.has(w, tongues);

/** "12/07", "12.07.2027". */
const DATE = /\d{1,4}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}\.\d{1,2}\.(?:\d{2,4})?/gu;
function dates(typed: string, said: Tokens, known: Set<number>): void {
  const numbers = new Set((typed.match(DATE) ?? []).flatMap((d) => d.match(/\d+/gu) ?? []));
  for (const [i, t] of said.list.entries()) if (numbers.has(t.word)) known.add(i);
}

/** After a hello, one unknown word is a name, however it is written: "hi ana, is there parking?" */
function nameAfter(said: Tokens, known: Set<number>, tongues: readonly Tongue[]): void {
  const i = said.list.findIndex((_, n) => !known.has(n));
  const t = said.list[i];
  if (!t || i > 3 || /\d/u.test(t.word)) return;
  if (ORDINARY.has(t.bare, tongues) || means(t.bare, tongues)) return;
  known.add(i);
  const next = said.list[i + 1];
  if (next && !known.has(i + 1) && typedAsName(next) && !means(next.bare, tongues))
    if (!ORDINARY.has(next.bare, tongues)) known.add(i + 1);
}
