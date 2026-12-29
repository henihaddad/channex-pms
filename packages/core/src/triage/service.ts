import { detectIntents, normaliseQuestion } from "../replies/intents.js";
import { latinDigits } from "../shared/digits.js";
import { detectLanguage } from "./language.js";
import {
  ADDRESS,
  ALSO_ASKS,
  ARRIVING,
  AS_LATE_AS,
  ASKING,
  CLOSING,
  COURTESY,
  GETTING_IN,
  HOURS_IN,
  HOURS_OUT,
  LANDING,
  LEAVING,
  NETWORK_CODE,
  OTHER_ADDRESS,
  PLEASED,
  PRESSING,
  PROBLEMS,
  REQUESTS,
  UPSET,
  type ProblemKind,
} from "./phrases.js";
import type { Ask, AskKind, GuideAsk, Mood, StoredTriage, Triage, Urgency } from "./types.js";

const QUOTE = 200;

/** Sentences as the guest wrote them; a line break ends one too. */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?؟…])\s+|\n+/u)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * Normalised with a space on each side, which the phrase lists rely on. An apostrophe splits, as
 * it does in the lists ("can't" is "can t"), and so does the plus sign.
 */
const padded = (text: string): string => ` ${normaliseQuestion(text)} `;

const has = (re: RegExp, text: string): boolean => re.test(text);

const pad2 = (n: number): string => String(n).padStart(2, "0");

/**
 * A time of day in a sentence: "13h", "1 pm", "13:30", "um 14 Uhr", "alle 15". `half` decides a
 * bare small hour: guests who ask to arrive "at 1" mean the afternoon.
 */
export function readTime(sentence: string): string | null {
  const text = latinDigits(sentence.toLowerCase().normalize("NFKC"));
  const at = (h: number, m: number): string | null =>
    h >= 0 && h <= 23 && m >= 0 && m <= 59 ? `${pad2(h)}:${pad2(m)}` : null;
  const clock =
    /(?<![\d.,/-])(\d{1,2})\s?[:h.]\s?([0-5]\d)(?:\s*(am|pm|a\.m\.?|p\.m\.?))?(?![\d/])/u.exec(
      text,
    );
  if (clock) {
    const pm = clock[3]?.startsWith("p");
    const am = clock[3]?.startsWith("a");
    const h = Number(clock[1]);
    return at(pm && h < 12 ? h + 12 : am && h === 12 ? 0 : h, Number(clock[2]));
  }
  const half = /(?<![\d.,/-])(\d{1,2})\s*(am|pm|a\.m\.?|p\.m\.?)(?!\p{L})/u.exec(text);
  if (half) {
    const h = Number(half[1]);
    return at(half[2]!.startsWith("p") ? (h < 12 ? h + 12 : h) : h === 12 ? 0 : h, 0);
  }
  if (
    /(?<!\p{L})(noon|midday|midi|mediodía|mediodia|meio-dia|meio dia|mezzogiorno|mittags?|الظهر)(?!\p{L})/u.test(
      text,
    )
  )
    return "12:00";
  // "13h", "13 uhr", "15 heures", "a las 13", "alle 13", "às 13", "at 1", "om 13 uur"
  const bare =
    /(?<![\d.,/-])(\d{1,2})\s*(?:h|uhr|uur|heures?|horas?|ore)(?!\p{L})/u.exec(text) ??
    /(?<!\p{L})(?:at|around|by|before|until|till|vers|à|avant|a las|sobre las|antes de las|às|as|pelas|antes das|alle|verso le|prima delle|um|gegen|vor|om|rond|voor|الساعة|الساعه)\s+(\d{1,2})(?![\d:.h%€/-]|\s*(?:%|€|\$|night|nuit|noche|noite|nott|nacht|nächt|person|people|adult|guest|day|tag|jour|dia|día|giorn|dag|euro|eur))/u.exec(
      text,
    );
  if (!bare) return null;
  const h = Number(bare[1]);
  return at(h >= 1 && h <= 7 ? h + 12 : h, 0);
}

