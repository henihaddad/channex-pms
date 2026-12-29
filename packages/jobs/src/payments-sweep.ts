import { giveUpMinutes, timeToLook, worthAnotherTry, type PaymentIntent } from "@pms/core";
import { asSystem, unsettledAttempts, withoutTenant, type PaymentAttempt } from "@pms/db";
import { attemptsOf, cameIn, letGo, lookUp, minutesSince } from "./attempts.js";
import { EngineError, type EngineDeps } from "./booking-engine.js";
import type { TxRunner } from "./channels.js";
import { neverBooked, seeToPayment, sendMoneyBack, settleCheckout } from "./checkout.js";
import { eachOfOrgs } from "./each-org.js";
import { depositToLeave } from "./deposits.js";
import { settleTry, type ToPay } from "./pay.js";
import { amountToPay, tellOfRefusal } from "./payments.js";

export interface SweepRun {
  /** Payments that had gone through while nobody was there to hear it. */
  paid: number;
  /** Refused, or never arrived at the processor. */
  failed: number;
  /** Nobody finished them, and nobody can any more. */
  dropped: number;
}

/**
 * payments.sweep: every minute, look for the end of payments nobody has heard the end of (spec 10
 * §10.4d): a guest who closed the page while their bank was asking, an answer that got lost, a page
 * of the processor's own that somebody left open. What was paid is written down as if its answer
 * had come at once, so it is neither lost nor asked for again.
 */
export async function sweepPayments(deps: EngineDeps): Promise<SweepRun> {
  const now = deps.clock.now();
  const minute = Math.floor(now.epochMilliseconds / 60_000) % 60;
  const open = (await withoutTenant(deps.db, (tx) => unsettledAttempts(tx, now.toString()))).filter(
    (a) =>
      a.state === "returning" && a.failure !== null
        ? worthAnotherTry(a.failure)
        : timeToLook(minutesSince(a.createdAt, deps.clock), minute),
  );
  const out: SweepRun = { paid: 0, failed: 0, dropped: 0 };
  for (const end of await eachOfOrgs(deps.log, "payments.sweep", open, (a) => lookInto(deps, a)))
    if (end) out[end]++;
  return out;
}

/** What a try is for that was made after the booking: an amount of the stay, or its deposit. */
const whatItPays = (deps: EngineDeps, a: PaymentAttempt): ToPay =>
  a.depositId
    ? depositToLeave(deps, a.orgId, a.depositId)
    : amountToPay(deps, a.orgId, a.scheduleId!);

async function lookInto(deps: EngineDeps, a: PaymentAttempt): Promise<keyof SweepRun | null> {
  const { orgId } = a;
  const run: TxRunner = (fn) => asSystem(deps.db, orgId, fn);
  if (a.state === "returning") {
    if (a.failure === null) await sendMoneyBack(deps, orgId, a.id, run);
    else await seeToPayment(deps, orgId, { id: a.id, step: "again" }, run);
    return null;
  }
  const over =
    minutesSince(a.createdAt, deps.clock) > giveUpMinutes(deps.payments.checkout === "redirect");
  const now = await lookUp(deps, a);
  if (now && cameIn(now)) return written(deps, orgId, a, now, over, run);
  if (now?.status === "failed" && now.nextAction === undefined) {
    if (a.holdId) await settleCheckout(deps, orgId, a, now, run);
    else await settleTry(deps, orgId, whatItPays(deps, a), a.id, now, run);
    // a card we charged ourselves: its guest hears of a refusal as if it had come at once
    if (a.scheduleId && a.source === "auto") await tellOfRefusal(deps, orgId, a.scheduleId, run);
    return "failed";
  }
  if (!over || (await letGo(deps, a)) === null) return null;
  await run((tx) =>
    attemptsOf(tx, orgId).update(a.id, {
      state: "dropped",
      settledAt: deps.clock.now().toString(),
    }),
  );
  return "dropped";
}

/** The money is there: on the folio of its booking, as its deposit, or a booking of its own. */
async function written(
  deps: EngineDeps,
  orgId: string,
  a: PaymentAttempt,
  intent: PaymentIntent,
  over: boolean,
  run: TxRunner,
): Promise<"paid"> {
  if (!a.holdId) {
    await settleTry(deps, orgId, whatItPays(deps, a), a.id, intent, run);
    return "paid";
  }
  try {
    const was = await settleCheckout(deps, orgId, a, intent, run);
    // two days of trying have made no booking of it: nobody keeps the money for nothing
    if (was.state === "waiting" && over) await neverBooked(deps, orgId, a, intent, run);
  } catch (err) {
    // the room has gone, and the money is on its way back
    if (!(err instanceof EngineError)) throw err;
  }
  return "paid";
}
