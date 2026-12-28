import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { READY_MADE } from "@pms/core";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import ar from "@/messages/ar.json";
import { ALL_FIELDS, fromWords, gaps, pieces, toWords, type FieldWords } from "./text-fields";

const words = (locale: string, messages: typeof en): FieldWords => {
  const t = createTranslator({ locale, messages, namespace: "automatic" });
  return {
    label: (f) => t(`fields.${f}` as Parameters<typeof t>[0]),
    ifAny: (label) => t("ifAny", { label }),
  };
};
const LANGUAGES = [
  ["en", words("en", en)],
  ["fr", words("fr", fr as unknown as typeof en)],
  ["ar", words("ar", ar as unknown as typeof en)],
] as const;

describe("a text with fields as people read it", () => {
  it("says fields in words and takes them back, in every language of the console", () => {
    const [, w] = LANGUAGES[0];
    expect(toWords("Hi {{guest.first_name}}, park: {{guide.parking?}}", w)).toBe(
      "Hi [First name], park: [Parking, if any]",
    );
    expect(fromWords("Hi [first  name], park: [Parking, if any]", w)).toBe(
      "Hi {{guest.first_name}}, park: {{guide.parking?}}",
    );
    for (const [locale, all] of LANGUAGES) {
      for (const m of READY_MADE)
        for (const text of Object.values(m.texts))
          expect(fromWords(toWords(text, all), all), `${locale} ${m.key}`).toBe(text);
      // two fields with one name could not be told apart
      expect(new Set(ALL_FIELDS.map((f) => all.label(f).toLowerCase())).size, locale).toBe(
        ALL_FIELDS.length,
      );
      for (const f of ALL_FIELDS) expect(all.label(f), `${locale} ${f}`).not.toMatch(/[[\]{}.]/);
    }
  });

  it("leaves words in brackets alone that are no field, and shows them as such", () => {
    const [, w] = LANGUAGES[0];
    expect(fromWords("[Guest name] [Door code]", w)).toBe("[Guest name] {{access.code}}");
    expect(pieces("Hi [Guest name]: [Door code]!", w)).toEqual([
      { text: "Hi ", kind: "text" },
      { text: "[Guest name]", kind: "unknown" },
      { text: ": ", kind: "text" },
      { text: "[Door code]", kind: "field" },
      { text: "!", kind: "text" },
    ]);
    expect(toWords("{{guest.nickname}}", w)).toBe("{{guest.nickname}}");
  });

  it("names what nobody has filled in where it stands", () => {
    const [, w] = LANGUAGES[0];
    expect(gaps("Park here: {{guide.parking}}. Bye", w)).toEqual([
      { text: "Park here: ", missing: false },
      { text: "Parking", missing: true },
      { text: ". Bye", missing: false },
    ]);
    // the guide's Wi-Fi and the room's are one
    expect(toWords("{{guide.wifi_name}}", w)).toBe("[Wi-Fi name]");
  });
});
