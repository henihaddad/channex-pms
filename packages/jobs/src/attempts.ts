import {
  ANSWER_MINUTES,
  NEVER_ARRIVED,
  UNREACHABLE,
  type Clock,
  type PaymentIntent,
  type PaymentProvider,
} from "@pms/core";
import { DrizzlePaymentAttemptRepository, type PaymentAttempt, type Tx } from "@pms/db";
import type { Logger } from "@pms/runtime";
import type { TxRunner } from "./channels.js";

/**
 * A try to pay, seen through to its end (spec 10 §10.4d). The processor is never asked inside a
 * transaction, so a try takes three steps: it is written down, the processor is asked, and the
 * answer is written down. Whoever loses the line in between finds the try again and learns what
 * became of it, and nobody is asked to pay twice. What the money is for is the business of whoever
 * began the try: a checkout (`checkout.ts`), an amount of a booking (`payments.ts`) or its deposit
 * (`deposits.ts`).
 */
export interface AttemptDeps {
  payments: PaymentProvider;
  clock: Clock;
  log: Logger;
}

export const attemptsOf = (tx: Tx, orgId: string): DrizzlePaymentAttemptRepository =>
  new DrizzlePaymentAttemptRepository(tx, orgId);

/** The processor answers the same request with the same key for a day; asked later it pays twice. */
export const SAFE_TO_REPEAT_MINUTES = 20 * 60;

/** What somebody who waits for a try is told as long as it is not paid. */
export type NotPaid =
  /** The guest goes on somewhere else: a check by their bank, or the processor's own page. */
  | { state: "requires_action"; nextAction: string }
  | { state: "declined"; reason: string }
  /** We asked and never heard. Nobody should pay again until we know, which takes a minute. */
  | { state: "waiting" };

export const cameIn = (i: PaymentIntent): boolean =>
  i.status === "succeeded" || i.status === "requires_capture";

export const minutesSince = (iso: string, clock: Clock): number =>
  (clock.now().epochMilliseconds - Date.parse(iso)) / 60_000;

/**
 * Ask the processor for a try that is written down. When no answer comes it is asked once more,
 * with the same key, which is the same payment to them. Null when nobody knows what became of it.
 */
export async function askFor(
  deps: AttemptDeps,
  a: PaymentAttempt,
  ask: (once: {
    idempotencyKey: string;
    metadata: Record<string, string>;
  }) => Promise<PaymentIntent>,
): Promise<PaymentIntent | null> {
  const once = {
    idempotencyKey: `attempt:${a.id}`,
    metadata: {
      attempt_id: a.id,
      ...(a.bookingId ? { booking_id: a.bookingId } : {}),
      ...(a.holdId ? { hold_id: a.holdId } : {}),
      ...(a.scheduleId ? { schedule_id: a.scheduleId } : {}),
      ...(a.depositId ? { deposit_id: a.depositId } : {}),
    },
  };
  try {
    return await ask(once).catch(() => ask(once));
  } catch (err) {
    deps.log.warn({ attemptId: a.id, err }, "payment.no_answer");
    // a guest is sent to the processor's page with its answer: without one nobody can have paid
    return deps.payments.find
      ? null
      : { intentId: "", status: "failed", failureReason: UNREACHABLE };
  }
}

/** What the processor says of a try now, changing nothing; null while nobody can tell. */
export async function lookUp(deps: AttemptDeps, a: PaymentAttempt): Promise<PaymentIntent | null> {
  const { payments } = deps;
  // the installation has moved to another processor since: that one never heard of it
  if (a.provider !== payments.kind) return null;
  try {
    if (a.intentRef) return await payments.read(a.intentRef);
    const found = await payments.find?.(a.id, a.createdAt, a.amountMinor === 0);
    if (found) return found;
    // their list may be a moment behind
    if (payments.find && minutesSince(a.createdAt, deps.clock) < ANSWER_MINUTES) return null;
    return { intentId: "", status: "failed", failureReason: NEVER_ARRIVED };
  } catch (err) {
    deps.log.warn({ attemptId: a.id, err }, "payment.unreadable");
    return null;
  }
}

