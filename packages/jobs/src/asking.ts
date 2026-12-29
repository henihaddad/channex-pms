import { soldHere, type PaymentProvider } from "@pms/core";
import { DrizzlePaymentPlanRepository, DrizzleTermsRepository, type Tx } from "@pms/db";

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

/** Whether the job may write to this guest: never to a channel's, whose rules come first. */
export async function mayWrite(tx: Tx, orgId: string, bookingId: string, asking: Asking) {
  const terms = new DrizzleTermsRepository(tx, orgId);
  const stay = asking.byItself ? await terms.stay(bookingId) : null;
  return Boolean(stay && soldHere(stay.otaName) && (await terms.get(bookingId))?.askGuest);
}
