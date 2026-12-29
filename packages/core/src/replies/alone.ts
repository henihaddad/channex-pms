import { firstAfter, isWithin, type Hours } from "../shared/zone-time.js";
import type { Thing } from "../triage/things.js";
import type { Ask, AskKind, Triage, Want } from "../triage/types.js";
import type { AnswerCard, AnswerFact } from "./answers.js";

/**
 * Whether an answer may leave without a person, why it may not, and when it does (spec 09 §9.2b).
 *
 * There is no score and no "80 % sure": either nothing speaks against it, or the reasons are named,
 * beside the conversation and in the record. Whoever reads them knows what to look at, and what to
 * write down so that the next guest gets the answer at once.
 *
 * Personas: `guest_relations` with forty conversations a day, and the `property_manager` who has to
 * be able to trust what leaves in the house's name.
 */

/** Why a person answers, the heaviest reason first. */
export const WHYS = [
  /** Something is broken, or somebody stands outside. */
  "problem",
  "upset",
  /** A photo or another file came along: no word list reads those. */
  "file",
  /** Their booking was cancelled, or nobody came. */
  "stay_off",
  "stay_over",
  /** It is time, and the door does not know their code. */
  "no_code",
  /** A yes or a no that is the host's: an earlier check-in, one more night. */
  "decision",
  /** Money, other dates, a wish: nothing a guide can say. */
  "yours",
  /** Nobody has written it down. */
  "not_written",
  /** It is written, and too early to tell. */
  "not_yet",
  /** Something stands in the message that nobody is sure of. */
  "unsure",
  "many",
  /** They write in a language there are no sentences for. */
  "language",
  /** What would be quoted is in another language than theirs. */
  "other_language",
  /** People answer in this conversation. */
  "by_hand",
  /** The host answers this question themselves. */
  "not_chosen",
  /** The same question after an automatic answer: that one did not help. */
  "again",
  "enough",
  /** Nothing goes out by itself at this hour, and it would be old by the time it may. */
  "hours",
] as const;
export type Why = (typeof WHYS)[number];

export interface Reason {
  why: Why;
  /** What it is about, when only some of what was asked. */
  asks?: AskKind[];
  /** What nobody has written down, and what of it. */
  things?: Thing[];
  wants?: Want[];
}

/** What keeps a person at it when this is all that is known. */
const WAITS: Readonly<Record<AnswerFact, Why>> = {
  room_free_before: "decision",
  leaving_that_morning: "decision",
  blocked_before: "decision",
  blocked_after: "decision",
  no_room_yet: "decision",
  within_hours: "decision",
  already_agreed: "decision",
  nobody_arrives: "decision",
  arriving_that_day: "decision",
  night_free: "decision",
  night_taken: "decision",
  night_closed: "decision",
  night_preparation: "decision",
  sleeps: "decision",
  too_many: "decision",
  sleeps_unknown: "decision",
  house_answer: "decision",
  stay_started: "yours",
  stay_over: "stay_over",
  stay_no_show: "stay_off",
  stay_cancelled: "stay_off",
  house_unknown: "not_written",
  in_guide: "not_written",
  guide_partly: "not_written",
  in_listing: "decision",
  not_in_guide: "not_written",
  no_address: "not_written",
  // somebody lets them in, and nobody has written down who and where
  let_in: "not_written",
  in_guide_locked: "not_yet",
  way_in_early: "not_yet",
  door_code: "yours",
  code_not_set: "no_code",
  hours_in: "yours",
  hours_out: "yours",
  the_address: "yours",
  booking_known: "yours",
  changed_on_channel: "yours",
  changed_here: "yours",
  needs_you: "yours",
  needs_details: "yours",
  problem: "problem",
  problem_guide: "problem",
};

/** More than this in one message is a conversation. */
const MOST_AT_ONCE = 3;

/** What was found out about a message beside its answers. */
export interface Beside {
  /** Something in it nobody is sure of. */
  unsure?: boolean;
  /** They write in a language there are no sentences for. */
  unwritten?: boolean;
  /** Something quoted is in another language than the answer. */
  foreign?: boolean;
}

/** Nothing in it is for a person to decide. */
export const settles = (c: AnswerCard): boolean =>
  c.automatic && c.state === "ready" && c.options.some((o) => o.recommended);

/**
 * Everything that keeps these answers from leaving by themselves, the heaviest first; none, and
 * they may. One doubt is enough to leave it to a person.
 */
