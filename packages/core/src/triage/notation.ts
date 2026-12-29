import { normaliseQuestion } from "../replies/intents.js";

/**
 * How the word lists of this folder are written. A bar stands between two phrases, and a list has
 * one line per language, which keeps it easy to read and to extend. `*` ends a word stem or stands
 * for up to four words; `(a|b)` is either of the two, `(a|b)?` either or nothing, and `!(a|b)` says
 * that neither may follow.
 *
 * Matched against a text as `normaliseQuestion` leaves it, and normalised the same way, so an
 * accent may stand or not; what a hyphen joins is two words ("check in").
 */

/**
 * A text normalised with a space on each side, which the lists rely on. An apostrophe splits, as it
 * does in the lists ("can't" is "can t"), and so does the plus sign.
 */
export const padded = (text: string): string => ` ${normaliseQuestion(text)} `;

/** The languages whose words we know: the eight a reply is written in (spec 09 §9.2a). */
export const TONGUES = ["en", "fr", "es", "pt", "it", "de", "nl", "ar"] as const;
export type Tongue = (typeof TONGUES)[number];

/**
 * Whose words count in a message: its language, and English, which guests mix in everywhere. All
 * of them where nobody can tell; English alone for a language we have no words for.
 */
export function tonguesOf(language: string | null): readonly Tongue[] {
  if (language === null) return TONGUES;
  const own = TONGUES.find((t) => t === language.slice(0, 2).toLowerCase());
  return own === undefined || own === "en" ? ["en"] : [own, "en"];
}

/** Cut at the bars that stand between phrases, not at those inside brackets. */
function phrasesOf(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i <= line.length; i++) {
    const c = line[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === undefined || (c === "|" && depth === 0)) {
      const phrase = line.slice(from, i).trim();
      if (phrase !== "") out.push(phrase);
      from = i + 1;
    }
  }
  return out;
}

/** One line per language. */
export const list = (...lines: string[]): readonly string[] => lines;

/**
 * Every way to ask with everything asked for: "what time" with "check in" finds "what time can we
 * check in". One phrase with two brackets, so the words between are walked once and not per pair.
 */
export const asks = (questions: string, things: string): string => `(${questions}) * (${things})`;

function sourceOf(phrase: string, spelt: (word: string) => string): string {
  let out = "";
  for (const part of phrase.match(/!?\((?:[^()]|\([^()]*\))*\)\??|[^\s()]+/gu) ?? []) {
    if (part.startsWith("(") || part.startsWith("!(")) {
      const maybe = part.endsWith("?");
      const inner = part.slice(part.indexOf("(") + 1, maybe ? -2 : -1);
      const either = phrasesOf(inner).map((p) => sourceOf(p, spelt));
      out += `(${part.startsWith("!") ? "?!" : "?:"}${either.join("|")})${maybe ? "?" : ""}`;
    } else if (part === "*") out += "(?:\\S+ ){0,4}?";
    // the star goes with the other signs
    else out += `${spelt(part)}${part.endsWith("*") ? "\\S* " : " "}`;
  }
  return out;
}

/** More of one phrase than this in a message is a loop. */
const MANY = 24;

/**
 * A list as one expression over ` text with spaces around it `. Put together when the first message
 * is read: these files are loaded with every page, and one without a message pays nothing.
 */
export class Phrases {
  readonly #lines: readonly string[];
  readonly #spelt: (word: string) => string;
  #one: RegExp | undefined;
  #each: RegExp | undefined;
  #words: Words | undefined;

  constructor(lines: readonly string[], spelt: (word: string) => string) {
    this.#lines = lines;
    this.#spelt = spelt;
  }

