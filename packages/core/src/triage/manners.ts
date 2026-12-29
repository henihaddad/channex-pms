import type { Tongue } from "./notation.js";
import { padded } from "./notation.js";
import {
  ASKING,
  CLOSING,
  COURTESY,
  IDLE_QUESTION,
  KEYS_LEFT,
  LACKING,
  PRESSING,
  PROBLEMS,
  REQUESTS,
  UPSET,
} from "./phrases.js";
import { namesAThing } from "./things.js";
import { cover, tokensOf, typedAsName, type Token } from "./tokens.js";
import {
  ABOUT,
  AGREEING,
  BESIDE,
  BETWEEN_NAMES,
  DAYS,
  GREETING,
  HAPPY,
  ORDINARY,
  PLEASANTRIES,
  PRAISE,
  ROOMS,
  SIGNING,
  TALK,
  THE_PLACE,
  TURNING,
  UNHAPPY,
  WISH,
} from "./words.js";

/**
 * Whether a sentence is nothing but manners: thanks, hello, praise, goodbye. Such a message needs
 * no answer, so the rule is strict: a word nobody knows is something somebody has to read.
 */

/** Whose words count, and what stood before. */
export interface Around {
  tongues: readonly Tongue[];
  /** Our last message asked something: "yes" answers it, and somebody has to act on that. */
  asked?: boolean;
}

const PICTURE = /\p{Extended_Pictographic}|\u2764/gu;
export const facesIn = (text: string): string[] =>
  (text.match(PICTURE) ?? []).map((c) => c.replace(/\uFE0F/gu, ""));

/** Whether a word says something in one of these languages. */
export const saysSomething = (word: string, tongues: readonly Tongue[]): boolean =>
  namesAThing(word, tongues) ||
  [TURNING, WISH, THE_PLACE, ROOMS, BESIDE, DAYS, ...Object.values(ABOUT)].some((l) =>
    l.has(word, tongues),
  );

/** A word that says something, in whatever language, cannot be somebody's name. */
export const means = (word: string, tongues: readonly Tongue[]): boolean =>
  saysSomething(word, tongues) ||
  [UPSET, ...PROBLEMS.map(([, l]) => l), ...REQUESTS.map(([, l]) => l)].some((l) => l.has(word));

/** The first list that knows a word decides: "no" is "in the" to a Portuguese guest. */
export function turns(word: string, tongues: readonly Tongue[]): boolean {
  // nobody can tell the language: a word that turns the sentence in any of them does
  if (tongues.length > 2) return TURNING.has(word, tongues);
  for (const t of tongues) {
    if (ORDINARY.has(word, [t])) return false;
    if (TURNING.has(word, [t])) return true;
  }
  return false;
}

export function onlyManners(typed: string, { tongues, asked = false }: Around): boolean {
  if (/[?؟]/u.test(typed)) return false;
  const faces = facesIn(typed);
  if (faces.some((c) => UNHAPPY.has(c))) return false;
  const said = tokensOf(typed);
  if (said.list.length === 0) return faces.every((c) => HAPPY.has(c));

  const polite = new Set<number>();
  const hello = cover(said, GREETING, polite);
  const bye = cover(said, SIGNING, polite);
  if (asked && said.list.some((t, i) => !polite.has(i) && AGREEING.has(t.bare, tongues)))
    return false;
  const thanks = cover(said, COURTESY, polite);
  const done = cover(said, CLOSING, polite);
  const keys = cover(said, KEYS_LEFT, polite);
  cover(said, PLEASANTRIES, polite);

  const left = said.list.filter((_, i) => !polite.has(i) && !cameFrom(said.list, i, tongues));
  const manners = hello || bye || thanks || done || keys;
  if (left.length === 0) return manners || !(PRESSING.in(said.text) || ASKING.in(said.text));
  const rest = padded(left.map((t) => t.word).join(" "));
  if (ASKING.in(rest) || LACKING.in(rest)) return false;
  const praise = said.list.some((t) => PRAISE.has(t.bare, tongues));
  if (!manners && !praise) return false;

  // "Thank you Ana", but not "thanks for nothing"
  const names = left.filter((t) => isName(t, tongues));
  if (names.length > 3 || (names.length > 0 && !(hello || bye || thanks))) return false;
  let unknown = 0;
  for (const t of left) {
    if (names.includes(t)) continue;
    if (/\d/u.test(t.word) || turns(t.bare, tongues) || WISH.has(t.bare, tongues)) return false;
    if ([ORDINARY, TALK, PRAISE, DAYS].some((l) => l.has(t.bare, tongues))) continue;
    if (BETWEEN_NAMES.has(t.word)) continue;
    // "the pool was amazing": what is praised may be anything
    if (praise && saysWhat(t.bare, tongues)) continue;
    unknown++;
  }
  // "we left the keys under the mat": where they lie is told, not asked
  return unknown <= (keys ? 2 : 0);
}

const saysWhat = (word: string, tongues: readonly Tongue[]): boolean =>
  THE_PLACE.has(word, tongues) ||
  ROOMS.has(word, tongues) ||
  namesAThing(word, tongues) ||
  Object.values(ABOUT).some((l) => l.has(word, tongues));

/** "We are from Berlin": where somebody is from is never a question about the place. */
export const cameFrom = (list: readonly Token[], i: number, tongues: readonly Tongue[]): boolean =>
  /^(?:from|de|desde|da|do|di|aus|uit|van|von|من)$/u.test(list[i - 1]?.word ?? "") &&
  typedAsName(list[i]!) &&
  !means(list[i]!.bare, tongues);

/**
 * Whether one of our own messages asks the guest something: "yes" after it is an answer somebody
 * has to act on. "Is everything all right?" is not such a question.
 */
export const asksSomething = (ours: string): boolean =>
  ours.split(/(?<=[.!?؟…])\s+|\n+/u).some((s) => /[?؟]/u.test(s) && !IDLE_QUESTION.in(padded(s)));

/** An unknown word written the way one writes a name. */
export const isName = (t: Token, tongues: readonly Tongue[]): boolean =>
  typedAsName(t) &&
  ![ORDINARY, TALK, PRAISE].some((l) => l.has(t.bare, tongues)) &&
  !means(t.bare, tongues);
