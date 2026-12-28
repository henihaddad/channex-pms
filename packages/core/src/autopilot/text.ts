import { normaliseQuestion } from "../replies/intents.js";
import type { AutopilotLanguage } from "./types.js";

/**
 * A guest message cut into the pieces that each say one thing, and the language it is in.
 * Words, not a model: the same message always reads the same way, and the console can show
 * the exact sentence, and the exact word, that stopped an answer.
 */
export interface Clause {
  /** As the guest typed it. */
  text: string;
  /** Lower case, no accents, one space between words: what the patterns match. */
  words: string;
  question: boolean;
  /** The same words as they were typed: a name has a capital letter. */
  typed: readonly string[];
  /** The last line of the message, with nothing after it: where a name is a signature. */
  lastLine: boolean;
}

interface Token {
  word: string;
  start: number;
  end: number;
}

/** Arabic words that really begin with a waw, so it is not "and". */
const REAL_WAW = /^و(?:صل|قت|قف|اي|يف|احد|حد|سط|سا|جب|جد|ضع|اضح|ثا|رق|دا|لد|ال|ين|زار|سخ|ضي)/u;

/** Arabic glues "and", "the", "with the" to the word: taken off so one pattern matches them all. */
function stemArabic(word: string): string {
  if (!/^[\u0621-\u064a]+$/u.test(word)) return word;
  const bare = /^و.{3,}$/u.test(word) && !REAL_WAW.test(word) ? word.slice(1) : word;
  const glued = /^(?:وال|فال|بال|كال|لل|ال)(.{3,})$/u.exec(bare);
  return glued ? glued[1]! : bare;
}

/** One word as the patterns and the lists see it. */
export const stem = (word: string): string => stemArabic(normaliseQuestion(word));

/** Stands for a written date, which says when and never what. */
export const DATE_WORD = "@date";

/**
 * Words, with dates and clock times kept in one piece: "12/07" is a day and "15.30" a time,
 * while "10.07" could be either, and is taken for a day so that it is never read as an hour.
 */
const TOKEN =
  /(\d{1,4}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}\.\d{1,2}\.(?:\d{2,4})?|\d{1,2}\.(?:0[1-9]|1[0-2])(?!\d))|(\d{1,2})[:.hH](\d{2})(?!\d)|[\p{L}\p{N}\p{M}]+/gu;

