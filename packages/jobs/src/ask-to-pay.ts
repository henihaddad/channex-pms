import {
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  owingNow,
  whomToAskForAll,
  type StayMoney,
  type Tx,
} from "@pms/db";
import { askingAt, cannotAsk, type CannotAsk } from "./asking.js";
import { stayCost } from "./booking-money.js";
import type { TxRunner } from "./channels.js";
import { outlook, stillAtIt, type Outlook } from "./owing.js";
import type { AskOutcome, PaymentsDeps } from "./pay.js";
import { askForPayment, letterFor, requestPayment } from "./payments.js";

/**
 * "Ask them to pay" (spec 10 PAY-13): somebody names the guest, not an amount. They are asked for all
 * that is due; while nothing is, for the next payment, or for all that is open where none is planned.
 * It is one amount with one page: whoever owes two payments and the tax at the door reads one letter.
 */

/** Why a guest is not asked for what they owe. */
export type NotAsked =
  | CannotAsk
  /** Nobody comes any more, and the page to pay on closed with the stay. */
  | "cancelled"
  | "nothing_open"
  /** They are paying right now. */
  | "paying"
  /** They were written to about it today. */
  | "asked_today";

type AskDeps = Pick<PaymentsDeps, "clock" | "payments">;

/** Those among some guests whom nobody can ask, not even by hand, and why. */
export async function whomNotToAsk(
  deps: Pick<AskDeps, "payments">,
  tx: Tx,
  orgId: string,
  bookingIds: readonly string[],
): Promise<Map<string, CannotAsk>> {
  const asking = await askingAt(deps, tx, orgId);
  const never = new Map<string, CannotAsk>();
  for (const [bookingId, whom] of await whomToAskForAll(tx, bookingIds)) {
    const why = cannotAsk(whom, asking);
    if (why) never.set(bookingId, why);
  }
  return never;
}

/** Which of a stay's open amounts are asked for, and what they come to with what is in no plan. */
async function openOf(
  deps: AskDeps,
  tx: Tx,
  orgId: string,
  stay: StayMoney,
  today: string,
): Promise<{ amounts: Outlook[]; minor: number }> {
  const { bookingId } = stay;
  const open = await outlook(deps, tx, orgId, { bookingIds: [bookingId] });
  const [owing] = await owingNow(tx, orgId, today, { bookingId });
  if (owing) return { amounts: open.filter((a) => a.dueOn <= today), minor: owing.amountMinor };
  const next = open.slice(0, 1);
  return { amounts: next, minor: next[0]?.amountMinor ?? stayCost(stay) - stay.receivedMinor };
}

/**
 * The amount to ask one guest for, or why they are not asked. Where it is more than one planned
 * payment, one takes the place of them all, and goes on counting how often they were asked.
 */
export async function amountToAskFor(
  deps: AskDeps,
  tx: Tx,
  orgId: string,
  { bookingId, by }: { bookingId: string; by: string | null },
): Promise<Outlook | NotAsked> {
  const terms = new DrizzleTermsRepository(tx, orgId);
  // two at once would each make an amount of it
  await terms.get(bookingId, true);
  const stay = await terms.stay(bookingId);
  if (!stay || stay.status === "cancelled") return "cancelled";
  const today = deps.clock.today(stay.timezone).toString();
  const { amounts, minor } = await openOf(deps, tx, orgId, stay, today);
  if (minor <= 0) return "nothing_open";
  const never = (await whomNotToAsk(deps, tx, orgId, [bookingId])).get(bookingId);
  if (never) return never;
  if (amounts.some((a) => stillAtIt(deps, a))) return "paying";
  if (amounts.length > 0 && amounts.every((a) => a.askedOn === today)) return "asked_today";

  const [first] = amounts;
  if (first && amounts.length === 1 && first.amountMinor === minor) return first;
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  for (const a of amounts) if (a.kind === "request") await schedule.cancel(a.id);
  const made = await requestPayment(deps, tx, orgId, {
    bookingId,
    currency: stay.currency,
    amountMinor: minor,
    dueOn: today,
    note: amounts.flatMap((a) => a.note ?? []).join("; ") || null,
    requestedBy: by,
    asks: Math.max(0, ...amounts.map((a) => a.asks)),
  });
  return made === "airbnb" ? made : (await outlook(deps, tx, orgId, { id: made.id }))[0]!;
}

/** Write to the guest about it, once the transaction that found the amount has ended. */
export const askForAmount = (
  deps: PaymentsDeps,
  orgId: string,
  a: Outlook,
  run: TxRunner,
): Promise<AskOutcome> => askForPayment(deps, orgId, a.id, run, letterFor(a));
