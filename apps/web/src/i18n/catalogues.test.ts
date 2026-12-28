import { describe, expect, it } from "vitest";
import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import fr from "../messages/fr.json";

/**
 * A text that is missing in French or Arabic is shown in English (`request.ts`), so nobody meets an
 * error: this is the only place that notices.
 */
type Catalogue = { [key: string]: string | Catalogue };

const texts = (c: Catalogue, at = ""): Array<[key: string, text: string]> =>
  Object.entries(c).flatMap(([k, v]) =>
    typeof v === "string" ? [[at + k, v] as [string, string]] : texts(v, `${at}${k}.`),
  );

/** Every `{value}` a text asks for, also inside its plurals, and every plural it counts with. */
function read(text: string): { values: string[]; plurals: string[][] } {
  const values = new Set<string>();
  const plurals: string[][] = [];
  const walk = (parts: MessageFormatElement[]): void => {
    for (const p of parts) {
      if (p.type !== TYPE.literal && p.type !== TYPE.pound && p.type !== TYPE.tag)
        values.add(p.value);
      if (p.type === TYPE.tag) walk(p.children);
      if (p.type === TYPE.plural && p.pluralType === "cardinal")
        plurals.push(Object.keys(p.options));
      if (p.type === TYPE.plural || p.type === TYPE.select)
        for (const o of Object.values(p.options)) walk(o.value);
    }
  };
  walk(parse(text));
  return { values: [...values].sort((a, b) => a.localeCompare(b)), plurals };
}

const english = new Map(texts(en as Catalogue));

describe.each([
  ["French", fr as Catalogue],
  ["Arabic", ar as Catalogue],
])("the texts in %s", (_, catalogue) => {
  const own = new Map(texts(catalogue));

  it("are those there are in English, none missing and none left over", () => {
    expect([...english.keys()].filter((k) => !own.has(k))).toEqual([]);
    expect([...own.keys()].filter((k) => !english.has(k))).toEqual([]);
  });

  it("can be read, and ask for the same values", () => {
    const other = [...own].filter(
      ([k, text]) => read(text).values.join() !== read(english.get(k) ?? "").values.join(),
    );
    expect(other.map(([k]) => k)).toEqual([]);
  });
});

it("Arabic counts one, two, a few and many apart", () => {
  const counts = (forms: string[]): boolean =>
    ["few", "many"].every((f) => forms.includes(f)) &&
    (forms.includes("one") || forms.includes("=1")) &&
    (forms.includes("two") || forms.includes("=2"));
  const short = texts(ar as Catalogue).filter(([, text]) => !read(text).plurals.every(counts));
  expect(short.map(([k]) => k)).toEqual([]);
});
