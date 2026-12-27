import { pickGuide, sectionWritten } from "../guides/service.js";
import type { PropertyGuide } from "../guides/types.js";
import { inQuietHours } from "../messaging/automation.js";
import { dayNumber } from "../shared/local-date.js";
import type { StayOffer, WhyClosed } from "../upsells/types.js";
import {
  answerAsk,
  startFor,
  topicKey,
  type AnswerContext,
  type Ask,
  type Phase,
} from "./answer.js";
import { eveningMinutes, issueIn, LONGEST_MESSAGE, readMessages } from "./read.js";
import {
  AUTOPILOT_LANGUAGES,
  PERSON_TOPICS,
  type AnswerPart,
  type AutopilotDecision,
  type AutopilotFacts,
  type AutopilotLanguage,
  type AutopilotPhrases,
  type AutopilotSettings,
  type HoldKind,
  type HoldReason,
  type Reading,
} from "./types.js";

/** A person who wrote this recently is in the conversation, and it stays out. */
export const TEAM_TALKING_HOURS = 2;
/** More than this in a day is a conversation, not a list of questions. */
export const MOST_ANSWERS_A_DAY = 6;

/** What is shown first when several things stopped an answer. */
const ORDER: readonly HoldKind[] = [
  "person",
  "has_files",
  "language",
  "long",
  "no_stay",
  "guide_language",
  "not_written",
  "too_early",
  "unclear",
  "asked_again",
  "too_many",
  "team_is_talking",
  "paused",
  "topic_off",
  "paid_there",
  "team_hours",
  "drafts_only",
];

const isLanguage = (l: string | null): l is AutopilotLanguage =>
  (AUTOPILOT_LANGUAGES as readonly (string | null)[]).includes(l);

/** The property's own calendar day. */
export const dayIn = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));

function phaseOf(facts: AutopilotFacts, today: string): Phase {
  const { stay } = facts;
  if (!stay) return "inquiry";
  if (stay.cancelled) return "cancelled";
  if (today > stay.departureDate) return "over";
  return today < stay.arrivalDate ? "before" : "during";
}

/** "We land at 9:00" is asking for an early check-in; "we land at 22:00" only tells. */
function withTimes(readings: readonly Reading[], facts: AutopilotFacts): Reading[] {
  const { checkInTime, checkOutTime } = facts.property;
  return readings.map((r) => {
    if (r.kind !== "ask" || !r.time) return r;
    if (
      r.topic === "arrival_time" &&
      checkInTime &&
      eveningMinutes(r.time) < eveningMinutes(checkInTime)
    ) {
      return { text: r.text, kind: "person", topic: "early_check_in" };
    }
    if (
      r.topic === "check_out_time" &&
      checkOutTime &&
      eveningMinutes(r.time) > eveningMinutes(checkOutTime)
    ) {
      return { text: r.text, kind: "person", topic: "late_check_out" };
    }
    return r;
  });
}

/** Reasons a guest can be told; "it is switched off" or "no price is set" is for the host. */
const SAYABLE: readonly WhyClosed["kind"][] = [
  "agreed",
  "guests_leave",
  "guests_arrive",
  "blocked",
  "too_early",
];
const offerFor = (facts: AutopilotFacts, kind: string): StayOffer | undefined =>
  facts.offers?.list.find(
    (o) => o.kind === kind && (o.state === "open" || SAYABLE.includes(o.why.kind)),
  );

/** "Can we come earlier?" needs no person where the calendar knows the answer. */
const withOffers = (readings: readonly Reading[], facts: AutopilotFacts): Reading[] =>
  readings.map((r) =>
    r.kind === "person" &&
    (r.topic === "early_check_in" || r.topic === "late_check_out") &&
    offerFor(facts, r.topic)
      ? {
          text: r.text,
          kind: "ask",
          topic: r.topic,
          subject: null,
          wants: "open",
          time: null,
          rest: [],
        }
      : r,
  );

interface Composed {
  language: AutopilotLanguage;
  parts: AnswerPart[];
  holds: HoldReason[];
}

/**
 * What to do with what a guest wrote. Pure: the look-back runs it over last month's messages,
 * the settings page runs it on whatever the host types, and the worker runs it for real.
 */
