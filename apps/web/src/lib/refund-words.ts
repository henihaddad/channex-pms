import type { RefundRefusal } from "@pms/core";

/** What `alertsPage.text.refund_refused` can say: an alert, a payment's row and a deposit say the same. */
export type SayNotBack = (key: RefundRefusal | "again") => string;

/** Why money did not go back to a guest's card, and whether it is sent again by itself. */
export const whyNotBack = (say: SayNotBack, why: RefundRefusal, again: boolean): string =>
  again ? `${say(why)} ${say("again")}` : say(why);
