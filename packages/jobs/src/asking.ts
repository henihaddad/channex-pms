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

/** Why a guest is not written to about money by itself, for whoever wonders why nothing happens. */
export type Quiet =
  /** A channel's guest: its rules come first. */
  | "channel"
  /** No card can be charged here, and the host has not written how else to pay them. */
  | "no_way"
  | "no_address"
  /** The letters are switched off for everybody, or for this guest. */
  | "off"
  | "not_asked";

export function whyQuiet(
  g: { otaName: string | null; agreed: boolean; address: boolean },
  asking: Asking,
): Quiet | null {
  if (!soldHere(g.otaName)) return "channel";
  if (asking.by === null) return "no_way";
  if (!g.address) return "no_address";
  if (!asking.byItself) return "off";
  return g.agreed ? null : "not_asked";
}

/** Whether a job may write to this guest; whether there is an address shows when it does. */
export async function mayWrite(
  tx: Tx,
  orgId: string,
  bookingId: string,
  asking: Asking,
): Promise<boolean> {
  const terms = new DrizzleTermsRepository(tx, orgId);
  const stay = await terms.stay(bookingId);
  if (!stay) return false;
  const agreed = (await terms.get(bookingId))?.askGuest ?? false;
  return whyQuiet({ otaName: stay.otaName, agreed, address: true }, asking) === null;
}