export function decide(
  facts: AutopilotFacts,
  settings: AutopilotSettings,
  phrasesFor: (language: AutopilotLanguage) => AutopilotPhrases,
): AutopilotDecision {
  const today = dayIn(facts.nowIso, facts.timezone);
  const phase = phaseOf(facts, today);
  const { readings: raw, language } = readMessages(facts.messages, facts.guestLanguage);
  const readings = withOffers(withTimes(raw, facts), facts);
  const readable = language === null || isLanguage(language);
  // half a sentence in a language it does not read is worse than none
  const asks = readable
    ? latestArrival(dedupe(readings.filter((r): r is Ask => r.kind === "ask")))
    : [];
  const holds: HoldReason[] = [];

  if (facts.messages.some((m) => m.hasFiles)) holds.push({ kind: "has_files" });
  if (facts.messages.reduce((n, m) => n + m.text.length, 0) > LONGEST_MESSAGE)
    holds.push({ kind: "long" });
  if (!readable) holds.push({ kind: "language", language: language === "other" ? null : language });
  if (phase === "cancelled") holds.push({ kind: "no_stay", why: "cancelled" });
  for (const r of readings) {
    if (r.kind === "person") holds.push({ kind: "person", topic: r.topic });
    // in a language it does not read, every sentence is unclear: once is enough
    if (r.kind === "unclear" && readable)
      holds.push({ kind: "unclear", text: r.text, words: r.words });
  }

  const published = facts.guides.filter((g) => g.published);
  const compose = (guide: PropertyGuide | null, as: AutopilotLanguage): Composed => {
    const context: AnswerContext = {
      facts,
      guide,
      phrases: phrasesFor(as),
      phase,
      daysToArrival: facts.stay
        ? Math.max(0, dayNumber(facts.stay.arrivalDate) - dayNumber(today))
        : 0,
    };
    const done = asks.map((a) => answerAsk(a, context));
    const starts = readings.flatMap((r) => {
      const start = r.kind === "person" ? startFor(r.topic, context) : null;
      return start ? [start] : [];
    });
    return {
      language: as,
      parts: tidy([...done.flatMap((d) => d.parts), ...starts], context.phrases),
      holds: done.flatMap((d) => (d.hold ? [d.hold] : [])),
    };
  };

  const own = isLanguage(language) ? (published.find((g) => g.locale === language) ?? null) : null;
  const other = pickGuide(
    published.filter((g) => isLanguage(g.locale)),
    null,
  );
  const otherLanguage = other && isLanguage(other.locale) ? other.locale : "en";
  let composed = isLanguage(language) ? compose(own, language) : compose(other, otherLanguage);
  if (isLanguage(language) && other && other !== own) {
    // the guide may say it in another language only
    const foreign = compose(other, otherLanguage);
    if (
      foreign.holds.length < composed.holds.length &&
      foreign.parts.some((p) => p.source === "guide")
    ) {
      composed = foreign;
      if (!settings.otherLanguage) holds.push({ kind: "guide_language", language });
    }
  }
  holds.push(...composed.holds);

  const talk = readings.filter((r) => r.kind === "talk");
  const onlyTalk = holds.length === 0 && asks.length === 0;
  const first = onlyTalk && !facts.answeredBefore && phase !== "over" && !isShortThanks(talk);
  const phrases = phrasesFor(composed.language);
  const parts: AnswerPart[] = first
    ? [
        {
          topic: "hello",
          subject: null,
          source: "booking",
          section: null,
          // "looking forward to Monday" is for people who are still to come
          text: phrases.hello(
            facts.stay && !facts.stay.cancelled && facts.stay.arrivalDate >= today
              ? facts.stay.arrivalDate
              : null,
          ),
        },
      ]
    : composed.parts;

  const action: AutopilotDecision["action"] =
    holds.length > 0 ? "hold" : asks.length > 0 || first ? "answer" : "close";
  const gates: HoldReason[] = [];
  const quietly =
    facts.teamWroteAt !== null &&
    hoursBetween(facts.teamWroteAt, facts.nowIso) < TEAM_TALKING_HOURS;
  if (facts.paused) gates.push({ kind: "paused" });
  if (action === "answer") {
    for (const a of asks) {
      if (facts.answered.includes(topicKey(a.topic, a.subject))) {
        gates.push({ kind: "asked_again", topic: a.topic });
      }
      if (!settings.topics.includes(a.topic)) gates.push({ kind: "topic_off", topic: a.topic });
      const { topic } = a;
      if ((topic === "early_check_in" || topic === "late_check_out") && facts.offers?.paidOn) {
        const offer = offerFor(facts, topic);
        if (offer?.state === "open" && offer.options.some((o) => o.minor > 0))
          gates.push({ kind: "paid_there", topic, channel: facts.offers.paidOn });
      }
    }
    if (first && !settings.topics.includes("hello"))
      gates.push({ kind: "topic_off", topic: "hello" });
    if (facts.sentToday >= MOST_ANSWERS_A_DAY) gates.push({ kind: "too_many" });
    if (quietly) gates.push({ kind: "team_is_talking" });
    if (settings.hours && !inQuietHours(facts.nowIso, facts.timezone, settings.hours)) {
      gates.push({ kind: "team_hours" });
    }
  }
  if (settings.mode !== "send" && action !== "hold") gates.push({ kind: "drafts_only" });

  const reasons = unique([...holds, ...gates]).sort(
    (a, b) =>
      ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
      (a.kind === "person" && b.kind === "person"
        ? PERSON_TOPICS.indexOf(a.topic) - PERSON_TOPICS.indexOf(b.topic)
        : 0),
  );
  const send = settings.mode === "send" && action !== "hold" && reasons.length === 0;

  const here = phase === "during" || (phase === "before" && facts.stay?.arrivalDate === today);
  const issue = here && settings.openIssues ? issueIn(readings) : null;
  const locked = readings.some(
    (r) => r.kind === "person" && (r.topic === "locked_out" || r.topic === "emergency"),
  );
  const trouble = locked || readings.some((r) => r.kind === "person" && r.topic === "broken");
  const phone = phoneOf(composed.language, published);
  const acknowledgement =
    here &&
    trouble &&
    readable &&
    settings.mode === "send" &&
    settings.acknowledge &&
    !facts.acknowledged &&
    !facts.paused &&
    !quietly
      ? greet(
          [
            (locked || issue?.severity === "urgent") && phone
              ? phrases.acknowledgedUrgent(phone)
              : phrases.acknowledged,
          ],
          phrases,
          facts,
        )
      : null;

  return {
    action,
    send,
    reasons,
    readings,
    parts,
    draft:
      action === "close" || parts.length === 0
        ? null
        : greet(
            [
              ...parts.map((p) => p.text),
              ...(send && settings.signature.trim() ? [settings.signature.trim()] : []),
            ],
            phrases,
            facts,
          ),
    partial: action === "hold" && parts.length > 0,
    missing: composed.holds.flatMap((h) =>
      h.kind === "not_written" ? [{ topic: h.topic, subject: h.subject }] : [],
    ),
    language: language === "other" ? null : language,
    answerLanguage: composed.language,
    issue,
    acknowledgement,
    arrivalTime:
      phase === "before" || here
        ? (asks.find((a) => a.topic === "arrival_time")?.time ??
          raw.flatMap((r) =>
            r.kind === "ask" && r.topic === "arrival_time" && r.time ? [r.time] : [],
          )[0] ??
          null)
        : null,
    left:
      phase === "during" &&
      facts.stay?.departureDate === today &&
      talk.some((r) => r.kind === "talk" && r.left),
  };
}

