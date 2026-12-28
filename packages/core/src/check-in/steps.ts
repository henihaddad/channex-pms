import type { CheckInSettings } from "./settings.js";
import type { PersonState } from "./types.js";

export const CHECK_IN_STEPS = ["arrival", "guests", "rules"] as const;
export type CheckInStep = (typeof CHECK_IN_STEPS)[number];

export interface CheckInAnswers {
  arrivalTime: string | null;
  /** "I don't know yet" is an answer too. */
  arrivalUnknown: boolean;
  /** How many come, once the guest has said so; the booking's number until then. */
  coming: number;
  people: readonly PersonState[];
  /** Signed, for the dates the stay has now. */
  signed: boolean;
}

export interface CheckInProgress {
  steps: readonly { step: CheckInStep; done: boolean }[];
  done: boolean;
  /** The first thing still to do. */
  next: CheckInStep | null;
  /** Guests nobody has named, or whose answers are not complete. */
  guestsLeft: number;
}

/** Everything a listing asks of a stay, and how far the guest has come. */
export function checkInProgress(
  settings: CheckInSettings,
  /** Whether the law of the listing's country asks for the guests. */
  registers: boolean,
  a: CheckInAnswers,
): CheckInProgress {
  const guestsLeft =
    a.people.filter((p) => p.problems.length > 0).length + Math.max(0, a.coming - a.people.length);
  const steps: { step: CheckInStep; done: boolean }[] = [];
  if (settings.arrival)
    steps.push({ step: "arrival", done: a.arrivalTime !== null || a.arrivalUnknown });
  if (settings.names || registers) steps.push({ step: "guests", done: guestsLeft === 0 });
  if (settings.rules.ask) steps.push({ step: "rules", done: a.signed });
  return {
    steps,
    done: steps.every((s) => s.done),
    next: steps.find((s) => !s.done)?.step ?? null,
    guestsLeft: settings.names || registers ? guestsLeft : 0,
  };
}

/**
 * The door code waits for the check-in, unless there is nothing to do or they are in: because the
 * team let them, or because they came the day before yesterday or earlier. Switching this on
 * locks nobody out who is already there.
 */
export const codeHeld = (
  settings: CheckInSettings,
  progress: Pick<CheckInProgress, "done">,
  isIn: boolean,
): boolean => settings.holdCode && !progress.done && !isIn;
