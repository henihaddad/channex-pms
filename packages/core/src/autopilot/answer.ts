import { sectionSensitive, sectionWritten } from "../guides/service.js";
import type { GuideSection, GuideSectionKind, PropertyGuide } from "../guides/types.js";
import { dayNumber } from "../shared/local-date.js";
import { CODE, COST, INSTRUCTIONS, PERSON, SUBJECTS } from "./lexicon.js";
import { wordsOf } from "./text.js";
import {
  AUTOPILOT_LANGUAGES,
  AUTOPILOT_SUBJECTS,
  type AnswerPart,
  type AutopilotFacts,
  type AutopilotPhrases,
  type AutopilotSubject,
  type AutopilotTopic,
  type HoldReason,
  type PersonTopic,
  type Reading,
} from "./types.js";

/**
 * Finds the host's own words for one question. Every text it returns was written by the
 * host (guide, listing, settings) or is a fact of the booking put into a fixed sentence.
 */

export type Ask = Extract<Reading, { kind: "ask" }>;
export type Phase = "inquiry" | "cancelled" | "before" | "during" | "over";

export interface AnswerContext {
  facts: AutopilotFacts;
  guide: PropertyGuide | null;
  phrases: AutopilotPhrases;
  phase: Phase;
  /** Nights until the stay starts; 0 on the day and after. */
  daysToArrival: number;
}

export interface Answered {
  parts: AnswerPart[];
  hold: HoldReason | null;
}

/** A quote longer than this is a page of the guide, not an answer. */
const LONGEST_QUOTE = 320;
const ANY = AUTOPILOT_LANGUAGES;

/** One name for a question, so "asked again" means the same question. */
export const topicKey = (topic: AutopilotTopic, subject: AutopilotSubject | null): string =>
  subject ? `${topic}:${subject}` : topic;

const sentencesOf = (body: string): string[] =>
  body
    .split(/(?<=[.!?؟])\s+|\n+/u)
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * The sentences of a section that talk about something, each with what follows it until the
 * next thing: "The washing machine is in the bathroom. Use programme 3." stays together.
 */
export function quote(body: string, mentions: (words: string) => boolean): string | null {
  const sentences = sentencesOf(body);
  const picked: string[] = [];
  let length = 0;
  let going = false;
  for (const s of sentences) {
    const words = wordsOf(s);
    if (mentions(words)) going = true;
    else if (going && AUTOPILOT_SUBJECTS.some((x) => SUBJECTS[x].words.matches(words, ANY)))
      going = false;
    if (!going) continue;
    if (picked.length > 0 && length + s.length > LONGEST_QUOTE) break;
    picked.push(s);
    length += s.length;
  }
  return picked.length > 0 ? picked.join(" ") : null;
}

const MONEY =
  /[€$£]|(?:^|\s)\d+(?:[.,]\d+)?\s?(?:eur|euros?|usd|dollars?|gbp|pounds?|tnd|dt|dinars?|mad|dh|dirhams?|aed|sar|brl|reais)(?=\W|$)/iu;

const CLOCK = /(?:^|\D)\d{1,2}(?:[:.h]\d{2}|\s?(?:am|pm|h|hs|uhr|heures?|horas?))(?=\W|$)/iu;

/** The text has what the question wants: a price, a number, a code, and its unknown words. */
function satisfies(ask: Ask, text: string): boolean {
  const words = wordsOf(text);
  if (ask.wants === "cost" && !MONEY.test(text) && !COST.matches(words, ANY)) return false;
  if (ask.wants === "distance" && !/\d/u.test(text)) return false;
  if (ask.wants === "time" && !CLOCK.test(text)) return false;
  if (ask.wants === "how" && !INSTRUCTIONS.matches(words, ANY)) return false;
  if (ask.wants === "code" && !(CODE.matches(words, ANY) && /\d/u.test(text))) return false;
  return ask.rest.every((w) => {
    const start = w.slice(0, Math.max(4, w.length - 2));
    return words.split(" ").some((x) => x.startsWith(start));
  });
}