export function whyNotAlone(
  cards: readonly AnswerCard[],
  t: Pick<Triage, "mood" | "urgency" | "files">,
  { unsure = false, unwritten = false, foreign = false }: Beside = {},
): Reason[] {
  const found = new Map<Why, Reason>();
  const add = (why: Why, about: Omit<Reason, "why"> = {}): void => {
    const known = found.get(why) ?? { why };
    for (const k of ["asks", "things", "wants"] as const)
      if (about[k]?.length)
        Object.assign(known, { [k]: [...new Set([...(known[k] ?? []), ...about[k]])] });
    found.set(why, known);
  };
  if (t.files) add("file");
  if (t.mood === "upset") add("upset");
  for (const c of cards) {
    if (settles(c)) continue;
    // nobody has said yes or no to it: the high chair, not everything for children
    const things = c.fact === "house_unknown" ? c.ask.things : c.params.things;
    const { wants } = c.params;
    add(c.ask.kind === "problem" ? "problem" : WAITS[c.fact], {
      asks: [c.ask.kind],
      ...(things ? { things: [...things] } : {}),
      ...(wants ? { wants: [...wants] } : {}),
    });
  }
  if (cards.length > MOST_AT_ONCE) add("many");
  // whoever is upset says so in words of their own, and a person reads them anyway
  if (t.mood !== "upset" && (cards.length === 0 || unsure)) add("unsure");
  if (unwritten) add("language");
  if (foreign) add("other_language");
  if (found.size === 0 && t.urgency !== "normal") add("problem");
  return inOrder([...found.values()]);
}

/** The heaviest reason first, each of them once. */
export const inOrder = (reasons: readonly Reason[]): Reason[] =>
  [...reasons].sort((a, b) => WHYS.indexOf(a.why) - WHYS.indexOf(b.why));

/** Whether a reply made of these cards may go out without a person. */
export const mayAnswerAlone = (
  cards: readonly AnswerCard[],
  t: Pick<Triage, "mood" | "urgency" | "files">,
  beside: Beside = {},
): boolean => whyNotAlone(cards, t, beside).length === 0;

/** The questions as a host thinks of them, each of which they can keep for themselves. */
export const TOPICS = {
  wifi: ["wifi"],
  way_in: ["arrival"],
  hours: ["hours_in", "hours_out", "arrival_time", "early_checkin", "late_checkout"],
  address: ["address"],
  parking: ["parking"],
  place: ["amenities", "heating", "breakfast", "children"],
  rules: ["house_rules", "pets"],
  leaving: ["departure", "luggage"],
  nearby: ["local_tips"],
  booking: ["booking", "emergency_number"],
} as const satisfies Readonly<Record<string, readonly AskKind[]>>;
export type Topic = keyof typeof TOPICS;
export const TOPIC_KEYS = Object.keys(TOPICS) as readonly Topic[];
export const isTopic = (k: unknown): k is Topic =>
  typeof k === "string" && Object.hasOwn(TOPICS, k);

/** Which of what was asked the host answers themselves here. */
export const keptForPeople = (kinds: readonly AskKind[], keep: readonly Topic[]): AskKind[] =>
  kinds.filter((k) => keep.some((t) => (TOPICS[t] as readonly AskKind[]).includes(k)));

/** What a guest was told without a person, and when. */
export interface Given {
  atMs: number;
  asks: ReadonlyArray<Pick<Ask, "kind" | "things">>;
}

/** Asked again within two days, the answer did not help; a week later it is only forgotten. */
const AGAIN_WITHIN_MS = 48 * 60 * 60_000;
/** Whoever has asked this often today is better off with somebody to talk to. */
export const MOST_A_DAY = 6;

/** What of this was asked and answered without a person just before: the iron, not the hairdryer. */
export function askedAgain(
  asks: ReadonlyArray<Pick<Ask, "kind" | "things">>,
  given: readonly Given[],
  nowMs: number,
): AskKind[] {
  const lately = given.filter((g) => nowMs - g.atMs < AGAIN_WITHIN_MS).flatMap((g) => g.asks);
  return asks
    .filter((a) =>
      lately.some(
        (g) =>
          g.kind === a.kind &&
          (!g.things || !a.things || g.things.some((t) => a.things!.includes(t))),
      ),
    )
    .map((a) => a.kind);
}

/** How a place answers by itself. */
export interface AutoAnswer {
  on: boolean;
  /** How long an answer waits, so that a person who is there can answer first. */
  minutes: number;
  /** Only between these hours there; null at any time. */
  hours: Hours | null;
  /** The questions people answer here. */
  keep: readonly Topic[];
  /** When it was switched on: what guests wrote before that is for people. Null: not known. */
  since: string | null;
}

/** An answer to what was asked half a day ago is an answer to nobody. */
export const ANSWER_WITHIN_MS = 12 * 60 * 60_000;

/**
 * When the answer to a message goes out: after the minutes the host chose, and where it may only
 * leave at certain hours, once they have begun. Null when that is too late to be of use.
 */
export function goesOutAt(
  wroteMs: number,
  set: Pick<AutoAnswer, "minutes" | "hours">,
  zone: string,
): number | null {
  const at = wroteMs + set.minutes * 60_000;
  const { hours } = set;
  if (!hours || hours.from === hours.to || isWithin(at, hours, zone)) return at;
  // outside of them is the same as within the hours from their end to their beginning
  const begins = firstAfter(at, { from: hours.to, to: hours.from }, zone);
  return begins - wroteMs > ANSWER_WITHIN_MS ? null : begins;
}
