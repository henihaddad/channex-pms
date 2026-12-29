import { normaliseQuestion } from "../replies/intents.js";
import { bareWord, type Phrases } from "./notation.js";

/** One word of a sentence: as the guest typed it, as the phrase lists see it and as the word lists do. */
export interface Token {
  typed: string;
  word: string;
  bare: string;
}

/** A sentence word by word, and the text the phrase lists are matched against (`padded`). */
export interface Tokens {
  list: readonly Token[];
  text: string;
  /** Where each word begins in `text`. */
  at: readonly number[];
}

export function tokensOf(typed: string): Tokens {
  const list = [...typed.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].flatMap(([run]) =>
    normaliseQuestion(run)
      .split(" ")
      .filter((w) => w !== "")
      .map((word) => ({ typed: run, word, bare: bareWord(word) })),
  );
  const at: number[] = [];
  let text = " ";
  for (const t of list) {
    at.push(text.length);
    text += `${t.word} `;
  }
  return { list, text, at };
}

/** Marks every word that stands in a phrase of the list; true when there was one. */
export function cover({ text, at }: Tokens, phrases: Phrases, marks: Set<number>): boolean {
  let found = false;
  for (const m of phrases.each(text)) {
    found = true;
    for (const [i, start] of at.entries())
      if (start >= m.index && start < m.index + m[0].length) marks.add(i);
  }
  return found;
}

/** "Anna" or "McKay", but not "ANNA": a word shouted is as likely a complaint as a name. */
const NAME = /^\p{Lu}\p{M}*(?:\p{L}\p{M}*)*\p{Ll}\p{M}*$/u;
export const typedAsName = (t: Token): boolean => NAME.test(t.typed);
