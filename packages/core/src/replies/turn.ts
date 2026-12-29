import type { Ask } from "../triage/types.js";
import {
  askedAgain,
  goesOutAt,
  inOrder,
  keptForPeople,
  MOST_A_DAY,
  type AutoAnswer,
  type Given,
  type Reason,
} from "./alone.js";

/**
 * One time a guest waited: everything they wrote since our last answer. Where a place answers by
 * itself, each of them has a line in the record that says what became of it (spec 09 §9.2b).
 */
export const ANSWER_OUTCOMES = [
  /** The answer goes out at a known time, unless somebody is quicker. */
  "waiting",
  "sent",
  /** It is for a person, and the reasons are known. */
  "left",
  /** "Thank you!": nobody waited for anything. */
  "closed",
  /** Somebody answered before it went out. */
  "passed",
  /** Somebody said that it must not go out. */
  "stopped",
] as const;
export type AnswerOutcome = (typeof ANSWER_OUTCOMES)[number];

/** What was asked, never in the guest's words: those stay in the sealed message. */
export type AskedFor = Omit<Ask, "quote">;
export const askedFor = (asks: readonly Ask[]): AskedFor[] => asks.map(({ quote: _, ...a }) => a);

export interface GuestTurn {
  /** False when nothing they wrote waits for an answer. */
  needed: boolean;
  /** When they last wrote. */
  wroteMs: number;
  asks: ReadonlyArray<Pick<Ask, "kind" | "things">>;
  /** What keeps the answer from leaving by itself, wherever the place is. */
  reasons: readonly Reason[];
}

/** What counts in this conversation, whatever the message says. */
export interface ConversationSoFar {
  /** People answer in this one. */
  byHand: boolean;
  /** What went out by itself here in the last two days. */
  given: readonly Given[];
}

export type AnswerVerdict =
  { state: "closed" } | { state: "left"; reasons: Reason[] } | { state: "waiting"; dueMs: number };

const DAY_MS = 24 * 60 * 60_000;

/** Whether the answer goes out by itself, and when; or what leaves it to a person. */
export function verdictOn(
  turn: GuestTurn,
  set: Pick<AutoAnswer, "minutes" | "hours" | "keep">,
  { byHand, given }: ConversationSoFar,
  zone: string,
  nowMs: number,
): AnswerVerdict {
  if (!turn.needed) return { state: "closed" };
  // nothing else matters where somebody has said so
  if (byHand) return { state: "left", reasons: [{ why: "by_hand" }] };
  const kept = keptForPeople(
    turn.asks.map((a) => a.kind),
    set.keep,
  );
  const again = askedAgain(turn.asks, given, nowMs);
  const dueMs = goesOutAt(turn.wroteMs, set, zone);
  const reasons: Reason[] = [
    ...turn.reasons,
    ...(kept.length > 0 ? [{ why: "not_chosen" as const, asks: kept }] : []),
    ...(again.length > 0 ? [{ why: "again" as const, asks: again }] : []),
    ...(given.filter((g) => nowMs - g.atMs < DAY_MS).length >= MOST_A_DAY
      ? [{ why: "enough" as const }]
      : []),
  ];
  if (dueMs === null) reasons.push({ why: "hours" });
  return dueMs === null || reasons.length > 0
    ? { state: "left", reasons: inOrder(reasons) }
    : { state: "waiting", dueMs };
}
