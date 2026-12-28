import { normaliseQuestion } from "../replies/intents.js";
import { COMMON, GREETING, PERSON, SUBJECTS, THANKS, TOPICS } from "./lexicon.js";
import { stem } from "./text.js";
import { AUTOPILOT_LANGUAGES, AUTOPILOT_SUBJECTS, type AutopilotLanguage } from "./types.js";

const FUNCTION_WORDS: Record<string, string> = {
  en: "the is are and to we you your of for in it at on have has can could would there this that with what where when how do does please our my from be will i am any about if thanks thank hi hello password free get",
  fr: "le la les des est et nous vous votre notre pour dans sur avec je il elle une du au aux que qui quel quelle ce pas avez avons pouvons sommes serait merci bonjour bonsoir mon ma mes ou y passe",
  es: "el la los las es y nosotros usted su nuestro para en con yo una un del al que cual no tiene tenemos podemos somos seria gracias hola buenos buenas mi mis donde hay esta estamos por hasta",
  pt: "o os as e nos voce seu sua nosso nossa para em com eu uma um do da no na dos das ao que qual nao tem temos podemos somos seria obrigado obrigada ola oi bom boa meu minha onde ha esta estamos por ate",
  de: "der die das ist und wir sie ihr ihre unser fur mit ich ein eine einen zu von im auf nicht haben hat konnen gibt es wo wann wie danke hallo guten mein meine bitte uns",
  it: "il lo gli le noi voi vostro nostro per con io una un della al che quale non ha abbiamo possiamo siamo sarebbe grazie ciao buongiorno buonasera mio mia dove di sono da",
  nl: "de het en wij jullie uw ons onze voor met ik een van op niet hebben heeft kunnen er waar wanneer hoe dank bedankt goedendag mijn naar aan zijn",
};
const LANGUAGE_WORDS = Object.entries(FUNCTION_WORDS).map(
  ([language, list]) => [language, new Set(list.split(" "))] as const,
);
/** Letters only one of the languages uses: worth more than a function word. */
const LETTERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/[ñ¿¡]/iu, "es"],
  [/[ãõ]/iu, "pt"],
  [/ß|[äöü]/iu, "de"],
  [/[èùœ]|(?:^|\s)(?:qu|c|d|l|j|n|s)['’](?=\p{L})/iu, "fr"],
];

/** Whether a word is in any of our lists for a language: "aceitam" and "animais" are only Portuguese. */
const ours = (word: string, l: AutopilotLanguage): boolean =>
  COMMON.knows(word, [l]) ||
  GREETING.knows(word, [l]) ||
  THANKS.knows(word, [l]) ||
  TOPICS.some(([, x]) => x.knows(word, [l])) ||
  AUTOPILOT_SUBJECTS.some((s) => SUBJECTS[s].words.knows(word, [l])) ||
  PERSON.some(([, x]) => x.knows(word, [l]));

/**
 * The language of a message, or `null` when it is too short or too mixed to say ("Wifi?").
 * The channel's own idea of the guest's language breaks a tie, and no more than that: a
 * French account often writes in English. "other" is a script none of our guides use.
 */
export function languageOf(text: string, hint: string | null = null): string | null {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return null;
  const share = (re: RegExp) => (text.match(re)?.length ?? 0) / letters;
  if (share(/\p{Script=Arabic}/gu) > 0.4) return "ar";
  if (share(/\p{Script=Latin}/gu) < 0.5) return "other";
  const list = normaliseQuestion(text).split(" ").filter(Boolean);
  // a word that only one of the languages has says more than one they share
  const known = list.map((w) => AUTOPILOT_LANGUAGES.filter((l) => ours(stem(w), l)));
  const scores = LANGUAGE_WORDS.map(([language, set]) => ({
    language,
    score:
      list.filter((w) => set.has(w)).length +
      known
        .filter((ls) => ls.some((l) => l === language))
        .reduce((n, ls) => n + (ls.length === 1 ? 1 : 0.5), 0) +
      LETTERS.filter(([re, l]) => l === language && re.test(text)).length * 2 +
      (language === hint ? 1 : 0),
  })).sort((a, b) => b.score - a.score);
  const [first, second] = scores;
  return first!.score >= 1.5 && first!.score > second!.score ? first!.language : null;
}
