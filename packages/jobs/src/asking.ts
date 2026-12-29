import { moneyTalk, soldHere, type Clock, type PaymentProvider } from "@pms/core";
import { DrizzlePaymentPlanRepository, type Tx, type WhomToAsk } from "@pms/db";
import { minutesSince } from "./attempts.js";

/** Can a guest pay online at all here? Without a processor nobody is sent to a page that declines them. */
export const takesPayments = (payments: PaymentProvider): boolean =>
  payments.kind !== "unconfigured";

/** How guests of an account are asked for money (spec 10 §10.4c). */
export interface Asking {
  /**
   * With a link to a page that takes their card, in the host's own words where no card can be
   * charged, or not at all: a letter that does not say how to pay is no help to anybody.
   */
  by: "link" | "words" | null;
  /** The host's words on how to pay, where they wrote any. */
  words: string | null;
  /** Whoever booked is written to on the day of a payment without anybody pressing a button. */
  byItself: boolean;
}

export async function askingAt(
  deps: { payments: PaymentProvider },
  tx: Tx,
  orgId: string,
): Promise<Asking> {
  const plans = new DrizzlePaymentPlanRepository(tx, orgId);
  const words = await plans.howToPay();
  const by = takesPayments(deps.payments) ? "link" : words ? "words" : null;
  return { by, words, byItself: by !== null && (await plans.reminders()) };
}

/** The words that stand in place of a card field: null where a card can be charged. */
export async function wordsInstead(
  deps: { payments: PaymentProvider },
  tx: Tx,
  orgId: string,
): Promise<string | null> {
  return takesPayments(deps.payments)
    ? null
    : new DrizzlePaymentPlanRepository(tx, orgId).howToPay();
}

/** Why a guest is not written to about money by itself, for whoever wonders why nothing happens. */
export type Quiet =
  /** Airbnb lets nobody ask its guests for money. */
  | "airbnb"
  /** Their channel sent a card of its own for the price: that is charged, and nobody is asked. */
  | "virtual_card"
  /** No card can be charged here, and the host has not written how else to pay them. */
  | "no_way"
  | "no_address"
  /** The letters are switched off for everybody. */
  | "off"
  /** At this place nothing goes out by itself. */
  | "stopped"
  /** Their channel does not say who takes the price, and nobody here has said it since. */
  | "unclear"
  /** They are switched off for this guest. */
  | "not_asked";

/** Why nobody can ask a guest for what they owe, not even by pressing a button. */
export type CannotAsk = Extract<Quiet, "airbnb" | "virtual_card" | "no_way" | "no_address">;

export function cannotAsk(g: WhomToAsk, asking: Asking): CannotAsk | null {
  const talk = moneyTalk(g.otaName);
  if (talk === null) return "airbnb";
  if (g.virtualCard) return "virtual_card";
  if (asking.by === null) return "no_way";
  return talk === "mail" && !g.address ? "no_address" : null;
}

export function whyQuiet(g: WhomToAsk, asking: Asking): Quiet | null {
  const never = cannotAsk(g, asking);
  if (never) return never;
  if (!asking.byItself) return "off";
  if (g.stopped) return "stopped";
  if (g.agreed) return null;
  return g.unclear ? "unclear" : "not_asked";
}

/** The first quarter of an hour after a channel's booking came in belongs to the channel. */
const SETTLES_MINUTES = 15;

/**
 * A channel's guest has just booked: the channel's own confirmation comes first. And a channel that was
 * connected a moment ago hands over many bookings at once, which only shows after the first few.
 */
export const justCame = (
  deps: { clock: Clock },
  g: Pick<WhomToAsk, "otaName" | "cameAt">,
): boolean => !soldHere(g.otaName) && minutesSince(g.cameAt, deps.clock) < SETTLES_MINUTES;
