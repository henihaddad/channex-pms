import {
  answerAsks,
  composeAnswers,
  doubts,
  givenName,
  settles,
  whyNotAlone,
  type AnswerCard,
  type AnswerOption,
  type Doubt,
  type HouseAnswers,
  type PropertyGuide,
  type Reason,
  type StayFacts,
  type Triage,
  type WayInFact,
} from "@pms/core";
import { replyGlue, replyLanguage, sayToGuest, type ReplyLanguage } from "./reply-phrases.js";

/**
 * The answer to what a guest wrote, made of what was read in it and of the facts (spec 09 §9.2a,
 * §9.2b). Nothing here asks a database, so the letters in `letters.fixtures.ts` get exactly the
 * answer a guest gets, and whoever changes a rule or a word list sees which of them change.
 */

/** What the house knows, as far as this guest may hear it. */
export interface HouseFacts {
  stay: StayFacts | null;
  guide: PropertyGuide | null;
  /** Whether the held-back parts of the guide may be told by now (GUIDE-2). */
  guideOpen: boolean;
  wayIn: WayInFact | null;
  /** What the host says beside the codes is in another language than the answer. */
  foreignNote: boolean;
  address: string | null;
  house: HouseAnswers;
  /** What the listing says the place has. */
  amenities: readonly string[];
  /** The place's name and its town's: a guest may write them and still be understood. */
  names: readonly string[];
}

/** Who wrote, and in which language they are answered. */
export interface Writer {
  name: string;
  /** What they wrote in, or wrote in before; null while no message said it. */
  wrote: string | null;
  /** The answer's. */
  language: ReplyLanguage;
  /** Theirs, when there are no sentences for it and `language` is another one. */
  unwritten: string | null;
  currency: string;
  /** Our last message asked them something. */
  asked: boolean;
}

export interface AnswerChoice extends AnswerOption {
  /** The paragraph the guest would read, in `ThreadAnswers.language`. */
  text: string;
  /** The same in the language of whoever reads the inbox, when that is another one we write. */
  meaning?: string;
}

export interface WrittenAnswer {
  greeting: string;
  closing: string;
  /** The guide that was quoted is in another language than the reply. */
  guideLocale: string | null;
  cards: Array<Omit<AnswerCard, "options"> & { options: AnswerChoice[] }>;
  /** The reply made of the recommended answers; empty when a person has to decide first. */
  draft: string;
  /** What keeps it from going out without a person, the heaviest first. */
  reasons: Reason[];
  /** What stands in the message that nobody is sure of, in the guest's own words. */
  unsure: Doubt[];
  /** No reason at all: everything asked has an answer nobody needs to decide. */
  alone: boolean;
}

/** In which language a guest is answered: the one they write in, or else the booking's. */
export function answeredIn(
  wrote: string | null,
  ofTheGuest: string | null,
): Pick<Writer, "wrote" | "language" | "unwritten"> {
  const theirs = wrote ?? ofTheGuest;
  const language = replyLanguage(wrote, ofTheGuest);
  return {
    wrote,
    language,
    unwritten: theirs && theirs.slice(0, 2).toLowerCase() !== language ? theirs : null,
  };
}

export function writeAnswers(
  said: readonly string[],
  read: Triage,
  who: Writer,
  facts: HouseFacts,
  /** The language of the person reading along, so they know what they are about to send. */
  reader: string | null = null,
): WrittenAnswer {
  const { language, currency } = who;
  const glue = replyGlue(language, givenName(who.name));
  const own = replyLanguage(reader, language);
  const { guide } = facts;
  const foreignGuide = guide !== null && guide.locale.slice(0, 2) !== language;
  const say = (o: AnswerOption, to: ReplyLanguage): string =>
    [
      // the guide's own words, introduced by a sentence of ours when there is one
      ...(o.phrase ? [sayToGuest(o.phrase, o.params ?? {}, { language: to, currency })] : []),
      ...(o.text ? [o.text] : []),
    ].join("\n\n");
  const cards = answerAsks({
    asks: read.asks,
    stay: facts.stay,
    guide,
    foreignGuide,
    amenities: facts.amenities,
    accessOpen: facts.guideOpen,
    wayIn: facts.wayIn,
    address: facts.address,
    house: facts.house,
    phrases: glue,
  }).map((c) => ({
    ...c,
    options: c.options.map((o) => ({
      ...o,
      text: say(o, language),
      ...(own !== language && o.phrase ? { meaning: say(o, own) } : {}),
    })),
  }));
  const told = cards.flatMap((c) =>
    c.options
      .filter((o) => o.recommended)
      .map((o) => ({
        ask: c.ask,
        text: o.text,
        quotes: o.quotes ?? [],
        ...(o.remember ? { settled: true } : {}),
      })),
  );
  const quotes = (from: "guide" | "way_in"): boolean => told.some((o) => o.quotes.includes(from));
  const unsure =
    read.mood === "upset"
      ? []
      : doubts(said, told, {
          language: who.wrote ?? language,
          names: [who.name, ...facts.names],
          asked: who.asked,
          waits: cards.filter((c) => !settles(c)).map((c) => c.ask.kind),
        });
  const reasons = whyNotAlone(cards, read, {
    unsure: unsure.length > 0,
    unwritten: who.unwritten !== null,
    foreign: (foreignGuide && quotes("guide")) || (facts.foreignNote && quotes("way_in")),
  });
  const draft = composeAnswers(
    told.map((o) => o.text),
    glue,
    { problem: cards.some((c) => c.ask.kind === "problem") },
  );
  const shown = cards.some((c) => c.options.some((o) => o.quotes?.includes("guide")));
  return {
    greeting: glue.greeting,
    closing: glue.closing,
    guideLocale: foreignGuide && shown ? guide.locale : null,
    cards,
    draft,
    reasons,
    unsure,
    alone: reasons.length === 0 && draft !== "",
  };
}
