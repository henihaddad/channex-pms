import { describe, expect, it } from "vitest";
import {
  AUTOPILOT_SUBJECTS,
  AUTOPILOT_TOPICS,
  ISSUE_CATEGORIES,
  PERSON_TOPICS,
  type HoldReason,
} from "@pms/core";
import { createTranslator } from "next-intl";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import {
  languageName,
  minutesText,
  readingText,
  reasonText,
  reasonTexts,
  sourcesText,
  thingText,
  thingTitle,
  writeHref,
} from "./autopilot-text";
import type { Say } from "./smart-pricing-text";

const LOCALES = ["en", "fr", "ar"] as const;
const say = (locale: (typeof LOCALES)[number]): Say =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale] as typeof en,
    namespace: "autopilot",
    onError: (e) => {
      throw e;
    },
  }) as unknown as Say;
const section = (kind: string): string =>
  (en.guides.sections as Record<string, string>)[kind] ?? kind;

const REASONS: HoldReason[] = [
  ...PERSON_TOPICS.map((topic) => ({ kind: "person" as const, topic })),
  ...AUTOPILOT_TOPICS.flatMap((topic) => [
    { kind: "not_written" as const, topic, subject: null },
    { kind: "too_early" as const, topic },
    { kind: "asked_again" as const, topic },
    { kind: "topic_off" as const, topic },
  ]),
  ...AUTOPILOT_SUBJECTS.map((subject) => ({
    kind: "not_written" as const,
    topic: "amenities" as const,
    subject,
  })),
  { kind: "has_files" },
  { kind: "language", language: "de" },
  { kind: "language", language: null },
  { kind: "long" },
  { kind: "unclear", text: "Is the grotto open?", words: ["grotto"] },
  { kind: "unclear", text: "Is it so?", words: [] },
  { kind: "guide_language", language: "fr" },
  { kind: "no_stay", why: "inquiry" },
  { kind: "no_stay", why: "cancelled" },
  { kind: "no_stay", why: "over" },
  { kind: "paid_there", topic: "late_check_out", channel: "Airbnb" },
  { kind: "too_many" },
  { kind: "team_is_talking" },
  { kind: "paused" },
  { kind: "team_hours" },
  { kind: "drafts_only" },
];

describe("the autopilot in words", () => {
  it("has a sentence for every reason, in every language", () => {
    for (const locale of LOCALES)
      for (const r of REASONS) {
        const text = reasonText(r, say(locale), locale);
        expect(text, `${locale} ${JSON.stringify(r)}`).toMatch(/[.»”]$/u);
        expect(text, `${locale} ${JSON.stringify(r)}`).not.toMatch(/autopilot\.|[{}]/);
      }
  });

  it("names every topic, thing and kind of repair", () => {
    for (const locale of LOCALES) {
      const t = say(locale);
      for (const topic of AUTOPILOT_TOPICS) expect(thingTitle({ topic }, t, locale)).toBeTruthy();
      for (const subject of AUTOPILOT_SUBJECTS)
        expect(thingText({ topic: "amenities", subject }, t)).not.toContain("things.");
      for (const topic of PERSON_TOPICS)
        expect(readingText({ kind: "person", topic, text: "" }, t, locale)).not.toContain(".");
      for (const c of ISSUE_CATEGORIES) expect(t(`categories.${c}`)).toBeTruthy();
    }
  });

  it("says why in the words a colleague would use", () => {
    const t = say("en");
    expect(reasonText({ kind: "person", topic: "early_check_in" }, t, "en")).toBe(
      "They ask to come earlier.",
    );
    expect(
      reasonText({ kind: "not_written", topic: "amenities", subject: "hairdryer" }, t, "en"),
    ).toBe("Nothing is written about a hairdryer.");
    expect(reasonText({ kind: "language", language: "de" }, t, "en")).toBe(
      "It is in German, which the autopilot does not read.",
    );
    expect(reasonText({ kind: "language", language: "de" }, say("fr"), "fr")).toBe(
      "Il est en allemand, une langue que le pilote ne lit pas.",
    );
    expect(reasonText({ kind: "unclear", text: "…", words: ["grotto", "abseil"] }, t, "en")).toBe(
      "It does not know these words: grotto, abseil.",
    );
  });

  it("says the same reason once", () => {
    const again: HoldReason[] = [
      { kind: "person", topic: "refund" },
      { kind: "person", topic: "refund" },
      { kind: "drafts_only" },
    ];
    expect(reasonTexts(again, say("en"), "en")).toHaveLength(2);
  });

  it("leaves out the word it did not know when a person is needed anyway", () => {
    const both: HoldReason[] = [
      { kind: "person", topic: "broken" },
      { kind: "unclear", text: "Could someone look?", words: ["someone", "look"] },
    ];
    expect(reasonTexts(both, say("en"), "en")).toEqual(["Something does not work."]);
  });

  it("names where an answer comes from", () => {
    const guide = (kind: "wifi" | "parking") => ({
      topic: kind,
      subject: null,
      source: "guide" as const,
      section: kind,
    });
    const settings = {
      topic: "check_in_time" as const,
      subject: null,
      source: "settings" as const,
      section: null,
    };
    const text = (parts: Parameters<typeof sourcesText>[0]) =>
      sourcesText(parts, say("en"), section, "en");
    expect(text([guide("wifi")])).toBe("your guide (Wi-Fi)");
    expect(text([guide("wifi"), guide("parking"), settings, settings])).toBe(
      "your guide (Wi-Fi, Parking) and your settings",
    );
    expect(text([settings])).toBe("your settings");
  });

  it("writes languages and waiting times in the reader's language", () => {
    expect(languageName("pt", "fr")).toBe("portugais");
    expect(languageName("not a code", "en")).toBe("not a code");
    expect(minutesText(134, "en")).toBe("2 hrs 14 mins");
  });

  it("opens the place where the answer belongs", () => {
    expect(writeHref("p1", "wifi", "fr")).toBe("/properties/p1/guide?locale=fr&section=wifi");
    expect(writeHref("p1", "address", "fr")).toBe("/properties/p1");
    expect(writeHref("p1", "early_check_in", "fr")).toBe("/reservations/extras");
  });
});
