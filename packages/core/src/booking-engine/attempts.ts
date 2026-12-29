/**
 * A try to pay (spec 10 §10.4d). It is written down before the processor is asked for it, so
 * whatever happens on the way, a lost answer, a closed tab or a server that goes down, there is
 * something to look up again:
 *
 * - `open`: nobody knows yet what becomes of it. The guest is with their bank or on the processor's
 *   page, or the answer never reached us.
 * - `left`: the guest went on with another one, and this one can still be paid on its page.
 * - `paid` and `failed`; `dropped`, when it was let go of and nobody can pay it any more.
 * - `returning` and `returned`: the money came when there was no use for it any more, because the
 *   room had gone to somebody else.
 */
export type AttemptState =
  "open" | "left" | "paid" | "failed" | "dropped" | "returning" | "returned";

/** Who started it: the guest on one of our pages, the job that collects, or one of the team. */
export type AttemptSource = "guest" | "auto" | "staff";

/** An answer is on its way for this long. After that we look for it ourselves. */
export const ANSWER_MINUTES = 2;

/**
 * Nobody finishes a check by their bank after two days; a page of the processor's own stays open
 * for longer.
 */
export const giveUpMinutes = (hosted: boolean): number => (hosted ? 7 : 2) * 24 * 60;

/** Every minute at first, then every ten, then once an hour: most outcomes are known at once. */
export const timeToLook = (ageMinutes: number, minuteOfHour: number): boolean =>
  ageMinutes >= ANSWER_MINUTES &&
  (ageMinutes < 15 || (ageMinutes < 180 && minuteOfHour % 10 === 0) || minuteOfHour === 0);

/** What we say ourselves where the processor has no reason to give; `cardRefusal` knows them. */
export const NEVER_ARRIVED = "the card processor never received it";
export const UNREACHABLE = "the card processor could not be reached";