  #source(): string {
    const phrases = this.#lines.flatMap(phrasesOf);
    return `(?<= )(?:${phrases.map((p) => sourceOf(p, this.#spelt)).join("|")})`;
  }

  /** Whether one of them stands in the text. */
  in(text: string): boolean {
    return (this.#one ??= new RegExp(this.#source(), "u")).test(text);
  }

  /** Every place where one stands. */
  each(text: string): Iterable<RegExpExecArray> {
    return text.matchAll((this.#each ??= new RegExp(this.#source(), "gu")));
  }

  /** The text without them, taken out one after the other: what is left may be one again. */
  out(text: string): string {
    let left = text;
    for (let i = 0; i < MANY && this.in(left); i++) left = left.replace(this.#one!, "");
    return left;
  }

  /** Whether a word is one that these phrases are made of. */
  has(word: string): boolean {
    this.#words ??= new Words(...this.#lines.map((l) => l.replace(/!\([^()]*\)/gu, " ")));
    return this.#words.has(word);
  }
}

export const compile = (lines: readonly string[], spelt = normaliseQuestion): Phrases =>
  new Phrases(lines, spelt);

/** Arabic words that really begin with a waw, so it is not "and". */
const REAL_WAW = /^و(?:صل|صو|قت|قف|اي|يف|احد|حد|سط|سا|جب|جد|ضع|اضح|ثا|رق|دا|لد|ال|ين|زار|سخ|ضي)/u;

/**
 * One word as the lists of words see it. Arabic writes "and", "the" and "for the" onto the word
 * itself: taken off, one entry finds them all.
 */
export function bareWord(word: string): string {
  const w = normaliseQuestion(word);
  if (!/^[\u0621-\u064a]+$/u.test(w)) return w;
  const alone = /^و.{3,}$/u.test(w) && !REAL_WAW.test(w) ? w.slice(1) : w;
  return /^(?:وال|فال|بال|كال|لل|ال)(.{3,})$/u.exec(alone)?.[1] ?? alone;
}

/** A whole text as `bareWord` sees each word of it, with the space on each side the lists rely on. */
export const bareText = (text: string): string =>
  ` ${normaliseQuestion(text).split(" ").map(bareWord).join(" ")} `;

/** Single words, whatever stands between them; a star ends a stem here too. */
export class Words {
  readonly #whole = new Set<string>();
  readonly #stems: string[] = [];

  constructor(...lists: readonly string[]) {
    for (const l of lists)
      for (const [, word, star] of l.matchAll(/([\p{L}\p{M}\p{N}]+)(\*?)/gu)) {
        const w = bareWord(word!);
        if (star) this.#stems.push(w);
        else this.#whole.add(w);
      }
  }

  has(word: string): boolean {
    return (
      this.#whole.has(word) ||
      // an ending, not another word: "towels" for `towel*`, but not all that begins with "to"
      this.#stems.some(
        (s) => word.startsWith(s) && word.length <= s.length + (s.length < 5 ? 4 : 8),
      )
    );
  }
}

type PerTongue = Readonly<Record<Tongue, string>>;

/** Words by language, put together the first time a message is read: a page without one pays nothing. */
export class TongueWords {
  readonly #lists: PerTongue;
  readonly #made: Partial<Record<Tongue, Words>> = {};

  constructor(lists: PerTongue) {
    this.#lists = lists;
  }

  has(word: string, tongues: readonly Tongue[]): boolean {
    return tongues.some((t) => (this.#made[t] ??= new Words(this.#lists[t])).has(word));
  }
}

/**
 * Phrases by language, for names that mean something else in the next one: a French "four" bakes.
 * Matched against `bareText`.
 */
export class TonguePhrases {
  readonly #lists: PerTongue;
  readonly #made: Partial<Record<Tongue, Phrases>> = {};

  constructor(lists: PerTongue) {
    this.#lists = lists;
  }

  #of(tongues: readonly Tongue[]): Phrases[] {
    return tongues
      .filter((t) => this.#lists[t] !== "")
      .map((t) => (this.#made[t] ??= compile(list(this.#lists[t]), bareWord)));
  }

  /** Whether one of them stands in the text. */
  in(text: string, tongues: readonly Tongue[]): boolean {
    return this.#of(tongues).some((l) => l.in(text));
  }

  /** The text without them. */
  out(text: string, tongues: readonly Tongue[]): string {
    return this.#of(tongues).reduce((left, l) => l.out(left), text);
  }

  has(word: string, tongues: readonly Tongue[]): boolean {
    return this.#of(tongues).some((l) => l.has(word));
  }
}