/** The guest is back from their bank or from the processor's page: is it through? */
async function finish(deps: AttemptDeps, a: PaymentAttempt): Promise<PaymentIntent | null> {
  if (!a.intentRef || a.provider !== deps.payments.kind) return lookUp(deps, a);
  const ref = a.intentRef;
  try {
    return await deps.payments.confirmIntent(ref).catch(() => deps.payments.confirmIntent(ref));
  } catch (err) {
    deps.log.warn({ attemptId: a.id, err }, "payment.unreadable");
    return null;
  }
}

/**
 * Let go of a try, so that it cannot be paid after another one. `dropped`: nobody can pay it any
 * more. `left`: it stands on a page of the processor's own, which nobody can take away from the
 * guest. Null when it cannot be told: it was paid in this very moment, or nobody answers.
 */
export async function letGo(
  deps: AttemptDeps,
  a: PaymentAttempt,
): Promise<"dropped" | "left" | null> {
  if (!a.intentRef || a.provider !== deps.payments.kind) return "dropped";
  if (!deps.payments.release) return "left";
  try {
    return (await deps.payments.release(a.intentRef)).released ? "dropped" : null;
  } catch (err) {
    deps.log.warn({ attemptId: a.id, err }, "payment.not_let_go");
    return null;
  }
}

/**
 * Somebody comes back to something that has an open try. `finish`: they are through with their bank
 * or the processor's page, and want to know. Otherwise they pay anew: on the processor's page they
 * go on where they were, with a card typed here the open try is let go of, and `"gone"` says that a
 * new one may begin. `amountMinor` is what is asked for now; null when it is asked for no more.
 * Null comes back when nobody can tell yet, so nobody pays.
 */
export async function goOn(
  deps: AttemptDeps,
  orgId: string,
  a: PaymentAttempt,
  wish: { finish: boolean; amountMinor: number | null },
  run: TxRunner,
): Promise<PaymentIntent | "gone" | null> {
  const now = wish.finish ? await finish(deps, a) : await lookUp(deps, a);
  if (now === null || cameIn(now) || wish.finish) return now;
  // a page for another amount than is asked for today is of no use to them
  const samePage = deps.payments.checkout === "redirect" && a.amountMinor === wish.amountMinor;
  if (samePage && now.nextAction !== undefined) return { ...now, status: "requires_action" };
  const refused = now.status === "failed" && now.nextAction === undefined;
  const state = refused ? "failed" : await letGo(deps, a);
  if (state === null) return null;
  await run((tx) =>
    attemptsOf(tx, orgId).update(a.id, {
      state,
      settledAt: deps.clock.now().toString(),
      ...(now.failureReason ? { failure: now.failureReason } : {}),
    }),
  );
  return "gone";
}

/** Write down an answer that is not "paid", and say what it means. The try is locked by then. */
export async function notPaid(
  deps: AttemptDeps,
  tx: Tx,
  orgId: string,
  a: PaymentAttempt,
  intent: PaymentIntent,
): Promise<NotPaid> {
  const attempts = attemptsOf(tx, orgId);
  const ref = intent.intentId ? { intentRef: intent.intentId } : {};
  if (intent.status === "requires_action") {
    await attempts.update(a.id, ref);
    return { state: "requires_action", nextAction: intent.nextAction ?? "" };
  }
  const reason = intent.failureReason ?? "declined";
  await attempts.update(a.id, {
    ...ref,
    failure: reason,
    // on a page of the processor's own the guest can still try another card
    ...(intent.nextAction === undefined
      ? { state: "failed", settledAt: deps.clock.now().toString() }
      : {}),
  });
  return { state: "declined", reason };
}