function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const word = m[1] ? DATE_WORD : m[2] ? `${m[2]}:${m[3]}` : stem(m[0]);
    if (word) out.push({ word, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** The normalised words of a text, as patterns see them. */
export const wordsOf = (text: string): string =>
  tokens(text)
    .map((t) => t.word)
    .join(" ");

const listOf = (text: string): Set<string> => new Set(text.split(/\s+/u).filter(Boolean).map(stem));

/** A word that opens a question or a request, so "…, where can we park" starts a new piece. */
const OPENERS = listOf(
  `is are can could do does did will would may where what whats when how which who why should shall
   est peut peux pouvons pouvez pourrions pourriez pourrait avez ou quel quelle quels quelles quand comment combien pourquoi faut existe
   hay puedo podemos puede pueden podria podriamos podrian podrias tiene tienen teneis donde cual cuales cuando como cuanto cuanta
   ha tem posso pode podem poderia poderiamos onde qual quais quando quanto quanta
   هل اين متى كيف كم ما ماذا لماذا وين`,
);
/** Joins two things in one sentence; only cut before an opener, so "bed and breakfast" stays whole. */
const JOINERS = listOf("and also but plus et aussi mais y tambien pero e tambem mas و ولكن");

/** How a question or a request starts when there is no question mark. */
const ASKING =
  /(?:^(?:(?:and|also|but|et|aussi|y|e|please|hi|hello|hey|bonjour|bonsoir|hola|ola|oi|مرحبا|اهلا) )*(?:is|are|can|could|do|does|did|will|would|may|where|what|whats|when|how|which|who|why|est ce|y a t il|a t il|peut|peux|pouvons|pouvez|pourrions|pourriez|avez vous|ou se|ou est|ou sont|ou peut|ou puis|ou pouvons|quel|quelle|quels|quelles|quand|comment|combien|hay|puedo|podemos|puede|podria|podrias|podriamos|tiene|tienen|donde|que|cual|cuando|como|cuanto|ha|tem|posso|pode|poderia|onde|qual|quando|quanto|هل|اين|وين|متي|كيف|كم|ما|ماذا)(?= |$))|(?:^| )(?:wondering|(?:want|wanted|like|need) to (?:ask|know|check)|(?:let|tell) (?:me|us)|(?:have|got) (?:a|one|another|some) (?:quick |small )?questions?|(?:know|sure|understand|see|find) (?:how|where|what|when|if|whether|which)|(?:sais|savons|sait) (?:pas )?(?:comment|ou|quand|quel|quelle|si)|(?:se|sabemos|sei) (?:como|donde|onde|cuando|quando|que|cual|qual|si)|(?:اعرف|نعرف) (?:كيف|اين|متي|ما)|(?:send|give|remind|share) (?:me|us)|(?:je|nous) (?:voulais|voulions|voudrais|voudrions|aimerais|aimerions|souhaite|souhaitons) savoir|besoin (?:de|du|d)|(?:quisiera|queria|quiero|queremos|queriamos|gostaria de|gostava de) saber|necesito|necesitamos|preciso|precisamos|need the|need your|please|svp|stp|s il vous plait|por favor|فضلك|سمحت|نحتاج|احتاج|نريد|اريد)(?= |$)/u;

/** Whether a sentence asks for something, question mark or not. */
export const asks = (words: string): boolean => ASKING.test(words);

/** What the guest wrote, one thing at a time. */
export function clausesOf(message: string): Clause[] {
  const list = tokens(message);
  const out: Clause[] = [];
  let from = 0;
  let ownLine = false;
  const push = (to: number, asked: boolean, gap: string) => {
    if (to <= from) return;
    const slice = list.slice(from, to);
    from = to;
    const words = slice.map((t) => t.word).join(" ");
    out.push({
      text: message.slice(slice[0]!.start, slice.at(-1)!.end).trim() + (asked ? "?" : ""),
      words,
      question: asked || ASKING.test(words),
      typed: slice.map((t) => message.slice(t.start, t.end)),
      lastLine: ownLine && to === list.length && !/[.!?؟…]/u.test(gap),
    });
    ownLine = /\n/u.test(gap);
  };
  for (let i = 0; i < list.length; i++) {
    const here = list[i]!;
    const next = list[i + 1];
    const gap = message.slice(here.end, next?.start ?? message.length);
    // "a.m." and "4,5" are one thing
    const inside =
      (gap === "." || gap === ",") &&
      next &&
      ((/\d$/u.test(here.word) && /^\d/u.test(next.word)) ||
        (/^[ap]$/u.test(here.word) && next.word === "m"));
    if (!next || (!inside && /[.!?؟…\n]/u.test(gap))) {
      push(i + 1, /[?؟]/u.test(gap), gap);
      continue;
    }
    // mid-sentence: cut where a second question begins
    if (inside || i === from) continue;
    const comma = /[,;:،؛–—(]| - /u.test(gap);
    const joined = JOINERS.has(next.word) && OPENERS.has(list[i + 2]?.word ?? "");
    if ((comma && OPENERS.has(next.word)) || joined) push(i + 1, false, "");
  }
  // "Where can we park, and is it free?": the question mark belongs to both halves
  for (let i = out.length - 2; i >= 0; i--) {
    if (out[i + 1]!.question && ASKING.test(out[i]!.words)) out[i]!.question = true;
  }
  return out;
}

/**
 * A pattern over normalised words. `park*` is any word starting with "park", ` ~ ` is up to
 * five words in between, `(a|b)` either one. Whole words only, so "eat" is not in "great".
 * Written naturally: accents and the Arabic article are taken off here as they are from the
 * message.
 */
export function patternOf(source: string): RegExp {
  const body = source
    .trim()
    .replace(/[\p{L}\p{N}\p{M}]+/gu, stem)
    .replace(/\*/g, "\\S*")
    .replace(/ ~ /g, "(?: \\S+){0,5} ");
  return new RegExp(`(?:^| )(?:${body})(?= |$)`, "u");
}

/** Patterns separated by commas, as the lexicon writes them. */
export const patternsOf = (list: string): RegExp[] =>
  list
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map(patternOf);

/** The words a list of patterns is made of: what a sentence about that topic may contain. */
export class Vocabulary {
  readonly #words = new Set<string>();
  readonly #starts: string[] = [];

  constructor(...lists: readonly string[]) {
    for (const list of lists) {
      for (const m of list.matchAll(/([\p{L}\p{N}\p{M}]+)(\*?)/gu)) {
        const word = stem(m[1]!);
        if (m[2]) this.#starts.push(word);
        else this.#words.add(word);
      }
    }
  }

  has(word: string): boolean {
    return (
      this.#words.has(word) ||
      // an ending, not another word: "keys" and "keypad" for `key*`, but not anything with "key"
      this.#starts.some(
        (s) => word.startsWith(s) && word.length <= s.length + (s.length < 5 ? 4 : 8),
      )
    );
  }
}

export type ByLanguage = Readonly<Record<AutopilotLanguage, string>>;

/**
 * One list per language, compiled the first time it is needed: a page that never reads a
 * message does not pay for the word lists. Guests mix English in, so English always counts.
 */
export class Lexeme {
  readonly #lists: ByLanguage;
  readonly #also: Partial<ByLanguage>;
  readonly #patterns: Partial<Record<AutopilotLanguage, readonly RegExp[]>> = {};
  readonly #vocabulary: Partial<Record<AutopilotLanguage, Vocabulary>> = {};

  constructor(patterns: ByLanguage, also: Partial<ByLanguage> = {}) {
    this.#lists = patterns;
    this.#also = also;
  }

  #of(l: AutopilotLanguage): readonly RegExp[] {
    return (this.#patterns[l] ??= patternsOf(this.#lists[l]));
  }

  matches(words: string, languages: readonly AutopilotLanguage[]): boolean {
    return languages.some((l) => this.#of(l).some((p) => p.test(words)));
  }

  /** The whole sentence is one of the patterns, not just part of it. */
  whole(words: string, languages: readonly AutopilotLanguage[]): boolean {
    return languages.some((l) => this.#of(l).some((p) => words.replace(p, "").trim() === ""));
  }

  knows(word: string, languages: readonly AutopilotLanguage[]): boolean {
    return languages.some((l) =>
      (this.#vocabulary[l] ??= new Vocabulary(this.#lists[l], this.#also[l] ?? "")).has(word),
    );
  }

  /** The words with every match taken out: pleasantries, before the sentence is judged. */
  strip(words: string, languages: readonly AutopilotLanguage[]): string {
    let out = words;
    for (const l of languages) {
      for (const p of this.#of(l)) {
        for (let next = out.replace(p, ""); next !== out; next = out.replace(p, "")) out = next;
      }
    }
    return out.trim();
  }
}