const PROBLEM_URGENCY: Readonly<Record<ProblemKind, Urgency>> = {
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

/** Asks that make a guide question in the same sentence redundant ("can we leave bags at check-in"). */
const COVERS: Partial<Record<Exclude<AskKind, GuideAsk>, readonly GuideAsk[]>> = {
  problem: [
    "wifi",
    "arrival",
    "heating",
    "amenities",
    "house_rules",
    "departure",
    "parking",
    "local_tips",
  ],
  early_checkin: ["arrival", "departure"],
  late_checkout: ["departure", "arrival"],
  extra_night: ["departure", "arrival"],
  change_dates: ["departure", "arrival"],
  arrival_time: ["arrival"],
  hours_in: ["arrival", "departure"],
  hours_out: ["departure", "arrival"],
  luggage: ["departure", "arrival"],
  lost_item: ["departure", "arrival", "amenities", "wifi"],
  pets: ["house_rules"],
  children: ["amenities"],
  breakfast: ["amenities", "local_tips"],
  extra_guest: ["house_rules"],
  availability: ["arrival", "departure"],
  invoice: ["arrival"],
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

/** What one sentence asks for. */
function readSentence(sentence: string): Ask[] {
  const text = padded(sentence);
  const quote = sentence.length > QUOTE ? `${sentence.slice(0, QUOTE - 1)}…` : sentence;
  const question = /[?؟]/u.test(sentence);
  const asking = question || has(ASKING, text);
  const time = readTime(sentence);
  const arrives: Partial<Ask> = {
    ...(time ? { time } : {}),
    ...(time && has(LANDING, text) ? { landing: true } : {}),
  };
  const out: Ask[] = [];
  const add = (kind: AskKind, more: Partial<Ask> = {}) => {
    if (!out.some((a) => a.kind === kind)) out.push({ kind, quote, ...more });
  };

  // "is it noisy at night?" is a question; "it is very noisy" is a problem
  const problem = PROBLEMS.find(
    ([kind, re]) => has(re, text) && !(question && (kind === "noise" || kind === "cleanliness")),
  )?.[0];
  if (problem) add("problem", { problem });

  for (const [kind, re] of REQUESTS) {
    if (!has(re, text)) continue;
    // a sentence that only mentions a bag, a dog or a bill is not a request for one
    const mention = [
      "luggage",
      "pets",
      "children",
      "breakfast",
      "invoice",
      "price",
      "availability",
    ];
    if (!asking && mention.includes(kind)) continue;
    // "we left our keys in the box" is a goodbye, not lost property
    if (
      kind === "lost_item" &&
      / keys? in | keys? on | box | cles | llaves | chaves | chiavi | schlussel | sleutels? /u.test(
        text,
      )
    )
      continue;
    // "not working" already says it; a cancelled flight is not a cancelled stay
    if (kind === "cancel" && / flight | vol | vuelo | voo | volo | flug | vlucht /u.test(text))
      continue;
    // "um wie viel Uhr" asks for the hour, not for the price
    if (kind === "price" && / wie ?viel uhr /u.test(text)) continue;
    if (kind === "early_checkin") add(kind, arrives);
    else add(kind, time && kind === "late_checkout" ? { time } : {});
  }

  if (time) {
    const kinds = new Set(out.map((a) => a.kind));
    if (!kinds.has("early_checkin") && !kinds.has("late_checkout") && !problem) {
      if (has(LEAVING, text)) add("late_checkout", { time });
      else if (has(ARRIVING, text)) add("arrival_time", arrives);
    }
  }

  if (asking) {
    const kinds = new Set(out.map((a) => a.kind));
    if (time === null) {
      if (has(HOURS_IN, text) && !has(AS_LATE_AS, text) && !kinds.has("early_checkin"))
        add("hours_in");
      if (has(HOURS_OUT, text) && !kinds.has("late_checkout") && !kinds.has("luggage"))
        add("hours_out");
    }
    if (has(ADDRESS, text) && !has(OTHER_ADDRESS, text) && !kinds.has("invoice")) add("address");
  }

  // the guide answers questions, not statements; a couple of words ("wifi?") count as one
  if (asking || text.trim().split(" ").length <= 3) {
    const about = detectIntents(sentence);
    const wayIn = has(GETTING_IN, text.replace(NETWORK_CODE, " "));
    // an hour is the whole answer to a question about the hour, unless more is asked beside it:
    // "we land at 22:15, how do we get in?", "until when can we stay, and where do we leave the keys?"
    const partly = new Set<AskKind>([
      ...(wayIn ? (["arrival_time", "hours_in"] as const) : []),
      ...(has(ALSO_ASKS, text) ? (["hours_in", "hours_out"] as const) : []),
    ]);
    const covered = new Set<string>(
      out
        .filter((a) => !partly.has(a.kind))
        .flatMap((a) => COVERS[a.kind as keyof typeof COVERS] ?? []),
    );
    // "what is the code of the Wi-Fi?": that one opens no door
    if (about.includes("wifi") && !wayIn) covered.add("arrival");
    const kinds = about.slice(0, 2);
    if (wayIn && !kinds.includes("arrival")) kinds.push("arrival");
    for (const kind of kinds) if (kind !== "emergency" && !covered.has(kind)) add(kind);
  }
  return out;
}

/** True when the sentence only says thank you, hello, yes or goodbye, in any order. */
function onlyManners(sentence: string): boolean {
  if (/[?؟]/u.test(sentence)) return false;
  let text = padded(sentence);
  if (has(CLOSING, text)) return true;
  // take the polite phrases out one by one; what is left has to be next to nothing
  for (let i = 0; i < 24 && has(COURTESY, text); i++) text = text.replace(COURTESY, " ");
  return text.trim() === "" || text.trim().split(" ").length <= 1;
}

const URGENT_FIRST: Readonly<Record<Urgency, number>> = { now: 0, today: 1, normal: 2 };

/**
 * Everything the guest has said since the last answer, read as one. Guests write in bursts ("Hi",
 * "is there parking?", "thanks!"), so the last message alone would say the wrong thing.
 *
 * It errs on the side of asking for a person: only text made entirely of manners is marked as
 * needing no answer, and none of it when something was sent along.
 */
export function triage(
  messages: readonly string[],
  { files = false }: { files?: boolean } = {},
): Triage {
  const all = messages.flatMap(sentences);
  const whole = messages.join("\n");
  const asks: Ask[] = [];
  for (const s of all)
    for (const a of readSentence(s)) {
      const known = asks.find((x) => x.kind === a.kind && x.problem === a.problem);
      if (!known) asks.push({ ...a });
      else if (takeHour(known, a)) known.quote = a.quote;
    }
  // "can we arrive at 13:00?" and "early check-in please" are one wish
  const early = asks.find((a) => a.kind === "early_checkin");
  const arriving = asks.findIndex((a) => a.kind === "arrival_time");
  if (early && arriving >= 0) {
    takeHour(early, asks[arriving]!);
    asks.splice(arriving, 1);
  }
  const text = padded(whole);
  const upset = has(UPSET, text);
  const mood: Mood = upset ? "upset" : has(PLEASED, text) ? "pleased" : "neutral";
  const problems = asks.flatMap((a) => (a.problem ? [PROBLEM_URGENCY[a.problem]] : []));
  let urgency: Urgency = problems.includes("now")
    ? "now"
    : problems.length > 0 || upset
      ? "today"
      : "normal";
  if (urgency !== "now" && problems.length > 0 && has(PRESSING, text)) urgency = "now";
  // What cannot wait, then what may end the stay; the rest in the order the guest asked, which is
  // also the order they expect the answers in.
  const rank = (a: Ask): number =>
    a.problem
      ? URGENT_FIRST[PROBLEM_URGENCY[a.problem]] - 10
      : a.kind === "refund" || a.kind === "cancel"
        ? 0
        : 1;
  return {
    language: detectLanguage(whole),
    asks: asks.sort((a, b) => rank(a) - rank(b)),
    mood,
    urgency,
    files,
    answerNeeded: files || asks.length > 0 || upset || !all.every((s) => onlyManners(s)),
  };
}

/** Raised whenever the word lists change enough that waiting threads should be read again. */
export const TRIAGE_VERSION = 4;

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