/** Where each subject may be written, its own section first. */
const SECTIONS: Record<
  "amenities" | "house_rules" | "local_tips" | "leaving",
  readonly GuideSectionKind[]
> = {
  amenities: ["amenities", "heating"],
  house_rules: ["house_rules"],
  local_tips: ["local_tips"],
  leaving: ["departure", "house_rules"],
};
const ALSO: Partial<Record<AutopilotSubject, readonly GuideSectionKind[]>> = {
  lift: ["arrival"],
  airport: ["arrival"],
  metro: ["arrival"],
  bus: ["arrival"],
  train: ["arrival"],
  tram: ["arrival"],
  public_transport: ["arrival"],
};

const NEGATED = /(?:^| )(?:no|not|without|sans|pas|sin|sem|nao|لا|بدون|غير)(?= |$)/u;
const ALLOWED =
  /(?:^| )(?:allowed|welcome|friendly|accept\S*|ok|admi\S*|permit\S*|acept\S*|aceit\S*|bienvenu\S*|مسموح\S*)(?= |$)/u;

/** The listing's own list has it, and does not say "no". */
const listed = (facts: AutopilotFacts, matches: (words: string) => boolean): string | null =>
  facts.property.amenities.map(wordsOf).find((a) => matches(a) && !NEGATED.test(a)) ?? null;

const LISTED_WORDS = {
  wifi: /(?:^| )(?:wifi|wi fi|internet|wlan|واي فاي|انترنت)(?= |$)/u,
  parking: /(?:^| )(?:parking|garage|car park|garaje|estacionamento|aparcamiento|موقف\S*)(?= |$)/u,
  heating: /(?:^| )(?:heating|heater|chauffage|calefaccion|aquecimento|تدفئه)(?= |$)/u,
} as const;

