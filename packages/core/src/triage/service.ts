import { detectLanguage } from "./language.js";
import { facesIn, onlyManners } from "./manners.js";
import { padded, tonguesOf } from "./notation.js";
import { PLEASED, PRESSING, UPSET, type ProblemKind } from "./phrases.js";
import { readSentences } from "./sentence.js";
import type { Ask, Mood, StoredTriage, Triage, Urgency } from "./types.js";
import { ANGRY, UNHAPPY } from "./words.js";

const PROBLEM_URGENCY: Readonly<Record<ProblemKind, Urgency>> = {
  danger: "now",
  locked_out: "now",
  power: "now",
  water: "now",
  hot_water: "today",
  heating: "today",
  internet: "today",
  pests: "today",
  cleanliness: "today",
  noise: "today",
  broken: "today",
};

/**
 * The hour of another sentence about the same thing, when it says more: this one named none, or
 * only that of a plane where the other names the one at the door. True when it was taken.
 */
function takeHour(ask: Ask, from: Ask): boolean {
  if (!from.time || (ask.time && !(ask.landing && !from.landing))) return false;
  delete ask.landing;
  Object.assign(ask, { time: from.time, ...(from.landing ? { landing: true } : {}) });
  return true;
}

const URGENT_FIRST: Readonly<Record<Urgency, number>> = { now: 0, today: 1, normal: 2 };

/** What was there before the guest wrote. */
export interface Before {
  /** The language they wrote in earlier: "ok, 14h" does not say one. */
  before?: string | null;
  /** Our last message asked them something, so that "yes" is an answer and no courtesy. */
  asked?: boolean;
}

/** The same thing asked twice is one ask, about everything named in either sentence. */
function together(ask: Ask, more: Ask): void {
  // once about the iron and once about "the appliances": then all of them
  if (ask.things && more.things) ask.things = [...new Set([...ask.things, ...more.things])];
  else delete ask.things;
  if (!more.exists) delete ask.exists;
  if (!more.code) delete ask.code;
  if (more.wants) ask.wants = [...new Set([...(ask.wants ?? []), ...more.wants])];
}

/**
 * Everything the guest has said since the last answer, read as one. Guests write in bursts ("Hi",
 * "is there parking?", "thanks!"), so the last message alone would say the wrong thing.
 *
 * It errs on the side of asking for a person: only text made entirely of manners is marked as
 * needing no answer, and none of it when something was sent along.
 */
export function triage(
  messages: readonly string[],
  { files = false, before = null, asked = false }: Before & { files?: boolean } = {},
): Triage {
  const whole = messages.join("\n");
  const language = detectLanguage(whole);
  const tongues = tonguesOf(language ?? before);
  const all = readSentences(messages, tongues);
  const asks: Ask[] = [];
  for (const { asks: here } of all)
    for (const a of here) {
      const known = asks.find((x) => x.kind === a.kind && x.problem === a.problem);
      if (!known) asks.push({ ...a });
      else {
        if (takeHour(known, a)) known.quote = a.quote;
        together(known, a);
      }
    }
  // "can we arrive at 13:00?" and "early check-in please" are one wish
  const early = asks.find((a) => a.kind === "early_checkin");
  const arriving = asks.findIndex((a) => a.kind === "arrival_time");
  if (early && arriving >= 0) {
    takeHour(early, asks[arriving]!);
    asks.splice(arriving, 1);
  }
  const text = padded(whole);
  const faces = facesIn(whole);
  const upset = UPSET.in(text) || faces.some((c) => ANGRY.has(c));
  const pleased = PLEASED.in(text) && !faces.some((c) => UNHAPPY.has(c));
  const mood: Mood = upset ? "upset" : pleased ? "pleased" : "neutral";
  const problems = asks.flatMap((a) => (a.problem ? [PROBLEM_URGENCY[a.problem]] : []));
  let urgency: Urgency = problems.includes("now")
    ? "now"
    : problems.length > 0 || upset
      ? "today"
      : "normal";
  if (urgency !== "now" && problems.length > 0 && PRESSING.in(text)) urgency = "now";
  // What cannot wait, then what may end the stay; the rest in the order the guest asked, which is
  // also the order they expect the answers in.
  const rank = (a: Ask): number =>
    a.problem
      ? URGENT_FIRST[PROBLEM_URGENCY[a.problem]] - 10
      : a.kind === "refund" || a.kind === "cancel"
        ? 0
        : 1;
  return {
    language,
    asks: asks.sort((a, b) => rank(a) - rank(b)),
    mood,
    urgency,
    files,
    answerNeeded:
      files ||
      asks.length > 0 ||
      upset ||
      !all.every((s) => s.signature === true || onlyManners(s.typed, { tongues, asked })),
  };
}

/** Raised whenever the word lists change enough that waiting threads should be read again. */
export const TRIAGE_VERSION = 5;

/**
 * The triage as it is stored: the guest's sentences stay in the sealed bodies. A message that does
 * not say its language ("ok, 14h") is in the one they wrote in before.
 */
export function storedTriage(t: Triage, before?: string | null): StoredTriage {
  return {
    v: TRIAGE_VERSION,
    language: t.language ?? before ?? null,
    asks: t.asks.map((a) => ({
      kind: a.kind,
      ...(a.time ? { time: a.time } : {}),
      ...(a.problem ? { problem: a.problem } : {}),
    })),
    mood: t.mood,
    urgency: t.urgency,
  };
}
