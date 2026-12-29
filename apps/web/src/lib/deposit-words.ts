import type { DepositNow } from "@pms/jobs";
import { day, exactMoney, oneStop } from "./format";

/** How a deposit is handed over without us: a person has to give it back the same way. */
export const HANDED_OVER = ["cash", "bank_transfer", "card"] as const;

/** What `getTranslations("deposit")` can do. */
type SayDeposit = (key: string, values?: Record<string, string>) => string;

/**
 * What a guest reads about their damage deposit (spec 08 §8.9b), on the page where they leave it and
 * on the page of their stay: what is asked, what happens to the money, and what became of it.
 */
export function depositSentence(d: DepositNow, say: SayDeposit, locale: string): string {
  const cash = (minor: number) => exactMoney(minor, d.currency, locale);
  const facts = {
    amount: cash(d.amountMinor),
    date: day(d.returnOn, locale),
    kept: cash(d.keptMinor),
    back: cash(d.amountMinor - d.keptMinor),
    reason: d.reason ?? "",
  };
  const asked = d.state === "early" || d.state === "open";
  const key = asked
    ? `ask.${d.how}`
    : d.state === "held" || d.state === "returned"
      ? `${d.state}.${d.how}`
      : d.state;
  return oneStop(say(key, facts));
}