export function answerAsk(ask: Ask, context: AnswerContext): Answered {
  const { facts, guide, phrases, phase } = context;
  const { topic, subject } = ask;

  const section = (kind: GuideSectionKind): GuideSection | null => {
    const s = guide?.sections.find((x) => x.kind === kind);
    return s && sectionWritten(s) ? s : null;
  };
  const hidden = (s: GuideSection): boolean => sectionSensitive(s) && !facts.access.open;
  const part = (
    text: string,
    source: AnswerPart["source"],
    from: GuideSectionKind | null = null,
  ): AnswerPart => ({
    topic,
    subject,
    source,
    section: from,
    text,
  });
  const missing: Answered = { parts: [], hold: { kind: "not_written", topic, subject } };
  /** Not open yet: because of the day, or because the guest has not checked in online. */
  const early = (): Answered =>
    facts.access.checkIn
      ? { parts: [part(phrases.checkInFirst(facts.access.checkIn), "check_in")], hold: null }
      : { parts: [], hold: { kind: "too_early", topic } };
  /** Good when the text says what was asked; otherwise a start for the person. */
  const check = (parts: AnswerPart[]): Answered => {
    const text = parts.map((p) => p.text).join(" ");
    if (satisfies(ask, text)) return { parts, hold: null };
    return {
      parts,
      hold:
        ask.rest.length > 0
          ? { kind: "unclear", text: ask.text, words: ask.rest }
          : { kind: "not_written", topic, subject },
    };
  };
  const whole = (kind: GuideSectionKind): Answered | null => {
    const s = section(kind);
    if (!s) return null;
    return hidden(s) ? early() : check([part(s.body.trim(), "guide", kind)]);
  };
  const yes = (thing: keyof AutopilotPhrases["things"]): Answered | null => {
    const name = phrases.things[thing];
    return name ? check([part(phrases.has([name]), "listing")]) : null;
  };

  // codes, addresses and the like belong to a stay that is still to come or under way
  const forGuests =
    ["door", "address", "leaving", "emergency_contact", "stay"].includes(topic) ||
    (topic === "wifi" && ask.wants !== "exists");
  if (forGuests && (phase === "inquiry" || phase === "over")) {
    return { parts: [], hold: { kind: "no_stay", why: phase } };
  }

  if (subject) {
    const { topic: home, words, said, listed: narrow } = SUBJECTS[subject];
    const mentions = (w: string) => words.matches(w, ANY) || said?.matches(w, ANY) === true;
    for (const kind of [...SECTIONS[home], ...(ALSO[subject] ?? [])]) {
      const s = section(kind);
      if (!s || hidden(s)) continue;
      const text = quote(s.body, mentions);
      if (text) return check([part(text, "guide", kind)]);
    }
    const inListing = listed(facts, (w) => (narrow ?? words).matches(w, ANY));
    // "Yes, there is one" does not say where it is or how it works
    if (inListing && ask.wants === "exists") {
      const allowed = ALLOWED.test(inListing) ? phrases.allowed[subject] : undefined;
      if (allowed) return check([part(allowed, "listing")]);
      const has = home === "amenities" ? yes(subject) : null;
      if (has) return has;
    }
    return missing;
  }

  switch (topic) {
    case "check_in_time": {
      const at = facts.property.checkInTime;
      return at ? check([part(phrases.checkIn(at), "settings")]) : missing;
    }
    case "check_out_time": {
      const at = facts.property.checkOutTime;
      return at ? check([part(phrases.checkOut(at), "settings")]) : missing;
    }
    case "arrival_time": {
      const at = facts.property.checkInTime;
      const parts = at ? [part(phrases.checkIn(at), "settings")] : [];
      if (phase !== "inquiry" && ask.time)
        parts.unshift(part(phrases.arrivalNoted(ask.time), "booking"));
      if (parts.length === 0) return missing;
      const how = context.daysToArrival <= 2 && phase !== "inquiry" ? section("arrival") : null;
      if (how && !hidden(how)) parts.push(part(how.body.trim(), "guide", "arrival"));
      return ask.rest.length === 0
        ? { parts, hold: null }
        : { parts, hold: { kind: "unclear", text: ask.text, words: ask.rest } };
    }
    case "door": {
      const how = section("arrival");
      const parts = how && !hidden(how) ? [part(how.body.trim(), "guide", "arrival")] : [];
      const { code, open, checkIn } = facts.access;
      if (checkIn) {
        const first = early();
        return { ...first, parts: [...first.parts, ...parts] };
      }
      if (code && open) parts.unshift(part(phrases.code(code), "code"));
      if (parts.length === 0) return how ? early() : missing;
      // the code alone is an answer to "what's the code?", not to "how do we get in?"
      const told = ask.wants === "code" ? !code || open : how !== null;
      if (!told) return { parts, hold: ask.wants === "code" || how ? early().hold : missing.hold };
      return check(parts);
    }
    case "wifi": {
      const s = section("wifi");
      const usable = s && !hidden(s) && phase !== "inquiry" && phase !== "over";
      if (usable) {
        const name = s.fields?.["name"]?.trim();
        const password = s.fields?.["password"]?.trim();
        const lines = [
          name ? `${phrases.wifiName}: ${name}` : "",
          password ? `${phrases.wifiPassword}: ${password}` : "",
          s.body.trim(),
        ].filter(Boolean);
        return check([part(lines.join("\n"), "guide", "wifi")]);
      }
      if (ask.wants === "exists" && (s || listed(facts, (w) => LISTED_WORDS.wifi.test(w)))) {
        return yes("wifi") ?? missing;
      }
      return s ? early() : missing;
    }
    case "address":
      return facts.property.address
        ? check([part(phrases.address(facts.property.address), "settings")])
        : missing;
    case "parking":
    case "heating": {
      const written = whole(topic);
      if (written) return written;
      const at = listed(facts, (w) => LISTED_WORDS[topic].test(w));
      return at && ask.wants === "exists" ? (yes(topic) ?? missing) : missing;
    }
    case "house_rules":
    case "local_tips":
      return whole(topic) ?? missing;
    case "leaving":
      return whole("departure") ?? missing;
    case "emergency_contact": {
      const s = section("emergency");
      if (!s) return missing;
      const phone = s.fields?.["phone"]?.trim();
      const lines = [phone ? `${phrases.emergencyPhone}: ${phone}` : "", s.body.trim()].filter(
        Boolean,
      );
      return check([part(lines.join("\n"), "guide", "emergency")]);
    }
    case "early_check_in":
    case "late_check_out": {
      const { offers, stay } = facts;
      const offer = offers?.list.find((o) => o.kind === topic);
      const early = topic === "early_check_in";
      const text =
        offers && offer && stay
          ? phrases.offer(offer, {
              currency: offers.currency,
              day: early ? stay.arrivalDate : stay.departureDate,
              standard: early ? offers.times.checkIn : offers.times.checkOut,
              page: offers.page,
            })
          : null;
      return text ? { parts: [part(text, "offers")], hold: null } : missing;
    }
    case "stay": {
      const { stay } = facts;
      if (!stay) return { parts: [], hold: { kind: "no_stay", why: "inquiry" } };
      return check([part(phrases.stay({ ...stay, nights: nightsOf(stay) }), "booking")]);
    }
    default:
      return missing;
  }
}

