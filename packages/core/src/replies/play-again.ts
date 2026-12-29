import type { AutoAnswer, Given, Reason } from "./alone.js";
import type { Hours } from "../shared/zone-time.js";
import { verdictOn, type AnswerVerdict, type GuestTurn } from "./turn.js";

/**
 * A conversation played again (spec 09 §9.2c): what would have become of each time a guest waited,
 * had the place answered by itself, and beside it what people did. The rules are the worker's own.
 *
 * Persona: the `property_manager`, who wants to see what leaves in the house's name before letting
 * it, with the guests they know instead of a promise.
 */

/** When nobody who answers guests is awake. */
export const NIGHT_HOURS = { from: "22:00", to: "08:00" } as const satisfies Hours;

export interface SaidThen {
  id: string;
  atMs: number;
  /** `itself`: an answer that really went out without a person. A rule's own message is not here. */
  by: "guest" | "people" | "itself";
  text: string;
  /** A photo or a document came along. */
  files: boolean;
}

/** What was read in everything the guest had written by then. */
export type ReadThen = Pick<GuestTurn, "needed" | "asks" | "reasons">;

export interface TurnThen<R extends ReadThen = ReadThen> {
  /** All they wrote before anybody answered, oldest first. */
  said: SaidThen[];
  /** What was read in it, all of it together. */
  read: R;
  /** `passed`: people were quicker. `waiting`: its answer would still be ahead of us. */
  outcome: "sent" | "passed" | "left" | "closed" | "waiting";
  /** What leaves it to a person, the heaviest first. */
  reasons: Reason[];
  /** When its answer would have gone out. */
  dueMs: number | null;
  /** When it was really answered; null when it never was. */
  answered: { atMs: number; by: "people" | "itself" } | null;
}

interface Open<R extends ReadThen> {
  said: SaidThen[];
  read: R;
  verdict: AnswerVerdict;
}

/**
 * The times a guest waited in a conversation, in their order. After an answer that would have gone
 * out by itself the guest goes on as they did: what they would have written instead, nobody knows.
 */
export function playAgain<R extends ReadThen>(
  messages: readonly SaidThen[],
  set: Pick<AutoAnswer, "minutes" | "hours" | "keep">,
  zone: string,
  nowMs: number,
  /** Reads what they wrote since the last answer; `ours` is what we had said to them before. */
  read: (said: readonly SaidThen[], ours: string | null) => R,
): Array<TurnThen<R>> {
  const turns: Array<TurnThen<R>> = [];
  const given: Given[] = [];
  const here: { open: Open<R> | null; ours: string | null } = { open: null, ours: null };
  /** Answered by itself so far, and not yet by the people of then. */
  const ahead: Array<TurnThen<R>> = [];

  const end = (
    { said, read, verdict }: Open<R>,
    outcome: TurnThen<R>["outcome"],
    answered: TurnThen<R>["answered"] = null,
  ): TurnThen<R> => {
    const turn: TurnThen<R> = {
      ...{ said, read, outcome, answered },
      reasons: verdict.state === "left" ? verdict.reasons : [],
      dueMs: verdict.state === "waiting" ? verdict.dueMs : null,
    };
    turns.push(turn);
    here.open = null;
    return turn;
  };
  /** By this moment the answer that was on its way has gone out. */
  const leaves = (atMs: number): void => {
    const { open } = here;
    if (open?.verdict.state !== "waiting" || open.verdict.dueMs > atMs) return;
    given.push({ atMs: open.verdict.dueMs, asks: open.read.asks });
    ahead.push(end(open, "sent"));
  };

  for (const m of messages) {
    leaves(m.atMs);
    if (m.by === "guest") {
      const said = [...(here.open?.said ?? []), m];
      const now = read(said, here.ours);
      const turn = { ...now, wroteMs: m.atMs };
      const verdict = verdictOn(turn, set, { byHand: false, given }, zone, m.atMs);
      here.open = { said, read: now, verdict };
      continue;
    }
    const answered = { atMs: m.atMs, by: m.by };
    if (here.open) {
      const { state } = here.open.verdict;
      const turn = end(here.open, state === "waiting" ? "passed" : state, answered);
      if (m.by === "itself") given.push({ atMs: m.atMs, asks: turn.read.asks });
    }
    for (const t of ahead.splice(0)) t.answered = answered;
    here.ours = m.text;
  }
  leaves(nowMs);
  if (here.open) end(here.open, here.open.verdict.state);
  return turns;
}
