import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import ar from "../messages/ar.json";

type Tree = { [k: string]: string | Tree };
const flat = (t: Tree, path = ""): Array<[string, string]> =>
  Object.entries(t).flatMap(([k, v]) =>
    typeof v === "string" ? [[path + k, v] as [string, string]] : flat(v, `${path}${k}.`),
  );
const catalogue = new Map(flat(en as unknown as Tree));

const src = resolve(import.meta.dirname, "..");
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."))
  .map((f) => [f, readFileSync(join(src, f), "utf8")] as const);

describe("messages", () => {
  it("French and Arabic have every string the console was written with", () => {
    for (const other of [fr, ar]) {
      const keys = new Set(flat(other as unknown as Tree).map(([k]) => k));
      expect([...catalogue.keys()].filter((k) => !keys.has(k))).toEqual([]);
    }
  });

  /**
   * `t("progress")` on "{done} of {total}" prints the key, not the sentence. A label the browser
   * fills in is read with its placeholders: `t("progress", { done: "{done}", total: "{total}" })`.
   */
  it("no message with a placeholder is read without its values", () => {
    const wrong: string[] = [];
    for (const [file, text] of files) {
      const spaces = new Map<string, string>();
      for (const how of [
        /const (\w+) = (?:await )?(?:getTranslations|useTranslations)\("([\w.]+)"\)/g,
        /const \[(\w+)\b[^\]]*\] = await Promise\.all\(\[\s*getTranslations\("([\w.]+)"\)/g,
      ])
        for (const m of text.matchAll(how)) spaces.set(m[1]!, m[2]!);
      for (const [name, space] of spaces)
        for (const m of text.matchAll(new RegExp(`\\b${name}\\("([\\w.]+)"\\)`, "g")))
          if (catalogue.get(`${space}.${m[1]!}`)?.includes("{"))
            wrong.push(`${file}: ${space}.${m[1]!}`);
    }
    expect(wrong).toEqual([]);
  });
});