const nightsOf = (s: { arrivalDate: string; departureDate: string }): number =>
  dayNumber(s.departureDate) - dayNumber(s.arrivalDate);

/**
 * What the guide already says about something only a person may decide: "bags can wait in the
 * hall from noon", "early check-in is €20". Never sent on its own; it starts the draft.
 */
export function startFor(topic: PersonTopic, context: AnswerContext): AnswerPart | null {
  const { facts, guide, phrases } = context;
  if (topic !== "early_check_in" && topic !== "late_check_out" && topic !== "luggage") return null;
  const lexeme = PERSON.find(([t]) => t === topic)![1];
  for (const kind of ["arrival", "departure", "house_rules", "amenities", "local_tips"] as const) {
    const s = guide?.sections.find((x) => x.kind === kind);
    if (!s || !sectionWritten(s) || (sectionSensitive(s) && !facts.access.open)) continue;
    const text = quote(s.body, (w) => lexeme.matches(w, ANY));
    if (text) return { topic, subject: null, source: "guide", section: kind, text };
  }
  const { checkInTime, checkOutTime } = facts.property;
  const text =
    topic === "early_check_in" && checkInTime
      ? phrases.checkIn(checkInTime)
      : topic === "late_check_out" && checkOutTime
        ? phrases.checkOut(checkOutTime)
        : null;
  return text ? { topic, subject: null, source: "settings", section: null, text } : null;
}

/** Whether the guide or the listing can answer something at all: the coverage list. */
export function knows(
  topic: AutopilotTopic,
  facts: Pick<AutopilotFacts, "property" | "guides">,
): boolean {
  const written = (kind: GuideSectionKind) =>
    facts.guides.some(
      (g) => g.published && g.sections.some((s) => s.kind === kind && sectionWritten(s)),
    );
  switch (topic) {
    case "early_check_in":
    case "late_check_out":
      return facts.property.offers?.[topic] === true;
    case "check_in_time":
      return facts.property.checkInTime !== null;
    case "check_out_time":
      return facts.property.checkOutTime !== null;
    case "address":
      return facts.property.address !== null;
    case "door":
      return written("arrival");
    case "leaving":
      return written("departure");
    case "emergency_contact":
      return written("emergency");
    case "wifi":
    case "parking":
    case "heating":
    case "house_rules":
    case "local_tips":
      return written(topic);
    case "amenities":
      return written("amenities") || facts.property.amenities.length > 0;
    case "arrival_time":
    case "stay":
    case "hello":
      return true;
  }
}
