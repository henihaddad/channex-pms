import { LocalDate } from "../shared/local-date.js";

/**
 * A payment link (spec 10 §10.4c). `balance` asks for whatever is open at the moment it is paid;
 * `part` asks for this much, and never for more than is open.
 */
export type PaymentRequestKind = "balance" | "part";
export type PaymentRequestState = "open" | "paid" | "withdrawn";

export type AskedNow =
  | { state: "open"; amountMinor: number }
  /** `settled`: nothing is open any more, the bill was paid in another way or became smaller. */
  | { state: "paid" | "withdrawn" | "settled" };

/** What a link asks for now: the bill may have changed since it was sent. */
export function askedNow(
  request: { kind: PaymentRequestKind; amountMinor: number | null; state: PaymentRequestState },
  openMinor: number,
): AskedNow {
  if (request.state !== "open") return { state: request.state };
  const open = Math.max(0, openMinor);
  const amountMinor = request.kind === "balance" ? open : Math.min(request.amountMinor ?? 0, open);
  return amountMinor > 0 ? { state: "open", amountMinor } : { state: "settled" };
}

/** One try to pay a link: the service knows it under its own reference. */
export interface PaymentAttempt {
  number: number;
  amountMinor: number;
  /** Which card, as a fingerprint of its token; empty on a hosted checkout, which asks there. */
  method: string;
  state: "open" | "paid" | "failed";
  intentId: string | null;
}

/**
 * The number of the attempt that a click on "Pay" belongs to, which is what the payment service
 * knows it by. The same card for the same sum while one is under way is the same attempt, so a
 * double click pays once; another card, another sum or a refusal before it make a new one.
 */
export function attemptFor(
  attempts: readonly PaymentAttempt[],
  now: { amountMinor: number; method: string },
): { number: number; begun: boolean } {
  const last = attempts.reduce<PaymentAttempt | null>(
    (a, b) => (a === null || b.number > a.number ? b : a),
    null,
  );
  if (last?.state === "open" && last.amountMinor === now.amountMinor && last.method === now.method)
    return { number: last.number, begun: true };
  return { number: (last?.number ?? 0) + 1, begun: false };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * When to ask the service again about a payment that somebody began and did not come back from:
 * often in the first hour, then every hour, then four times a day, and not after a week.
 */
export function lookAgainAt(startedMs: number, nowMs: number): number | null {
  const age = nowMs - startedMs;
  if (age < HOUR) return nowMs + 5 * MINUTE;
  if (age < DAY) return nowMs + HOUR;
  return age < 7 * DAY ? nowMs + 6 * HOUR : null;
}

/** Days without a payment after which the guest is reminded, once. */
export const REMIND_AFTER_DAYS = 3;
/** Days after the reminder after which the team hears of it. */
const TELL_AFTER_DAYS = 2;

/** A link that was sent, as far as following it up goes: days on the listing's calendar. */
export interface SentLink {
  sentOn: string;
  remindedOn: string | null;
  toldOn: string | null;
  /** Whether it may remind the guest by itself. */
  remind: boolean;
}

/** The day the one reminder will go out if the link is not paid before, or null when none will. */
export function remindsOn(link: SentLink, arrival: string): string | null {
  if (!link.remind || link.remindedOn !== null || link.toldOn !== null) return null;
  const day = LocalDate.parse(link.sentOn).plusDays(REMIND_AFTER_DAYS);
  const tooLate = link.sentOn < arrival && day.daysUntil(LocalDate.parse(arrival)) <= 1;
  return tooLate ? null : day.toString();
}

/**
 * What happens to a link that was sent and not paid: one reminder after three days, and when that
 * did not help within two more, a person takes over. Close to the arrival the person comes first,
 * because an automatic reminder would come too late.
 */
export function linkFollowUp(
  link: SentLink,
  stay: { arrival: string; today: string },
): "remind" | "tell_team" | null {
  if (link.toldOn !== null) return null;
  const today = LocalDate.parse(stay.today);
  const since = (day: string): number => LocalDate.parse(day).daysUntil(today);
  if (since(link.sentOn) < 1) return null;
  if (link.sentOn < stay.arrival && today.daysUntil(LocalDate.parse(stay.arrival)) <= 1)
    return "tell_team";
  if (link.remind && link.remindedOn === null)
    return since(link.sentOn) >= REMIND_AFTER_DAYS ? "remind" : null;
  const waited = link.remindedOn ?? link.sentOn;
  const enough = link.remindedOn ? TELL_AFTER_DAYS : REMIND_AFTER_DAYS + TELL_AFTER_DAYS;
  return since(waited) >= enough ? "tell_team" : null;
}
