import type {
  AnswerPart,
  AutopilotSubject,
  AutopilotTopic,
  GuideSectionKind,
  HoldKind,
  HoldReason,
  Reading,
} from "@pms/core";
import { elapsed } from "../lib/format";
import type { Say } from "./smart-pricing-text";

/**
 * The inbox autopilot in words (spec 09 §9.11). Its page, the conversation and the API give the
 * same reason in the same sentence, so the sentences are put together here and nowhere else.
 */

export type Sourced = Pick<AnswerPart, "topic" | "subject" | "source" | "section">;

const tag = (locale: string): string => (locale === "en" ? "en-GB" : locale);

/** "a, b and c" */
export const listText = (items: readonly string[], locale: string): string =>
  new Intl.ListFormat(tag(locale), { type: "conjunction" }).format(items);

/** "German", "allemand": as it reads inside a sentence. */
export function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([tag(locale)], { type: "language" }).of(code) ?? code;
  } catch {
    return code; // a channel may send anything here
  }
}

/** What a question was about, inside a sentence: "the Wi-Fi", "pets", "a hairdryer". */
export const thingText = (
  m: { topic: AutopilotTopic; subject?: AutopilotSubject | null },
  t: Say,
): string => (m.subject ? t(`things.${m.subject}`) : t(`about.${m.topic}`));

/** The same as a title: "Wi-Fi", "Pets". */
export function thingTitle(
  m: { topic: AutopilotTopic; subject?: AutopilotSubject | null },
  t: Say,
  locale: string,
): string {
  if (!m.subject) return t(`topics.${m.topic}`);
  const text = t(`things.${m.subject}`);
  return text.charAt(0).toLocaleUpperCase(tag(locale)) + text.slice(1);
}

const short = (text: string, longest = 80): string =>
  text.length > longest ? `${text.slice(0, longest - 1).trimEnd()}…` : text;

/** Why a message was left to a person, in one sentence. */
export function reasonText(r: HoldReason, t: Say, locale: string): string {
  switch (r.kind) {
    case "person":
      return t(`persons.${r.topic}`);
    case "language":
      return r.language
        ? t("reasons.language", { language: languageName(r.language, locale) })
        : t("reasons.languageUnknown");
    case "unclear":
      return r.words.length > 0
        ? t("reasons.unclear", { n: r.words.length, words: r.words.join(", ") })
        : t("reasons.unclearSentence", { text: short(r.text) });
    case "guide_language":
      return t("reasons.guide_language", { language: languageName(r.language, locale) });
    case "no_stay":
      return t(`reasons.no_stay.${r.why}`);
    case "not_written":
    case "too_early":
    case "asked_again":
    case "topic_off":
      return t(`reasons.${r.kind}`, { thing: thingText(r, t) });
    case "paid_there":
      return t("reasons.paid_there", { channel: r.channel });
    default:
      return t(`reasons.${r.kind}`);
  }
}

/**
 * Every reason once, the most pressing first. What a person has to deal with says enough: that
 * it also stumbled over a word in the same message is of no use to anybody.
 */
export function reasonTexts(reasons: readonly HoldReason[], t: Say, locale: string): string[] {
  const person = reasons.filter((r) => r.kind === "person");
  const shown =
    person.length > 0
      ? reasons.filter((r) => r.kind !== "unclear" && r.kind !== "long" && r.kind !== "language")
      : reasons;
  return [...new Set(shown.map((r) => reasonText(r, t, locale)))];
}

/** Reasons in four groups, the one the host can do something about first. */
export const LEFT_GROUPS = ["missing", "person", "unsure", "rules"] as const;
export type LeftGroup = (typeof LEFT_GROUPS)[number];
const GROUP: Record<HoldKind, LeftGroup> = {
  not_written: "missing",
  guide_language: "missing",
  person: "person",
  asked_again: "person",
  no_stay: "person",
  paid_there: "person",
  too_early: "person",
  unclear: "unsure",
  language: "unsure",
  long: "unsure",
  has_files: "unsure",
  topic_off: "rules",
  team_hours: "rules",
  drafts_only: "rules",
  too_many: "rules",
  team_is_talking: "rules",
  paused: "rules",
};
export const groupOf = (kind: HoldKind): LeftGroup => GROUP[kind];

/** "your guide (Wi-Fi, Parking) and your settings" */
export function sourcesText(
  parts: readonly Sourced[],
  t: Say,
  sectionName: (kind: GuideSectionKind) => string,
  locale: string,
): string {
  const guide = parts.filter((p) => p.source === "guide");
  const sections = [...new Set(guide.flatMap((p) => (p.section ? [sectionName(p.section)] : [])))];
  const others = [
    ...new Set(parts.flatMap((p) => (p.source === "guide" ? [] : [t(`source.${p.source}`)]))),
  ];
  const book = sections.length > 0 ? ` (${sections.join(", ")})` : "";
  return listText(guide.length > 0 ? [`${t("source.guide")}${book}`, ...others] : others, locale);
}

/** What one sentence was taken for, beside the sentence. */
export function readingText(r: Reading, t: Say, locale: string): string {
  switch (r.kind) {
    case "ask":
      return thingTitle(r, t, locale);
    case "person":
      return `${t("reading.person")}: ${t(`personNames.${r.topic}`)}`;
    case "talk":
      return t("reading.talk");
    case "unclear":
      return r.words.length > 0
        ? `${t("reading.unclear")}: ${r.words.join(", ")}`
        : t("reading.unclear");
  }
}

/** "2 hr 14 min": how long a guest waited. */
export const minutesText = (minutes: number, locale: string): string =>
  elapsed(new Date(0).toISOString(), new Date(minutes * 60_000), locale);

/** Which part of the guide answers a topic; the rest is in the property's settings. */
const SECTION_OF: Partial<Record<AutopilotTopic, GuideSectionKind>> = {
  door: "arrival",
  parking: "parking",
  wifi: "wifi",
  amenities: "amenities",
  heating: "heating",
  house_rules: "house_rules",
  local_tips: "local_tips",
  leaving: "departure",
  emergency_contact: "emergency",
};

/** Answered from the calendar once the host offers it; no guide has anything to say about it. */
export const isOffered = (topic: AutopilotTopic): boolean =>
  topic === "early_check_in" || topic === "late_check_out";
export const OFFERS_HREF = "/reservations/extras";

/** Where the host writes down the answer that was missing. */
export function writeHref(propertyId: string, topic: AutopilotTopic, locale: string): string {
  if (isOffered(topic)) return OFFERS_HREF;
  const section = SECTION_OF[topic];
  return section
    ? `/properties/${propertyId}/guide?locale=${locale}&section=${section}`
    : `/properties/${propertyId}`;
}
