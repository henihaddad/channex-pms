import { LocalDate, type CancellingStep } from "@pms/core";

export type Say = (key: string, values?: Record<string, string>) => string;

/**
 * What cancelling at the channel costs the guest from today on, as one sentence: steps that are over
 * say nothing any more, and before the first one begins it costs nothing. Null when the channel did
 * not tell.
 */
export function cancellingWords(
  steps: readonly CancellingStep[],
  today: string,
  { say, cash, on }: { say: Say; cash: (minor: number) => string; on: (iso: string) => string },
): string | null {
  const [next, ...later] = steps.filter((s) => s.until === null || s.until >= today);
  if (!next) return null;
  const free =
    next.from > today && next.amountMinor > 0
      ? [{ amountMinor: 0, until: LocalDate.parse(next.from).minusDays(1).toString() }]
      : [];
  const wordsOf = ({ amountMinor, until }: { amountMinor: number; until: string | null }) => {
    if (amountMinor === 0) return until ? say("freeUntil", { date: on(until) }) : say("free");
    const amount = cash(amountMinor);
    return until ? say("costsUntil", { amount, date: on(until) }) : say("costs", { amount });
  };
  const [first, ...rest] = [...free, next, ...later].map((step) => wordsOf(step));
  return say("cancelling", {
    steps: rest.reduce((before, after) => say("then", { first: before, next: after }), first!),
  });
}
