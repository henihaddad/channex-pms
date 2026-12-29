import type { NextSteps } from "@pms/core";
import type { GuestOwing, OurTurn, Quiet } from "@pms/jobs";
import { day } from "./format";

/**
 * Whose turn it is with money a guest owes, in words (spec 10 §10.4d). The reservation, the Financials
 * page and Today say it alike. `say` is bound to `whoseTurn`.
 */
type Say = (key: string, values?: Record<string, string | number>) => string;

/** Why nothing more happens by itself, and somebody here has to act. */
export const ourTurn = (say: Say, why: NonNullable<GuestOwing["why"]>, asks: number): string =>
  say("yours", { why: say(`why.${why}`, { n: asks }) });

/** An amount that is still to come: what was done about it, and what comes next. */
export interface ToCome {
  /** Refusals of the card, and letters that asked for it. */
  attempts: number;
  asks: number;
  next: NextSteps;
  ours: OurTurn | null;
  quiet: Quiet | null;
}

/**
 * What happens next with one amount: our own turn first, then the card or the next email, whichever
 * comes earlier, and last that the guest hears about it. `ours` when somebody here has to act.
 */
export function nextWords(
  say: Say,
  a: ToCome,
  who: { name: string; card: string; today: string; locale: string },
): { ours: boolean; text: string } {
  const { name, card, today, locale } = who;
  const on = (key: string, date: string) =>
    say(`${key}.${date <= today ? "today" : "on"}`, { name, card, day: day(date, locale) });
  const { chargeOn, askOn, tellOn } = a.next;
  const steps: Array<[string, string]> = [];
  if (chargeOn) steps.push([a.attempts > 0 ? "again" : "charge", chargeOn]);
  if (askOn) steps.push([a.asks > 0 ? "remind" : "ask", askOn]);
  steps.sort((x, y) => x[1].localeCompare(y[1]));
  if (tellOn) steps.push(["tell", tellOn]);
  const said = steps.map(([key, date]) => on(key, date));
  if (a.ours) said.unshift(ourTurn(say, a.ours, a.asks));
  if (said.length === 0 && a.quiet)
    return { ours: false, text: say("nobody", { why: say(`why.${a.quiet}`, { n: a.asks }) }) };
  return { ours: a.ours !== null, text: said.join(" · ") };
}
