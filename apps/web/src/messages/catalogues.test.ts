import { describe, expect, it } from "vitest";
import ar from "./ar.json";
import en from "./en.json";
import fr from "./fr.json";

/**
 * The interface languages (spec 13 §13.8). A text that is missing in one of them would quietly be
 * English there, and one that cannot be put together is an error on the page that shows it.
 */
interface Texts {
  [key: string]: string | Texts;
}
const texts = (o: Texts, at = ""): [string, string][] =>
  Object.entries(o).flatMap(([k, v]): [string, string][] =>
    typeof v === "string" ? [[at + k, v]] : texts(v, `${at}${k}.`),
  );
const LANGUAGES = {
  en: new Map(texts(en)),
  fr: new Map(texts(fr)),
  ar: new Map(texts(ar)),
};

/** What a message asks for, and which forms its plurals have. Throws when it cannot be read. */
function read(message: string): { values: Set<string>; plurals: string[][] } {
  const values = new Set<string>();
  const plurals: string[][] = [];
  let at = 0;
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const found = pattern.exec(message.slice(at));
    if (found) at += found[0].length;
    return found;
  };
  const words = (inside: boolean): void => {
    while (at < message.length) {
      // an apostrophe before a brace quotes it, and two are one
      if (take(/^''/) ?? take(/^'[{}#][^']*'/)) continue;
      if (message[at] === "{") value();
      else if (message[at] === "}") {
        if (!inside) throw new Error(`a brace too many: ${message}`);
        return;
      } else at++;
    }
    if (inside) throw new Error(`a brace is never closed: ${message}`);
  };
  const value = (): void => {
    const [, name, kind] = take(/^\{\s*(\w+)\s*(?:,\s*(\w+)\s*,?)?/) ?? [];
    if (!name) throw new Error(`a value without a name: ${message}`);
    values.add(name);
    if (!kind || !["plural", "select", "selectordinal"].includes(kind)) {
      if (!take(/^[^{}]*\}/)) throw new Error(`a value is never closed: ${message}`);
      return;
    }
    const forms: string[] = [];
    for (let form = take(FORM); form; form = take(FORM)) {
      forms.push(form[1]!);
      words(true);
      at++;
    }
    if (!take(/^\s*\}/) || !forms.includes("other")) throw new Error(`no other form: ${message}`);
    if (kind !== "select") plurals.push(forms);
  };
  words(false);
  return { values, plurals };
}
const FORM = /^\s*(=\d+|\w+)\s*\{/;

describe("the texts of the interface", () => {
  it.each(["fr", "ar"] as const)("are all there in %s, and none is left over", (language) => {
    const [here, there] = [LANGUAGES.en, LANGUAGES[language]];
    expect([...here.keys()].filter((k) => !there.has(k))).toEqual([]);
    expect([...there.keys()].filter((k) => !here.has(k))).toEqual([]);
  });

  it("can be put together, and ask for nothing the English ones do not", () => {
    const wrong: string[] = [];
    for (const [key, text] of LANGUAGES.en) {
      const { values } = read(text);
      for (const language of ["fr", "ar"] as const)
        for (const name of read(LANGUAGES[language].get(key)!).values)
          if (!values.has(name)) wrong.push(`${language} ${key} {${name}}`);
    }
    expect(wrong).toEqual([]);
  });

  it("have a word of its own for two of something in Arabic", () => {
    // a sum of two numbers, and points that come with a sign or a decimal
    const without = ["opportunities.done.sold", "reports.numbers.points"];
    const wrong = [...LANGUAGES.ar].filter(
      ([key, text]) =>
        !without.includes(key) && read(text).plurals.some((forms) => !forms.includes("two")),
    );
    expect(wrong.map(([key]) => key)).toEqual([]);
  });

  it("never begin a line in French with a sign that belongs to the word before", () => {
    const loose = / (?:[;?!»%]|:(?!:))|« /;
    expect([...LANGUAGES.fr].filter(([, t]) => loose.test(t)).map(([k]) => k)).toEqual([]);
  });
});
