import { LocalDate } from "../shared/local-date.js";

/** How long a guest's data may be kept after their last stay, in months (spec 13 §13.4). */
export const KEEP_MONTHS = [13, 25, 37, 61, 121] as const;
export const USUAL_KEEP_MONTHS = 25;

export const isKeepMonths = (n: unknown): n is (typeof KEEP_MONTHS)[number] =>
  KEEP_MONTHS.includes(n as (typeof KEEP_MONTHS)[number]);

/** The day a guest is forgotten who left for the last time on `lastDeparture`. */
export function forgetOn(lastDeparture: string, months: number): string {
  return LocalDate.parse(lastDeparture).plusMonths(months).toString();
}

/** The latest departure of the guests who are forgotten today. */
export function forgottenUntil(today: string, months: number): string {
  let last = LocalDate.parse(today).plusMonths(-months);
  // months are not equally long: 28 February plus a month is 28 March, never the 31st
  while (forgetOn(last.plusDays(1).toString(), months) <= today) last = last.plusDays(1);
  return last.toString();
}

/** What of a booking says whether its guest can be forgotten. */
export interface StayToForget {
  status: string;
  nobodyCame: boolean;
  departureDate: string;
  /** What the guest still owes; nothing when it is the other way round. */
  balanceMinor: number;
  /** A damage deposit that was not settled. */
  depositHeld: boolean;
  /** Money the guest has to come: paid too much, or on its way back and not there yet. */
  moneyToCome: boolean;
}

/** `owes`: the guest owes the host money. `owed`: the host still has money of the guest's. */
export type NeededFor = "to_come" | "deposit" | "owed" | "owes";

export function neededFor(stays: readonly StayToForget[], today: string): NeededFor[] {
  const out: NeededFor[] = [];
  if (stays.some((s) => s.status !== "cancelled" && !s.nobodyCame && s.departureDate >= today))
    out.push("to_come");
  if (stays.some((s) => s.depositHeld)) out.push("deposit");
  if (stays.some((s) => s.moneyToCome)) out.push("owed");
  if (stays.some((s) => s.balanceMinor > 0)) out.push("owes");
  return out;
}

/** An open bill is worth a second look. Everything else has to be over first. */
export const canForget = (needed: readonly NeededFor[]): boolean =>
  needed.every((why) => why === "owes");