const hoursBetween = (from: string, to: string): number =>
  (Date.parse(to) - Date.parse(from)) / 3_600_000;

const greet = (
  texts: readonly string[],
  phrases: AutopilotPhrases,
  facts: AutopilotFacts,
): string =>
  // "Hi Marta," again on the third answer of the day is how a machine talks
  [facts.sentToday > 0 ? "" : phrases.greeting(facts.guestFirstName), ...texts]
    .filter(Boolean)
    .join("\n\n");

/** "Thanks!" in answer to a message the system sent needs no welcome speech. */
const isShortThanks = (talk: readonly Reading[]): boolean =>
  talk.length === 0 ||
  (talk.length === 1 && talk[0]!.kind === "talk" && talk[0]!.thanks && talk[0]!.text.length <= 30);

/** "We land at 18:35. We'll be there around 20:00": they arrive once, at the later time. */
function latestArrival(asks: readonly Ask[]): Ask[] {
  const times = asks.filter((a) => a.topic === "arrival_time" && a.time !== null);
  const [last] = [...times].sort((a, b) => eveningMinutes(b.time!) - eveningMinutes(a.time!));
  return times.length < 2
    ? [...asks]
    : asks.flatMap((a) =>
        a === last ? [{ ...a, rest: times.flatMap((t) => t.rest) }] : times.includes(a) ? [] : [a],
      );
}

function dedupe(asks: readonly Ask[]): Ask[] {
  const seen = new Set<string>();
  return asks.filter((a) => {
    const key = `${topicKey(a.topic, a.subject)}|${a.wants ?? ""}|${a.rest.join(",")}|${a.time ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const unique = (reasons: readonly HoldReason[]): HoldReason[] => {
  const seen = new Set<string>();
  return reasons.filter((r) => {
    const key = JSON.stringify(r);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/**
 * One paragraph per thing said: the same section asked for twice is quoted once, and what the
 * listing has is one sentence ("Yes, there is a pool and a gym").
 */
function tidy(parts: readonly AnswerPart[], phrases: AutopilotPhrases): AnswerPart[] {
  const out: AnswerPart[] = [];
  const things: string[] = [];
  let at = -1;
  for (const p of parts) {
    if (out.some((o) => o.text === p.text || o.text.includes(p.text))) continue;
    const inside = out.findIndex((o) => p.text.includes(o.text));
    if (inside >= 0) {
      out[inside] = p;
      continue;
    }
    const name = p.source === "listing" && p.subject ? phrases.things[p.subject] : undefined;
    if (name && p.text === phrases.has([name])) {
      things.push(name);
      if (at < 0) at = out.push(p) - 1;
      else out[at] = { ...out[at]!, text: phrases.has(things) };
      continue;
    }
    out.push(p);
  }
  return out;
}

function phoneOf(language: AutopilotLanguage, guides: readonly PropertyGuide[]): string | null {
  const phone = (g: PropertyGuide | null | undefined) =>
    g?.sections
      .find((s) => s.kind === "emergency" && sectionWritten(s))
      ?.fields?.["phone"]?.trim() ?? null;
  return (
    phone(guides.find((g) => g.locale === language)) ?? guides.map(phone).find((p) => p) ?? null
  );
}
